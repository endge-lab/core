import type {
  SFCRenderInspectionNode,
  SFCRenderInspectionNodeHeader,
  SFCRenderInspectionNodeInput,
  SFCRenderInspectionSessionLike,
  SFCRenderInspectionSessionOptions,
  SFCRenderInspectionTreeNode,
} from '@/features/core/modules/runtime/domain/sfc-render-inspection.type'

/**
 * Хранит opt-in проекцию живых SFC instances без зависимости от Vue, DOM или canvas.
 */
export class SFCRenderInspectionSession implements SFCRenderInspectionSessionLike {
  private readonly _nodes = new Map<string, SFCRenderInspectionNode>()
  // Lazy mode: ссылки на последний input до запроса проекции конкретного узла.
  private readonly _inputs = new Map<string, { input: SFCRenderInspectionNodeInput, updatedAt: number, revision: number }>()
  private readonly _lazy: boolean
  private readonly _parentById = new Map<string, string | null>()
  private readonly _childrenById = new Map<string, Set<string>>()
  private _revision = 0
  private readonly _idsByStableKey = new Map<string, string>()
  private readonly _stableKeysById = new Map<string, string>()
  private readonly _listeners = new Set<() => void>()
  private _counter = 0
  // Несколько sessions на одной странице не должны делить DOM locator ids.
  private readonly _idPrefix = `sfc-ri-${Math.random().toString(36).slice(2, 8)}-`
  private _notifyPending = false

  /**
   * `lazy` откладывает ограниченное копирование значений до чтения конкретного узла.
   */
  public constructor(options: SFCRenderInspectionSessionOptions = {}) {
    this._lazy = options.projection === 'lazy'
  }

  /**
   * Регистрирует или обновляет один instance и возвращает его opaque id.
   */
  public registerNode(input: SFCRenderInspectionNodeInput): string {
    const stableKey = this._makeStableKey(input)
    const id = this._idsByStableKey.get(stableKey) ?? `${this._idPrefix}${++this._counter}`
    this._idsByStableKey.set(stableKey, id)
    this._stableKeysById.set(id, stableKey)
    this._linkParent(id, input.parentId)
    if (this._lazy) {
      this._nodes.delete(id)
      this._inputs.set(id, { input, updatedAt: Date.now(), revision: ++this._revision })
    }
    else {
      this._nodes.set(id, {
        ...projectNodeInput(input),
        id,
        updatedAt: Date.now(),
      })
    }
    this._scheduleNotify()
    return id
  }

  /**
   * Удаляет instance после unmount renderer-owned physical node.
   */
  public unregisterNode(id: string): void {
    if (!this._stableKeysById.has(id)) {
      return
    }
    const pending = [id]
    while (pending.length > 0) {
      const currentId = pending.pop()!
      const children = this._childrenById.get(currentId)
      if (children) {
        pending.push(...children)
      }
      this._deleteNode(currentId)
    }
    this._scheduleNotify()
  }

  /**
   * Возвращает зарегистрированный instance по opaque id.
   */
  public getNode(id: string): SFCRenderInspectionNode | null {
    const projected = this._nodes.get(id)
    if (projected || !this._lazy) {
      return projected ?? null
    }
    const entry = this._inputs.get(id)
    if (!entry) {
      return null
    }
    const node = { ...projectNodeInput(entry.input), id, updatedAt: entry.updatedAt }
    this._nodes.set(id, node)
    return node
  }

  /**
   * Возвращает идентифицирующие поля узла без проекции props, locals и bindings.
   */
  public getNodeHeader(id: string): SFCRenderInspectionNodeHeader | null {
    const entry = this._inputs.get(id)
    const source = entry?.input ?? this._nodes.get(id)
    if (!source) {
      return null
    }
    const projected = this._nodes.get(id)
    return {
      id,
      runtimeId: source.runtimeId,
      componentIdentity: source.componentIdentity,
      componentStack: [...source.componentStack],
      scope: source.scope,
      parentId: source.parentId,
      nodeId: source.nodeId,
      kind: source.kind,
      tag: source.tag,
      componentTag: source.componentTag,
      calledComponentIdentity: source.calledComponentIdentity,
      sourceRange: source.sourceRange,
      updatedAt: entry?.updatedAt ?? projected?.updatedAt ?? 0,
      revision: entry?.revision ?? 0,
    }
  }

  /**
   * Количество зарегистрированных живых instances.
   */
  public get size(): number {
    return this._stableKeysById.size
  }

  /**
   * Строит текущую иерархию без сохранения отдельного дублирующего дерева.
   */
  public getTree(runtimeId?: string): SFCRenderInspectionTreeNode[] {
    const source = [...this._stableKeysById.keys()]
      .map(id => this.getNode(id)!)
      .filter(node => !runtimeId || node.runtimeId === runtimeId)
    const treeById = new Map<string, SFCRenderInspectionTreeNode>()
    for (const node of source) {
      treeById.set(node.id, { ...node, children: [] })
    }

    const roots: SFCRenderInspectionTreeNode[] = []
    for (const node of source) {
      const treeNode = treeById.get(node.id)!
      const parent = node.parentId ? treeById.get(node.parentId) : null
      if (parent) {
        parent.children.push(treeNode)
      }
      else { roots.push(treeNode) }
    }
    return roots
  }

  /**
   * Подписывает UI на batched изменения inspection projection.
   */
  public subscribe(listener: () => void): VoidFunction {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  /**
   * Очищает instances одного runtime root.
   */
  public clearRuntime(runtimeId: string): void {
    const ids = [...this._stableKeysById.keys()]
      .filter(id => (this._inputs.get(id)?.input ?? this._nodes.get(id))?.runtimeId === runtimeId)
    if (ids.length === 0) {
      return
    }
    for (const id of ids) {
      this._deleteNode(id)
    }
    this._scheduleNotify()
  }

  /**
   * Полностью очищает короткоживущую debug session.
   */
  public clear(): void {
    if (this._nodes.size === 0 && this._idsByStableKey.size === 0 && this._inputs.size === 0) {
      return
    }
    this._nodes.clear()
    this._inputs.clear()
    this._parentById.clear()
    this._childrenById.clear()
    this._idsByStableKey.clear()
    this._stableKeysById.clear()
    this._scheduleNotify()
  }

  private _makeStableKey(input: SFCRenderInspectionNodeInput): string {
    return [
      input.runtimeId,
      input.scope,
      input.componentIdentity,
      input.nodeId,
      input.kind,
      input.tag,
    ].join('\u0000')
  }

  private _linkParent(id: string, parentId: string | null): void {
    const previous = this._parentById.get(id)
    if (previous === parentId && this._parentById.has(id)) {
      return
    }
    if (previous) {
      this._childrenById.get(previous)?.delete(id)
    }
    this._parentById.set(id, parentId)
    if (parentId) {
      let children = this._childrenById.get(parentId)
      if (!children) {
        children = new Set()
        this._childrenById.set(parentId, children)
      }
      children.add(id)
    }
  }

  private _deleteNode(id: string): void {
    const parentId = this._parentById.get(id)
    if (parentId) {
      const siblings = this._childrenById.get(parentId)
      siblings?.delete(id)
      if (siblings?.size === 0) {
        this._childrenById.delete(parentId)
      }
    }
    this._parentById.delete(id)
    this._childrenById.delete(id)
    this._nodes.delete(id)
    this._inputs.delete(id)
    const stableKey = this._stableKeysById.get(id)
    if (stableKey) {
      this._idsByStableKey.delete(stableKey)
    }
    this._stableKeysById.delete(id)
  }

  private _scheduleNotify(): void {
    if (this._notifyPending) {
      return
    }
    this._notifyPending = true
    queueMicrotask(() => {
      this._notifyPending = false
      for (const listener of this._listeners) {
        listener()
      }
    })
  }
}

const INSPECTION_MAX_DEPTH = 4
const INSPECTION_MAX_ARRAY = 20
const INSPECTION_MAX_FIELDS = 50
const INSPECTION_MAX_STRING = 2_000

function projectNodeInput(input: SFCRenderInspectionNodeInput): SFCRenderInspectionNodeInput {
  return {
    ...input,
    componentStack: input.componentStack.map(value => truncateString(value)),
    props: projectRecord(input.props),
    componentProps: projectRecord(input.componentProps),
    locals: projectRecord(input.locals),
    bindings: Object.fromEntries(Object.entries(input.bindings).map(([key, binding]) => [key, {
      ...binding,
      source: binding.source === undefined ? undefined : truncateString(binding.source),
      reads: binding.reads.slice(0, INSPECTION_MAX_ARRAY).map(value => truncateString(value)),
      value: projectInspectionValue(binding.value),
    }])),
    meta: input.meta ? projectRecord(input.meta) : undefined,
  }
}

function projectRecord(value: Record<string, unknown>): Record<string, unknown> {
  const projected = projectInspectionValue(value)
  return projected && typeof projected === 'object' && !Array.isArray(projected)
    ? projected as Record<string, unknown>
    : {}
}

function projectInspectionValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return truncateString(value)
  }
  if (value == null || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'bigint') {
    return String(value)
  }
  if (typeof value === 'function') {
    return '[Function]'
  }
  if (typeof value === 'symbol') {
    return String(value)
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value !== 'object') {
    return String(value)
  }
  if (seen.has(value)) {
    return { $truncated: true, reason: 'circular' }
  }
  if (depth >= INSPECTION_MAX_DEPTH) {
    return { $truncated: true, reason: 'depth' }
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const projected = value.slice(0, INSPECTION_MAX_ARRAY)
        .map(item => projectInspectionValue(item, depth + 1, seen))
      if (value.length > INSPECTION_MAX_ARRAY) {
        projected.push({ $truncated: true, omitted: value.length - INSPECTION_MAX_ARRAY })
      }
      return projected
    }
    const entries = Object.entries(value as Record<string, unknown>)
    const out = Object.fromEntries(entries.slice(0, INSPECTION_MAX_FIELDS).map(([key, item]) => [
      key,
      projectInspectionValue(item, depth + 1, seen),
    ]))
    if (entries.length > INSPECTION_MAX_FIELDS) {
      out.$truncated = { omitted: entries.length - INSPECTION_MAX_FIELDS }
    }
    return out
  }
  finally {
    seen.delete(value)
  }
}

function truncateString(value: string): string {
  return value.length <= INSPECTION_MAX_STRING
    ? value
    : `${value.slice(0, INSPECTION_MAX_STRING)}…[truncated]`
}
