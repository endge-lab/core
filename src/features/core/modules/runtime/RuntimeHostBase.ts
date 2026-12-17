import type { RaphNode, RaphPhaseEffect } from '@raphy-js/raph'
import type { RuntimeStateControllerLike } from '@/features/core/modules/context/domain/context-persistence.types'
import type { ProgramArtifact } from '@/features/core/modules/program/domain/types/program.types'
import type { RuntimeEntityModelMap, RuntimeEntityType } from '@/features/core/modules/runtime/domain/runtime-entity-map.types'
import type {
  RuntimeArtifactReader,
  RuntimeHost,
  RuntimeHostArtifactRef,
  RuntimeHostCapability,
  RuntimeHostChannel,
  RuntimeHostContext,
  RuntimeHostInputBinding,
  RuntimeHostResolvedUpdate,
  RuntimeHostResource,
  RuntimeHostSnapshot,
  RuntimeHostStatus,
  RuntimeHostUpdateBinding,
  RuntimeHostUpdateContext,
} from '@/features/core/modules/runtime/domain/runtime-host.types'
import type { RuntimeKind } from '@/features/core/modules/runtime/domain/runtime.types'

import { EventBus } from '@endge/utils'
import { Raph } from '@raphy-js/raph'
import cloneDeep from 'lodash/cloneDeep.js'
import isEqual from 'lodash/isEqual.js'

import { RUNTIME_NODE_UPDATE_PHASE_NAME } from '@/features/core/modules/runtime/domain/runtime-host.types'

export abstract class RuntimeHostBase<
  TType extends RuntimeEntityType,
  TContext extends RuntimeHostContext<TType> = RuntimeHostContext<TType>,
  TArtifactPayload = unknown,
>
  extends EventBus<Record<string, any>>
  implements RuntimeHost<TType, TContext, TArtifactPayload> {
  // Уникальный runtime-id host.
  public readonly id: string

  // Родительский runtime-host для отладки вложенных запусков.
  public parent: RuntimeHost<any, any> | null

  // Канонический runtime kind host.
  public readonly kind: RuntimeKind | 'runtime'

  // Техническое имя реализации host.
  public readonly runtimeType: string

  // Возможности runtime-host, доступные внешним consumers.
  public readonly capabilities: readonly RuntimeHostCapability[]

  // Тип доменной сущности, к которой привязан host.
  public readonly entityType: TType

  // Экземпляр доменной модели, на которой работает host.
  public readonly model: RuntimeEntityModelMap[TType]

  // Identity связанной доменной сущности.
  public readonly entityIdentity: string

  // Заголовок host для отображения в UI.
  public readonly title: string

  // Текущий статус жизненного цикла host.
  public status: RuntimeHostStatus

  // Время создания host (timestamp ms).
  public readonly createdAt: number

  // Время последнего изменения host (timestamp ms).
  public updatedAt: number

  // Ресурсы, ассоциированные с host.
  public readonly resources: RuntimeHostResource[]

  // Каналы, используемые host для коммуникации.
  public readonly channels: RuntimeHostChannel[]

  // Произвольные метаданные host.
  public readonly meta: Record<string, unknown>

  // Типизированный runtime-контекст host.
  public context: TContext

  // Корневая raph-нода host (первая добавленная).
  public node: RaphNode | null = null

  // Runtime-scoped namespace данных host.
  public readonly basePath: string

  // Контроллер persistence уровня runtime.
  public runtimeState: RuntimeStateControllerLike | null = null

  // Список raph-нод, которыми владеет host.
  private _raphNodes = new Map<string, RaphNode>()

  private _inputBindings = new Map<string, RuntimeHostInputBinding>()
  private _updateBindings = new Map<string, RuntimeHostUpdateBinding & { lastValue?: unknown }>()
  private _updateDisposers = new Map<string, Array<() => void>>()
  private _updateTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private _quiesced = false

  // Read-only доступ к compiled artifacts, если host связан с program artifact.
  private _artifactReader: RuntimeArtifactReader | null

  // Ссылка на compiled artifact, связанный с host.
  private _artifactRef: RuntimeHostArtifactRef | null

  constructor(input: {

    // Уникальный runtime-id host.
    id: string

    // Родительский runtime-host.
    parent?: RuntimeHost<any, any> | null

    // Канонический runtime kind host.
    kind: RuntimeKind

    // Техническое имя реализации host.
    runtimeType: string

    // Возможности runtime-host, доступные внешним consumers.
    capabilities?: RuntimeHostCapability[]

    // Тип доменной сущности.
    entityType: TType

    // Экземпляр доменной модели.
    model: RuntimeEntityModelMap[TType]

    // Identity доменной сущности.
    entityIdentity: string

    // Отображаемое имя host.
    title?: string

    // Стартовый статус host.
    status?: RuntimeHostStatus

    // Начальные метаданные host.
    meta?: Record<string, unknown>

    // Начальный контекст host (тип зависит от реализации).
    context?: TContext

    // Read-only доступ к compiled artifacts.
    artifactReader?: RuntimeArtifactReader | null

    // Ссылка на artifact, который обслуживает этот host.
    artifactRef?: RuntimeHostArtifactRef | null
  }) {
    super([])
    this.id = String(input.id)
    this.basePath = String(input.meta?.runtimePath ?? '').trim()
      || `__endge.runtime.${encodePathPart(this.id)}`
    this.parent = input.parent ?? null
    this.kind = input.kind
    this.runtimeType = input.runtimeType
    this.capabilities = [...new Set(input.capabilities ?? [])]
    this.entityType = input.entityType
    this.model = input.model
    this.entityIdentity = String(input.entityIdentity)
    this.title = input.title ?? this.entityIdentity
    this.status = input.status ?? 'created'
    this.createdAt = Date.now()
    this.updatedAt = this.createdAt
    this.resources = []
    this.channels = []
    this.meta = { ...(input.meta ?? {}) }
    this.context = (input.context ?? {} as TContext)
    this._artifactReader = input.artifactReader ?? null
    this._artifactRef = input.artifactRef ?? null
  }

  /**
   * LIFECYCLE
   */
  public create(): void {
    this.mount()
    this.start()
  }

  public mount(): void {
    if (this.status === 'created' || this.status === 'unmounted' || this.status === 'stopped') {
      this.setStatus('mounted')
    }
  }

  public start(): void {
    if (this.status === 'mounted') {
      this.setStatus('active')
    }
  }

  public pause(): void {
    if (this.status !== 'active' && this.status !== 'running') {
      return
    }
    this.setStatus('pausing')
    for (const timer of this._updateTimers.values()) {
      clearTimeout(timer)
    }
    this._updateTimers.clear()
    this.setStatus('paused')
  }

  public resume(): void {
    if (this.status === 'paused') {
      this.setStatus('active')
    }
  }

  public reconcile(): void {}

  public stop(): void {
    if (this.status === 'destroyed' || this.status === 'unmounted' || this.status === 'stopped') {
      return
    }
    this.setStatus('stopping')
    for (const timer of this._updateTimers.values()) {
      clearTimeout(timer)
    }
    this._updateTimers.clear()
    this.setStatus('stopped')
  }

  public unmount(): void {
    if (this.status !== 'destroyed') {
      this.setStatus('unmounted')
    }
  }

  /**
   * Останавливает доставку новых updates, не освобождая данные host-а.
   */
  public quiesce(): void {
    if (this._quiesced) {
      return
    }
    this._quiesced = true
    for (const timer of this._updateTimers.values()) {
      clearTimeout(timer)
    }
    this._updateTimers.clear()
    for (const disposers of this._updateDisposers.values()) {
      for (const dispose of disposers) {
        dispose()
      }
    }
    this._updateDisposers.clear()
    this._updateBindings.clear()
  }

  /**
   * LIFECYCLE
   */
  public destroy(): void {
    this.quiesce()
    this.setStatus('destroyed')
    this._inputBindings.clear()
    for (const node of this._raphNodes.values()) {
      node.dispose()
    }
    this._raphNodes.clear()
    this.node = null
    if (Raph.get(this.basePath) !== undefined) {
      Raph.delete(this.basePath)
    }
    this.resources.splice(0)
    this.channels.splice(0)
    this.runtimeState = null
    this.parent = null
    this._artifactReader = null
    this._artifactRef = null
    for (const key of Object.keys(this.meta)) {
      delete this.meta[key]
    }
    this.context = {} as TContext
    ;(this as any).offAll?.()
  }

  /**
   * Обрабатывает универсальный runtime update.
   *
   * Базовая реализация только прокидывает событие наружу, а конкретный host
   * решает, как обновлять свои данные, запросы или render-boundary.
   */
  public update(ctx: RuntimeHostUpdateContext): void {
    if (this._quiesced || this.status === 'paused' || this.status === 'stopping' || this.status === 'stopped' || this.status === 'unmounted' || this.status === 'destroyed') {
      return
    }
    const immediate: RuntimeHostResolvedUpdate[] = []
    let matchedBinding = false
    for (const binding of this._updateBindings.values()) {
      if (!ctx.events.some(event => pathAffects(binding.sourcePath, event.path))) {
        continue
      }
      matchedBinding = true
      if (binding.policy?.distinct === 'structural') {
        const value = Raph.get(binding.sourcePath)
        if (isEqual(value, binding.lastValue)) {
          continue
        }
        binding.lastValue = cloneDeep(value)
      }

      const update: RuntimeHostResolvedUpdate = {
        bindingId: binding.id,
        sourcePath: binding.sourcePath,
        kind: binding.update.kind,
        payload: binding.update.payload,
      }
      const debounceMs = Math.max(0, binding.policy?.debounceMs ?? 0)
      if (!debounceMs) {
        immediate.push(update)
        continue
      }

      const previous = this._updateTimers.get(binding.id)
      if (previous) {
        clearTimeout(previous)
      }
      this._updateTimers.set(binding.id, setTimeout(() => {
        this._updateTimers.delete(binding.id)
        this.onUpdate({ ...ctx, updates: [update] })
      }, debounceMs))
    }

    if (immediate.length) {
      this.onUpdate({ ...ctx, updates: immediate })
    }
    else if (!matchedBinding) {
      this.onUpdate(ctx)
    }
  }

  /**
   * Логическая обработка update после разрешения binding-ов.
   */
  protected onUpdate(ctx: RuntimeHostUpdateContext): Promise<void> | void {
    this.emit('update', ctx)
  }

  public statePath(path = ''): string {
    return appendPath(`${this.basePath}.state`, path)
  }

  public outputPath(name: string): string {
    return appendPath(`${this.basePath}.outputs`, name)
  }

  public bindInput(name: string, binding: RuntimeHostInputBinding): void {
    const key = String(name ?? '').trim()
    if (!key) {
      throw new Error('[RuntimeHostBase] Input name is required.')
    }
    this._inputBindings.set(key, binding)
  }

  public readInput(name: string): unknown {
    const binding = this._inputBindings.get(String(name ?? '').trim())
    if (!binding) {
      return undefined
    }
    return binding.kind === 'literal' ? binding.value : Raph.get(binding.path)
  }

  public readInputs(): Readonly<Record<string, unknown>> {
    return Object.fromEntries(
      Array.from(this._inputBindings.keys()).map(key => [key, this.readInput(key)]),
    )
  }

  public bindUpdate(binding: RuntimeHostUpdateBinding): () => void {
    if (!this.node) {
      throw new Error(`[RuntimeHostBase] Runtime node is missing for "${this.id}".`)
    }
    const id = String(binding.id ?? '').trim()
    const sourcePath = String(binding.sourcePath ?? '').trim()
    if (!id || !sourcePath) {
      throw new Error('[RuntimeHostBase] Update binding requires id and sourcePath.')
    }

    this._unbindUpdate(id)
    const normalized = {
      ...binding,
      id,
      sourcePath,
      lastValue: binding.policy?.distinct === 'structural' ? cloneDeep(Raph.get(sourcePath)) : undefined,
    }
    this._updateBindings.set(id, normalized)
    const disposers = [this.watchRuntimePaths(sourcePath, () => {})]
    this._updateDisposers.set(id, disposers)
    return () => this._unbindUpdate(id)
  }

  /**
   * Создаёт одну persistent binding для набора явных PathHandle sources.
   */
  protected watchRuntimePaths(
    paths: string | readonly string[],
    callback: RaphPhaseEffect,
    phase = RUNTIME_NODE_UPDATE_PHASE_NAME,
  ): () => void {
    if (!this.node) {
      throw new Error(`[RuntimeHostBase] Runtime node is missing for "${this.id}".`)
    }
    const normalized = [...new Set((Array.isArray(paths) ? paths : [paths])
      .map(path => String(path).trim())
      .filter(Boolean))]
    if (normalized.length === 0) {
      throw new Error('[RuntimeHostBase] At least one runtime path is required.')
    }
    const sources = normalized.map(path => Raph.runtime().path(path))
    if (sources.length === 1) {
      return this.node.watch(sources[0], phase, callback)
    }
    const aggregate = this.node.aggregate(sources)
    const stop = this.node.watch(aggregate, phase, callback)
    return () => {
      stop()
      aggregate.dispose()
    }
  }

  private _unbindUpdate(id: string): void {
    for (const dispose of this._updateDisposers.get(id) ?? []) {
      dispose()
    }
    this._updateDisposers.delete(id)
    this._updateBindings.delete(id)
    const timer = this._updateTimers.get(id)
    if (timer) {
      clearTimeout(timer)
    }
    this._updateTimers.delete(id)
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public setStatus(status: RuntimeHostStatus): void {
    const previous = this.status
    this.status = status
    this.touch()
    if (previous !== status) {
      this.emit('status-changed', { id: this.id, previous, value: status })
    }
  }

  /**
   * Проверяет наличие runtime capability.
   */
  public hasCapability(capability: RuntimeHostCapability): boolean {
    return this.capabilities.includes(capability)
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public addResource(resource: RuntimeHostResource): void {
    const idx = this.resources.findIndex(item => item.id === resource.id)
    if (idx >= 0) {
      this.resources[idx] = resource
    }
    else { this.resources.push(resource) }
    this.touch()
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public addChannel(channel: RuntimeHostChannel): void {
    const idx = this.channels.findIndex(item => item.id === channel.id)
    if (idx >= 0) {
      this.channels[idx] = channel
    }
    else { this.channels.push(channel) }
    this.touch()
  }

  public setContext(patch: Partial<TContext>): void {
    this.context = {
      ...this.context,
      ...patch,
    }
    this.touch()
  }

  public replaceContext(context: TContext): void {
    this.context = context
    this.touch()
  }

  public attachRuntimeState(runtimeState: RuntimeStateControllerLike | null): void {
    this.runtimeState = runtimeState
    this.touch()
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public addRaphNode(node: RaphNode): void {
    const key = String(node?.id ?? '').trim()
    if (!key) {
      return
    }
    this._raphNodes.set(key, node)
    if (!this.node) {
      this.node = node
    }
    this.touch()
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public getArtifact(): ProgramArtifact<TArtifactPayload> | null {
    if (!this._artifactReader || !this._artifactRef) {
      return null
    }

    const idOrIdentity = this._artifactRef.id ?? this._artifactRef.identity
    if (idOrIdentity == null) {
      return null
    }

    return this._artifactReader.getArtifact<TArtifactPayload>(
      this._artifactRef.entityType,
      idOrIdentity,
    )
  }

  /**
   * Возвращает read-only artifact reader текущей runtime session.
   */
  public getArtifactReader(): RuntimeArtifactReader | null {
    return this._artifactReader
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public getArtifactPayload(): TArtifactPayload | null {
    const artifact = this.getArtifact()
    return artifact && artifact.status !== 'error' ? artifact.payload : null
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  public snapshot(): RuntimeHostSnapshot {
    return {
      id: this.id,
      basePath: this.basePath,
      parentId: this.parent?.id ?? null,
      removedAt: null,
      runtimeType: this.runtimeType,
      capabilities: [...this.capabilities],
      entityType: this.entityType,
      entityIdentity: this.entityIdentity,
      title: this.title,
      status: this.status,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      resources: [...this.resources],
      channels: [...this.channels],
      meta: { ...this.meta },
      context: this._serializeContext(),
    }
  }

  // ---------------------------------------------
  // ACCESS
  // ---------------------------------------------
  protected touch(): void {
    this.updatedAt = Date.now()
  }

  private _serializeContext(): Record<string, unknown> {
    const value = this.context
    if (!value || typeof value !== 'object') {
      return {}
    }

    try {
      return structuredClone(value) as Record<string, unknown>
    }
    catch {
      try {
        return JSON.parse(JSON.stringify(value)) as Record<string, unknown>
      }
      catch {
        return {}
      }
    }
  }
}

function appendPath(base: string, path: string): string {
  const suffix = String(path ?? '').trim()
  if (!suffix) {
    return base
  }
  return `${base}.${suffix.split('.').map(encodePathPart).join('.')}`
}

function encodePathPart(value: string): string {
  return encodeURIComponent(String(value)).replace(/\./g, '%2E')
}

function pathAffects(sourcePath: string, eventPath: string): boolean {
  return eventPath === sourcePath
    || eventPath.startsWith(`${sourcePath}.`)
    || eventPath.startsWith(`${sourcePath}[`)
    || sourcePath.startsWith(`${eventPath}.`)
    || sourcePath.startsWith(`${eventPath}[`)
}
