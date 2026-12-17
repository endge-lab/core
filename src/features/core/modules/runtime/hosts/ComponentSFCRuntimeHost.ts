import type { ActionExecutionTarget } from '@/features/core/modules/actions/domain/action.types'
import type { RComponentSFC } from '@/features/core/modules/domain/entities/RComponentSFC'
import type {
  RComponentContract,
  RComponentDependencies,
  RComponentRenderTarget,
} from '@/features/core/modules/domain/types/component/component-core.types'
import type { RComponentSFC_AST } from '@/features/core/modules/domain/types/component/sfc/ast.types'
import type {
  RComponentSFC_RuntimeBoundaryDependency,
  RComponentSFC_RuntimeDependencies,
  RComponentSFC_RuntimeMetaDependency,
  RComponentSFC_RuntimeTableColumnDependency,
} from '@/features/core/modules/domain/types/component/sfc/dependencies.types'
import type { ComponentSFCEditedEventPayload, RComponentSFC_IR, RComponentSFC_IR_DataMetaReference } from '@/features/core/modules/domain/types/component/sfc/ir.types'
import type {
  ComponentSFCEventInputValue,
  ComponentSFCEventOccurrence,
  ComponentSFCEventOperationAction,
  ComponentSFCEventOperationBlock,
  ComponentSFCEventPort,
  ComponentSFCEventRuntimeSource,
} from '@/features/core/modules/domain/types/component/sfc/ports.types'
import type { RComponentSFCSource_Parts } from '@/features/core/modules/domain/types/component/sfc/source.types'
import type { ComputationResource } from '@/features/core/modules/domain/types/computation/computation-runtime.types'
import type { I18nRuntimeCatalog } from '@/features/core/modules/i18n/domain/i18n.types'
import type {
  ComponentSFCPreviewOptions,
  ComponentSFCProgramPayload,
  ProgramDiagnostic,
} from '@/features/core/modules/program/domain/types/program.types'
import type {
  RuntimeArtifactReader,
  RuntimeBoundaryPatch,
  RuntimeCollectionProjectionPatch,
  RuntimeHost,
  RuntimeHostContext,
  RuntimeHostInputSource,
  RuntimeHostUpdateContext,
} from '@/features/core/modules/runtime/domain/runtime-host.types'
import type { RuntimeRenderableInspection } from '@/features/core/modules/runtime/domain/runtime-render-inspection.types'
import type {
  VocabOptionMapping,
  VocabRuntimeCatalog,
} from '@/features/core/modules/runtime/domain/vocab-cache.types'
import type { SourceFieldOption } from '@/features/core/modules/source/domain/types/source-expression.types'
import type { EndgeStyleLease } from '@/features/core/modules/styles/domain/types/style.types'
import type { EndgeSFCRendererTag } from '@/features/core/modules/ui/domain/types/ui-render-adapter.type'

import { DataPath, Raph, RaphNode } from '@raphy-js/raph'

import { ENDGE_CONTEXT_RAPH_PATH } from '@/features/core/kernel/config/kernel.config'
import { Endge } from '@/features/core/kernel/endge'
import { ComputationResourceRegistry } from '@/features/core/modules/computations/model/ComputationResourceRegistry'
import { createEmptyComponentSFCRuntimeDependencies } from '@/features/core/modules/domain/types/component/sfc/dependencies.types'
import { RUNTIME_BOUNDARY_UPDATE_PHASE_NAME } from '@/features/core/modules/runtime/domain/runtime-host.types'
import { executeRuntimeOperation } from '@/features/core/modules/runtime/operation/operation-executor'
import { RuntimeHostBase } from '@/features/core/modules/runtime/RuntimeHostBase'
import { runtimeInspectionMetaKey } from '@/features/core/modules/runtime/tools/runtime-render-inspection'
import { resolveRuntimeVocabOptions } from '@/features/core/modules/runtime/tools/runtime-render-values'
import { createRuntimeTimelineDataPatch } from '@/features/core/modules/runtime/tools/runtime-timeline-data-patch'

function createDefaultSFCContext(target: RComponentRenderTarget | null): RuntimeHostContext<'component-sfc'> {
  return {
    status: 'idle',
    startedAt: null,
    updatedAt: null,
    target,
    lastParseAt: null,
    lastCompileAt: null,
    lastRenderAt: null,
  }
}

function evaluateEventInput(
  value: ComponentSFCEventInputValue,
  payload: unknown,
  scope: Record<string, unknown> = {},
  evaluatedAt = new Date().toISOString(),
  operationInput?: unknown,
): unknown {
  if (value.kind === 'event') {
    return value.path == null ? payload : readPath(payload, value.path)
  }
  if (value.kind === 'operation-input') {
    return value.path == null ? operationInput : readPath(operationInput, value.path)
  }
  if (value.kind === 'now') {
    return evaluatedAt
  }
  if (value.kind === 'scope') {
    return readPath(scope, value.path)
  }
  if (value.kind === 'literal') {
    return value.value
  }
  if (value.kind === 'coalesce') {
    const left = evaluateEventInput(value.left, payload, scope, evaluatedAt, operationInput)
    return left ?? evaluateEventInput(value.right, payload, scope, evaluatedAt, operationInput)
  }
  if (value.kind === 'array') {
    return value.items.map(item => evaluateEventInput(item, payload, scope, evaluatedAt, operationInput))
  }
  return Object.fromEntries(value.entries.map(entry => [
    typeof entry.key === 'string' ? entry.key : String(evaluateEventInput(entry.key, payload, scope, evaluatedAt, operationInput)),
    evaluateEventInput(entry.value, payload, scope, evaluatedAt, operationInput),
  ]))
}

interface MaterializedOperationEffect {
  name: string
  kind: 'action' | 'query'
  identity: string
  input: unknown
}

interface MaterializedOperationBlock {
  steps: MaterializedOperationEffect[]
  output: string | null
}

interface MaterializedInlineOperation {
  input: unknown
  run: MaterializedOperationBlock
  undo: MaterializedOperationBlock
  redo: MaterializedOperationBlock | null
}

function readPath(value: unknown, path: string): unknown {
  return String(path ?? '').split('.').filter(Boolean).reduce<unknown>((current, key) => {
    return isRecord(current) || Array.isArray(current) ? (current as any)[key] : undefined
  }, value)
}

function hashSource(source: string): string {
  let hash = 2166136261
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

export interface ComponentSFCEditSession {
  key: string
  originalValue: unknown
  draftValue: unknown
  baseVariant: string
}

/**
 * Runtime-host нового SFC-компонента.
 *
 * Host хранит lifecycle/runtime-состояние и читает compiler-derived данные
 * из `ProgramArtifact<ComponentSFCProgramPayload>`.
 */
export class ComponentSFCRuntimeHost extends RuntimeHostBase<
  'component-sfc',
  RuntimeHostContext<'component-sfc'>,
  ComponentSFCProgramPayload
> {
  private _inputSource: RuntimeHostInputSource | null = null
  private _raphInputDisposers: VoidFunction[] = []
  private readonly _computationResources = new ComputationResourceRegistry()
  private readonly _computationErrorSignatures = new Map<string, string>()
  private _styleLease: EndgeStyleLease | null = null
  private readonly _nodeActionTargets = new Map<string, ActionExecutionTarget>()
  private readonly _eventPortListeners = new Map<string, Set<(occurrence: ComponentSFCEventOccurrence) => void>>()
  private readonly _vocabDisposers = new Map<string, VoidFunction>()
  private _editSession: ComponentSFCEditSession | null = null

  constructor(input: {
    id: string
    model: RComponentSFC
    entityIdentity: string
    parent?: RuntimeHost<any, any> | null
    title?: string
    meta?: Record<string, unknown>
    artifactReader?: RuntimeArtifactReader | null
  }) {
    const target = normalizeTarget(input.meta?.target)
    super({
      ...input,
      kind: 'runtime',
      runtimeType: 'component-sfc-runtime-host',
      capabilities: ['renderable'],
      entityType: 'component-sfc',
      context: createDefaultSFCContext(target),
      artifactReader: input.artifactReader,
      artifactRef: {
        entityType: 'component-sfc',
        id: input.model.id,
        identity: input.model.identity,
      },
    })
  }

  public get rendererSelections(): Readonly<Partial<Record<EndgeSFCRendererTag, string>>> | undefined {
    return this.meta.rendererSelections as Readonly<Partial<Record<EndgeSFCRendererTag, string>>> | undefined
  }

  /**
   * LIFECYCLE
   */
  public static createRuntime(input: {
    id: string
    model: RComponentSFC
    meta?: Record<string, any>
    parent?: RuntimeHost<any, any> | null
    artifactReader?: RuntimeArtifactReader | null
  }): ComponentSFCRuntimeHost {
    const { id, model } = input
    const meta = input.meta ?? {}
    const parent = input.parent ?? null
    const target = normalizeTarget(meta?.target)

    const node = new RaphNode(Raph.runtime(), {
      id: `${model.identity || model.id}-${id}`,
      meta: {
        ...meta,
        type: 'runtime-node',
        kind: 'root',
        runtimeId: id,
        runtimeKind: 'runtime',
        entityType: 'component-sfc',
        entityIdentity: model.identity,
        entityId: model.id,
        componentIdentity: model.identity,
        parentRuntimeId: parent?.id ?? null,
        target,
      },
    })

    const host = new ComponentSFCRuntimeHost({
      id,
      model,
      entityIdentity: model.identity ?? String(model.id),
      parent,
      title: model.name ?? model.identity ?? `SFC ${model.id}`,
      meta: {
        ...meta,
        runtimeKind: 'runtime',
        parentRuntimeId: parent?.id ?? null,
        target,
      },
      artifactReader: input.artifactReader,
    })

    host.syncArtifactState(target)
    const style = host.getIr()?.style
    const runtimeScopeId = String(meta.runtimeScopeId ?? '').trim()
    if (style && runtimeScopeId) {
      host._styleLease = Endge.styles.acquireStyle({
        artifact: style,
        ownerScopeId: host.id,
        boundaryId: runtimeScopeId,
        orderKey: `sfc:${host.entityIdentity}`,
      })
    }
    host.addRaphNode(node)
    host.addResource({
      id: `node:${node.id}`,
      kind: 'raph-node',
      title: node.id,
      subtitle: `${node.meta?.type ?? 'node'}:${node.meta?.kind ?? 'root'}`,
      payload: { meta: node.meta ?? {} },
    })
    host._createRuntimeBoundaryNodes(node)
    host.setInputSource(meta.input)
    host.addResource({
      id: 'artifact:component-sfc',
      kind: 'meta',
      title: 'Compiled SFC artifact',
      subtitle: host.getArtifact()?.status ?? 'missing',
      payload: host._makeArtifactResourcePayload(),
    })
    host.addChannel({
      id: 'channel:event-bus',
      kind: 'event-bus',
      name: 'Endge.events',
      direction: 'both',
      subtitle: 'Публикация и подписка runtime-событий',
    })
    return host
  }

  /**
   * Возвращает разложенный canonical source из compiled artifact.
   */
  public getSourceParts(): RComponentSFCSource_Parts | null {
    return this.getArtifactPayload()?.sourceParts ?? null
  }

  /**
   * Возвращает diagnostics compiled artifact.
   */
  public getDiagnostics(): ProgramDiagnostic[] {
    return this.getArtifact()?.diagnostics ?? []
  }

  /**
   * Переводит public key через накопленный Composition catalog этого runtime.
   */
  public translate(key: string, fallback?: string): string {
    return Endge.i18n.translate(
      (this.meta.i18nCatalog ?? {}) as I18nRuntimeCatalog,
      key,
      fallback,
    )
  }

  /**
   * Читает Vocab alias из ближайшего Composition scope и преобразует cache
   * records в renderer-neutral Select options.
   */
  public resolveVocabOptions(alias: string, mapping?: Partial<VocabOptionMapping>): SourceFieldOption[] {
    const key = String(alias ?? '').trim()
    const catalog = (this.meta.vocabCatalog ?? {}) as VocabRuntimeCatalog
    const entry = catalog[key]
    if (!key || !entry) {
      throw new Error(
        `[ComponentSFCRuntimeHost] Vocab alias "${key || alias}" is not provided for "${this.entityIdentity}".`,
      )
    }

    this._ensureVocabSubscription(key, entry.path)
    return resolveRuntimeVocabOptions(Raph.get(entry.path), mapping)
  }

  /**
   * Возвращает внешний контракт компонента из compiled artifact.
   */
  public getContract(): RComponentContract | null {
    return this.getArtifactPayload()?.contract ?? null
  }

  /**
   * Возвращает зависимости компонента из compiled artifact.
   */
  public getDependencies(): RComponentDependencies | null {
    return this.getArtifactPayload()?.dependencies ?? null
  }

  /**
   * Возвращает runtime-зависимости SFC v1 из compiled artifact.
   */
  public getRuntimeDependencies(): RComponentSFC_RuntimeDependencies {
    const dependencies = this.getArtifactPayload()?.runtimeDependencies
      ?? createEmptyComponentSFCRuntimeDependencies()
    return {
      ...dependencies,
      context: dependencies.context ?? [],
      boundaries: dependencies.boundaries.map(boundary => ({
        ...boundary,
        contextReads: boundary.contextReads ?? [],
      })),
      vocabs: dependencies.vocabs ?? [],
    }
  }

  /**
   * Возвращает parser-level AST из compiled artifact.
   */
  public getAst(): RComponentSFC_AST | null {
    return this.getArtifactPayload()?.ast ?? null
  }

  /**
   * Возвращает target-neutral semantic IR из compiled artifact.
   */
  public getIr(): RComponentSFC_IR | null {
    return this.getArtifactPayload()?.ir ?? null
  }

  /**
   * Возвращает preview-only props из compiled artifact.
   */
  public getPreviewProps(): Record<string, unknown> | null {
    return this.getArtifactPayload()?.previewProps ?? null
  }

  /**
   * Возвращает preview-only runtime options из compiled artifact.
   */
  public getPreviewOptions(): ComponentSFCPreviewOptions | null {
    return this.getArtifactPayload()?.previewOptions ?? null
  }

  /**
   * Подписывается на один публичный порт Event смонтированного экземпляра компонента.
   */
  public onEventPort(name: string, listener: (occurrence: ComponentSFCEventOccurrence) => void): () => void {
    const key = String(name ?? '').trim()
    if (!key) {
      throw new Error('Event port name is required.')
    }
    const listeners = this._eventPortListeners.get(key) ?? new Set()
    listeners.add(listener)
    this._eventPortListeners.set(key, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        this._eventPortListeners.delete(key)
      }
    }
  }

  /**
   * Отправляет собственный публичный Event через корневую границу Component SFC.
   */
  public async emitEventPort(name: string, payload: unknown, source?: ComponentSFCEventRuntimeSource): Promise<void> {
    await this._emitRootEventPort(name, payload, source, [], 0)
  }

  /**
   * Выполняет одну связанную компилятором реакцию Event для границы renderer.
   */
  public registerNodeActionTarget(ref: string, target: ActionExecutionTarget): VoidFunction {
    if (this._nodeActionTargets.has(ref)) {
      throw new Error(`Публичный ref "${ref}" уже используется в ${this.entityIdentity}.`)
    }
    this._nodeActionTargets.set(ref, target)
    return () => {
      if (this._nodeActionTargets.get(ref) === target) {
        this._nodeActionTargets.delete(ref)
      }
    }
  }

  public getNodeActionTarget(ref: string): ActionExecutionTarget | undefined {
    return this._nodeActionTargets.get(ref)
  }

  public async executeEventPortAction(
    ownerIdentity: string,
    port: ComponentSFCEventPort,
    payload: unknown,
    source: ComponentSFCEventRuntimeSource | undefined,
    emitOwn: (name: string, payload: unknown, trace: string[], depth: number) => Promise<void>,
    trace: string[] = [],
    depth = 0,
    scope: Record<string, unknown> = {},
  ): Promise<boolean> {
    if (!port.action) {
      return true
    }
    const traceKey = `${ownerIdentity}.${port.name}`
    if (depth >= 32 || trace.includes(traceKey)) {
      this.emit('event:error', { code: 'event-cycle', ownerIdentity, event: port.name, trace })
      return false
    }
    const nextTrace = [...trace, traceKey]
    const evaluatedAt = new Date().toISOString()
    try {
      if (port.action.kind === 'emit') {
        await emitOwn(
          port.action.event,
          port.action.payload ? evaluateEventInput(port.action.payload, payload, scope, evaluatedAt) : payload,
          nextTrace,
          depth + 1,
        )
        return true
      }
      if (port.action.kind === 'action') {
        await this._executeEventActionEffect(port.action.identity, port.action.input
          ? evaluateEventInput(port.action.input, payload, scope, evaluatedAt)
          : payload, source, ownerIdentity, port.name)
        return true
      }
      if (port.action.kind === 'query') {
        await this._executeEventQueryEffect(
          port.action.identity,
          port.action.input ? evaluateEventInput(port.action.input, payload, scope, evaluatedAt) : {},
        )
        return true
      }
      if (port.action.kind === 'operation') {
        await this._executeInlineOperation(port.action, payload, scope, evaluatedAt, source, ownerIdentity, port.name)
        return true
      }
      if (port.action.kind === 'required-port') {
        throw new Error(`Required port "${port.action.port}" was not resolved by the component boundary.`)
      }

      const inputs = Object.fromEntries(Object.entries(port.action.inputs).map(([key, read]) => [
        key,
        read.path == null ? payload : readPath(payload, read.path),
      ]))
      const result = await Endge.computations.executeSandbox({
        computationIdentity: `${ownerIdentity}.${port.name}`,
        outputName: 'event-action',
        moduleKey: `event:${ownerIdentity}:${port.name}:${hashSource(port.action.source)}`,
        source: port.action.source,
        inputs,
      })
      const effects = Array.isArray(result) ? result : result == null ? [] : [result]
      if (effects.length > 32) {
        throw new Error('Event reaction effect budget exceeded 32.')
      }
      for (const effect of effects) {
        if (!isRecord(effect)) {
          throw new Error('Event reaction must return JSON effect objects.')
        }
        if (effect.kind === 'action') {
          const identity = String(effect.identity ?? '').trim()
          if (!identity) {
            throw new Error('Event Action effect identity is required.')
          }
          await this._executeEventActionEffect(identity, effect.input, source, ownerIdentity, port.name)
          continue
        }
        if (effect.kind === 'emit') {
          const event = String(effect.event ?? '').trim()
          if (!port.action.emittedEvents.includes(event)) {
            throw new Error(`Event effect is not compiler-linked: ${event}.`)
          }
          await emitOwn(event, effect.payload, nextTrace, depth + 1)
          continue
        }
        throw new Error(`Unsupported Event reaction effect: ${String(effect.kind ?? '')}.`)
      }
      return true
    }
    catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return false
      }
      console.error(`[ComponentSFCRuntimeHost] Event reaction failed for "${ownerIdentity}.${port.name}": ${error instanceof Error ? error.message : String(error)}`)
      this.emit('event:error', { code: 'event-reaction-failed', ownerIdentity, event: port.name, error })
      return false
    }
  }

  /**
   * Публикует уже маршрутизированный корневой Event без глобальной шины Endge.events.
   */
  public publishEventPort(name: string, payload: unknown, source?: ComponentSFCEventRuntimeSource): void {
    const occurrence: ComponentSFCEventOccurrence = {
      componentIdentity: this.entityIdentity,
      event: name,
      payload,
      source,
    }
    this.emit('event:port', occurrence)
    this.emit(`event:port:${name}`, occurrence)
    for (const listener of this._eventPortListeners.get(name) ?? []) {
      listener(occurrence)
    }
  }

  /**
   * Возвращает активную host-owned edit-сессию конкретного renderer consumer.
   */
  public getEditSession(key: string): Readonly<ComponentSFCEditSession> | null {
    return this._editSession?.key === key ? this._editSession : null
  }

  /**
   * Открывает единственную edit-сессию runtime; предыдущая отменяется без Event.
   */
  public beginEditSession(key: string, originalValue: unknown, baseVariant = 'default'): ComponentSFCEditSession {
    const normalizedKey = String(key ?? '').trim()
    if (!normalizedKey) {
      throw new Error('Editable consumer key is required.')
    }
    this._editSession = {
      key: normalizedKey,
      originalValue: cloneEditValue(originalValue),
      draftValue: cloneEditValue(originalValue),
      baseVariant: String(baseVariant ?? '').trim() || 'default',
    }
    this.emit('resource:dirty', { kind: 'editable', action: 'begin', key: normalizedKey })
    return this._editSession
  }

  /**
   * Обновляет renderer-owned draft активной edit-сессии.
   */
  public updateEditDraft(key: string, value: unknown): void {
    if (this._editSession?.key !== key) {
      return
    }
    this._editSession.draftValue = cloneEditValue(value)
  }

  /**
   * Завершает edit-сессию и возвращает нормализованный semantic payload.
   */
  public commitEditSession(key: string, value?: unknown): ComponentSFCEditedEventPayload | null {
    const session = this._editSession
    if (!session || session.key !== key) {
      return null
    }
    const payload = {
      value: cloneEditValue(arguments.length >= 2 ? value : session.draftValue),
      previousValue: cloneEditValue(session.originalValue),
    }
    this._editSession = null
    this.emit('resource:dirty', { kind: 'editable', action: 'commit', key })
    return payload
  }

  /**
   * Отменяет edit-сессию без публикации edited.
   */
  public cancelEditSession(key?: string): void {
    if (!this._editSession || (key && this._editSession.key !== key)) {
      return
    }
    const sessionKey = this._editSession.key
    this._editSession = null
    this.emit('resource:dirty', { kind: 'editable', action: 'cancel', key: sessionKey })
  }

  /**
   * Возвращает один ресурс вычислений, принадлежащий host и изолированный scope потребителя renderer.
   */
  public getComputationResource(
    identity: string,
    input: unknown,
    consumerKey: string,
    portName?: string,
  ): ComputationResource {
    let resource: ComputationResource | null = null
    resource = this._computationResources.getOrCreate(
      consumerKey,
      input,
      () => Endge.computations.createResource(identity, input, consumerKey),
      () => {
        if (resource) {
          this._reportComputationError(resource, identity, consumerKey, portName)
        }
        this.emit('computation:dirty', { identity, consumerKey })
      },
    )
    this._reportComputationError(resource, identity, consumerKey, portName)
    return resource
  }

  /**
   * Завершает ресурсы исчезнувших renderer consumers; host сохраняет остальных.
   */
  public releaseComputationResources(consumerScope: string, keep?: (key: string) => boolean): void {
    this._computationResources.releaseScope(consumerScope, keep)
  }

  /**
   * Обновляет input source и пересобирает Raph subscriptions host-а.
   */
  public setInputSource(input: RuntimeHostInputSource | null | undefined): void {
    this._clearRaphInputSubscriptions()
    this._inputSource = input ?? null

    if (this._inputSource?.kind === 'raph') {
      this._bindRaphInputSource(this._inputSource)
    }
    this._bindRaphContextSources()
    this.emit('render-input:changed', null)
  }

  /**
   * Возвращает текущий input source host-а.
   */
  public getInputSource(): RuntimeHostInputSource | null {
    return this._inputSource
  }

  /**
   * Наблюдение сохраняет входы и уже вычисленное состояние; compilation и execution не запускаются.
   */
  public captureRenderInspection(): RuntimeRenderableInspection {
    const dataMeta: Record<string, unknown> = {}
    const dependencies = this.getRuntimeDependencies()
    for (const dependency of dependencies.meta ?? []) {
      const namespace = dependency.namespace ?? undefined
      if (dependency.reference.kind === 'prop') {
        dataMeta[runtimeInspectionMetaKey(dependency.reference, namespace)] = this.readDataMeta(dependency.reference, namespace)
        continue
      }
      const boundary = dependencies.boundaries.find(item => item.id === dependency.boundaryId)
      const binding = this._inputSource?.kind === 'raph' && boundary ? this._inputSource.bindings[boundary.sourceProp] : null
      if (!boundary?.rowKey || !binding) {
        continue
      }
      const rows = Raph.get(this._joinRaphPath(binding.path, boundary.sourcePath))
      if (!Array.isArray(rows)) {
        continue
      }
      for (const row of rows) {
        const reference = { ...dependency.reference, boundaryId: boundary.id, rowKey: readPath(row, boundary.rowKey) }
        dataMeta[runtimeInspectionMetaKey(reference, namespace)] = this.readDataMeta(reference, namespace)
      }
    }
    return { kind: 'component-sfc', input: this._inputSource, computations: this._computationResources.snapshot(), dataMeta }
  }

  /**
   * Читает Meta-plane по compiler-known ссылке, не раскрывая SFC физический DataPath.
   */
  public readDataMeta(
    reference: RComponentSFC_IR_DataMetaReference & { boundaryId?: string, rowKey?: unknown },
    namespace?: string,
  ): unknown {
    const resolved = this._resolveDataMetaPath(reference)
    if (!resolved) {
      return undefined
    }
    return Raph.meta.get(resolved.path, namespace, resolved.vars ? { vars: resolved.vars } : undefined)
  }

  /**
   * Получает runtime update от universal boundary phase.
   *
   * Core не знает про DOM/Vue/RevoGrid: host только фиксирует update-факт
   * и сообщает render adapter-у, что входные props нужно перечитать.
   */
  public override update(ctx: RuntimeHostUpdateContext): void {
    const now = new Date().toISOString()
    this.setContext({
      status: 'success',
      updatedAt: now,
      lastRenderAt: now,
    })

    const patch = this._makeBoundaryPatch(ctx)
    if (patch) {
      this.emit('boundary:dirty', patch)
      super.update(ctx)
      return
    }

    this.emit('props:dirty', ctx)
    super.update(ctx)
  }

  public override pause(): void {
    super.pause()
    this._styleLease?.suspend()
  }

  public override resume(): void {
    this._styleLease?.resume()
    super.resume()
  }

  /**
   * Очищает Raph subscriptions перед общим destroy host-а.
   */
  public override destroy(): void {
    this._clearRaphInputSubscriptions()
    for (const dispose of this._vocabDisposers.values()) {
      dispose()
    }
    this._vocabDisposers.clear()
    this._computationResources.dispose()
    this._computationErrorSignatures.clear()
    this._styleLease?.release()
    this._styleLease = null
    this._eventPortListeners.clear()
    this._nodeActionTargets.clear()
    this._editSession = null
    super.destroy()
  }

  private async _emitRootEventPort(
    name: string,
    payload: unknown,
    source: ComponentSFCEventRuntimeSource | undefined,
    trace: string[],
    depth: number,
  ): Promise<void> {
    const port = this.getIr()?.script.ports.emits.events.find(candidate => candidate.name === name)
    if (!port) {
      throw new Error(`Component Event port is not declared: ${name}.`)
    }
    this.publishEventPort(name, payload, source)
    await this.executeEventPortAction(
      this.entityIdentity,
      port,
      payload,
      source,
      (event, nextPayload, nextTrace, nextDepth) => this._emitRootEventPort(event, nextPayload, source, nextTrace, nextDepth),
      trace,
      depth,
    )
  }

  private async _executeEventActionEffect(
    identity: string,
    input: unknown,
    source: ComponentSFCEventRuntimeSource | undefined,
    ownerIdentity: string,
    eventName: string,
    recordHistory = true,
  ): Promise<unknown> {
    return await Endge.actions.execute(identity, {
      input,
      target: source?.target,
      context: {
        surface: 'component-event',
        sourceExecution: { recordHistory },
        parentRuntimeId: this.id,
        componentIdentity: ownerIdentity,
        eventName,
        source,
      },
      resolution: { component: ownerIdentity },
    })
  }

  private async _executeEventQueryEffect(identity: string, input: unknown): Promise<unknown> {
    const query = Endge.domain.getQuery(identity)
    if (!query) {
      throw new Error(`Event Query is missing: ${identity}.`)
    }
    if (!isRecord(input)) {
      throw new Error(`Event Query input must be an object: ${identity}.`)
    }

    return await Endge.runtime.query.run(query, input, this)
  }

  private async _executeInlineOperation(
    operation: ComponentSFCEventOperationAction,
    payload: unknown,
    scope: Record<string, unknown>,
    evaluatedAt: string,
    source: ComponentSFCEventRuntimeSource | undefined,
    ownerIdentity: string,
    eventName: string,
  ): Promise<unknown> {
    const operationInput = operation.input
      ? evaluateEventInput(operation.input, payload, scope, evaluatedAt)
      : payload
    const materialized: MaterializedInlineOperation = {
      input: operationInput,
      run: this._materializeOperationBlock(operation.run, payload, scope, evaluatedAt, operationInput),
      undo: this._materializeOperationBlock(operation.undo, payload, scope, evaluatedAt, operationInput),
      redo: operation.redo
        ? this._materializeOperationBlock(operation.redo, payload, scope, evaluatedAt, operationInput)
        : null,
    }
    return await executeRuntimeOperation({
      id: `${ownerIdentity}.${eventName}:${Date.now()}`,
      input: materialized,
      history: Endge.runtime.operations.resolveForHost(this),
      recordHistory: true,
      run: async context => await this._executeMaterializedOperationBlock(
        (context.input as MaterializedInlineOperation).run,
        source,
        ownerIdentity,
        eventName,
      ),
      undo: async context => await this._executeMaterializedOperationBlock(
        (context.input as MaterializedInlineOperation).undo,
        source,
        ownerIdentity,
        eventName,
      ),
      redo: materialized.redo
        ? async context => await this._executeMaterializedOperationBlock(
          (context.input as MaterializedInlineOperation).redo!,
          source,
          ownerIdentity,
          eventName,
        )
        : null,
    })
  }

  private _materializeOperationBlock(
    block: ComponentSFCEventOperationBlock,
    payload: unknown,
    scope: Record<string, unknown>,
    evaluatedAt: string,
    operationInput: unknown,
  ): MaterializedOperationBlock {
    return {
      output: block.output,
      steps: block.steps.map((step) => {
        if (step.action.kind !== 'action' && step.action.kind !== 'query') {
          throw new Error(`Unsupported inline Operation effect: ${step.action.kind}.`)
        }
        return {
          name: step.name,
          kind: step.action.kind,
          identity: step.action.identity,
          input: step.action.input
            ? evaluateEventInput(step.action.input, payload, scope, evaluatedAt, operationInput)
            : step.action.kind === 'action' ? payload : {},
        }
      }),
    }
  }

  private async _executeMaterializedOperationBlock(
    block: MaterializedOperationBlock,
    source: ComponentSFCEventRuntimeSource | undefined,
    ownerIdentity: string,
    eventName: string,
  ): Promise<unknown> {
    const outputs = new Map<string, unknown>()
    for (const step of block.steps) {
      const result = step.kind === 'query'
        ? await this._executeEventQueryEffect(step.identity, step.input)
        : await this._executeEventActionEffect(step.identity, step.input, source, ownerIdentity, eventName, false)
      outputs.set(step.name, result)
    }
    return block.output ? outputs.get(block.output) : undefined
  }

  private _reportComputationError(
    resource: ComputationResource,
    identity: string,
    consumerKey: string,
    portName?: string,
  ): void {
    if (!resource.error) {
      this._computationErrorSignatures.delete(consumerKey)
      return
    }
    const signature = `${resource.error.kind}:${resource.error.outputName ?? ''}:${resource.error.message}`
    if (this._computationErrorSignatures.get(consumerKey) === signature) {
      return
    }
    this._computationErrorSignatures.set(consumerKey, signature)
    console.error(`[ComponentSFCRuntimeHost] Computation port failed for "${this.entityIdentity}.${portName ?? 'unknown'}" (${resource.error.computationIdentity || identity}/${resource.error.outputName ?? 'unknown'}, ${resource.error.kind})`)
  }

  /**
   * Синхронизирует runtime context с текущим compiled artifact.
   */
  public syncArtifactState(target: RComponentRenderTarget | null): void {
    const now = new Date().toISOString()
    const artifact = this.getArtifact()

    this.setContext({
      status: artifact?.status === 'error' || !artifact ? 'error' : 'success',
      startedAt: now,
      updatedAt: now,
      target,
      lastParseAt: artifact ? now : null,
      lastCompileAt: artifact ? now : null,
      lastRenderAt: null,
    })
  }

  /**
   * Backward-compatible alias для старого runtime prepare API.
   */
  public preparePlaceholders(target: RComponentRenderTarget | null): void {
    this.syncArtifactState(target)
  }

  private _makeArtifactResourcePayload(): Record<string, unknown> {
    const artifact = this.getArtifact()
    if (!artifact) {
      return {
        entityType: 'component-sfc',
        identity: this.entityIdentity,
        missing: true,
      }
    }

    return {
      ref: artifact.ref,
      status: artifact.status,
      sourceHash: artifact.sourceHash,
      compilerVersion: artifact.compilerVersion,
      capabilities: artifact.capabilities,
      diagnostics: artifact.diagnostics.length,
      dependencies: artifact.dependencies.length,
      runtimeDependencies: artifact.payload.runtimeDependencies?.props.length ?? 0,
      runtimeBoundaries: artifact.payload.runtimeDependencies?.boundaries.length ?? 0,
      runtimeVocabs: artifact.payload.runtimeDependencies?.vocabs?.length ?? 0,
    }
  }

  /**
   * Подписывает host на shared Vocab path один раз, включая вложенные SFC artifacts.
   */
  private _ensureVocabSubscription(alias: string, path: string): void {
    const key = `${alias}\u0000${path}`
    if (this._vocabDisposers.has(key)) {
      return
    }

    const dispose = this.watchRuntimePaths(path, () => {
      this.emit('resource:dirty', { kind: 'vocab', alias, path })
    })
    this._vocabDisposers.set(key, dispose)
  }

  private _createRuntimeBoundaryNodes(root: RaphNode): void {
    const dependencies = this.getRuntimeDependencies()

    for (const boundary of dependencies.boundaries) {
      const boundaryNode = new RaphNode(Raph.runtime(), {
        id: `${root.id}:${boundary.kind}:${boundary.id}`,
        meta: {
          type: 'runtime-node',
          kind: 'boundary',
          boundaryType: boundary.kind,
          boundaryId: boundary.id,
          runtimeId: this.id,
          runtimeKind: 'runtime',
          entityType: 'component-sfc',
          entityIdentity: this.entityIdentity,
          sourceProp: boundary.sourceProp,
          sourcePath: boundary.sourcePath,
          rowKey: boundary.rowKey,
          ...(boundary.requiresRenderOnSourceChange ? { requiresRenderOnSourceChange: true } : {}),
        },
      })

      root.addChild(boundaryNode)
      this.addRaphNode(boundaryNode)
      this.addResource({
        id: `node:${boundaryNode.id}`,
        kind: 'raph-node',
        title: boundaryNode.id,
        subtitle: `boundary:${boundary.kind}`,
        payload: { meta: boundaryNode.meta ?? {} },
      })

      for (const column of boundary.columns) {
        this._createTableColumnBoundaryNode(boundaryNode, boundary, column)
      }
    }
  }

  private _createTableColumnBoundaryNode(
    tableNode: RaphNode,
    boundary: RComponentSFC_RuntimeBoundaryDependency,
    column: RComponentSFC_RuntimeTableColumnDependency,
  ): void {
    const columnNode = new RaphNode(Raph.runtime(), {
      id: `${tableNode.id}:column:${column.id}`,
      meta: {
        type: 'runtime-node',
        kind: 'boundary',
        boundaryType: 'table-column',
        boundaryId: column.id,
        tableBoundaryId: boundary.id,
        runtimeId: this.id,
        runtimeKind: 'runtime',
        entityType: 'component-sfc',
        entityIdentity: this.entityIdentity,
        sourceProp: boundary.sourceProp,
        sourcePath: boundary.sourcePath,
        rowKey: boundary.rowKey,
        columnKey: column.key,
        columnIndex: column.index,
        rowReads: column.rowReads,
        ...(boundary.requiresRenderOnSourceChange ? { requiresRenderOnSourceChange: true } : {}),
      },
    })

    tableNode.addChild(columnNode)
    this.addRaphNode(columnNode)
    this.addResource({
      id: `node:${columnNode.id}`,
      kind: 'raph-node',
      title: columnNode.id,
      subtitle: `boundary:table-column:${column.key}`,
      payload: { meta: columnNode.meta ?? {} },
    })
  }

  private _bindRaphInputSource(input: Extract<RuntimeHostInputSource, { kind: 'raph' }>): void {
    if (!this.node) {
      return
    }

    const deps = this.getRuntimeDependencies()
    const observed = new Set<string>()
    const rootDependencies = deps.props.filter(dependency => !this._isCoveredByPatchableBoundary(dependency.prop, dependency.path))
    for (const dependency of [...rootDependencies, ...(deps.rootProps ?? [])]) {
      const binding = input.bindings[dependency.prop]
      if (!binding?.path) {
        continue
      }

      for (const observedPath of this._makeObservedRaphPaths(binding.path, dependency.path)) {
        const key = `${binding.wildcardDynamic ?? true}:${observedPath}`
        if (observed.has(key)) {
          continue
        }
        observed.add(key)
        const dispose = this.node.watch(
          Raph.runtime().path(observedPath),
          RUNTIME_BOUNDARY_UPDATE_PHASE_NAME,
          () => {},
        )
        this._raphInputDisposers.push(dispose)
      }
    }

    this._bindRaphBoundaryInputSource(input, deps.boundaries)
    this._bindRaphMetaInputSource(input, deps.meta ?? [])
  }

  private _bindRaphMetaInputSource(
    input: Extract<RuntimeHostInputSource, { kind: 'raph' }>,
    dependencies: RComponentSFC_RuntimeMetaDependency[],
  ): void {
    if (!this.node) {
      return
    }
    const seen = new Set<string>()
    for (const dependency of dependencies) {
      const observedPath = this._resolveDataMetaObservedPath(input, dependency)
      if (!observedPath) {
        continue
      }
      const key = `${observedPath}\u0000${dependency.namespace ?? ''}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const source = Raph.runtime().metaSource(observedPath, {
        ...(dependency.namespace ? { namespace: dependency.namespace } : {}),
        wildcardDynamic: true,
      })
      const stop = this.node.watch(source, RUNTIME_BOUNDARY_UPDATE_PHASE_NAME, () => {})
      this._raphInputDisposers.push(() => {
        stop()
        source.dispose()
      })
    }
  }

  private _resolveDataMetaObservedPath(
    input: Extract<RuntimeHostInputSource, { kind: 'raph' }>,
    dependency: RComponentSFC_RuntimeMetaDependency,
  ): string {
    if (dependency.reference.kind === 'prop') {
      const binding = input.bindings[dependency.reference.prop]
      if (!binding) {
        return ''
      }
      return this._joinRaphPath(
        binding.metaSource?.path ?? binding.path,
        this._mapMetaField(binding.metaSource?.fields, dependency.reference.path),
      )
    }

    const boundary = this.getRuntimeDependencies().boundaries.find(item => item.id === dependency.boundaryId)
    if (!boundary) {
      return ''
    }
    const binding = input.bindings[boundary.sourceProp]
    if (!binding) {
      return ''
    }
    const collectionPath = binding.metaSource?.path
      ?? this._joinRaphPath(binding.path, boundary.sourcePath)
    const fieldPath = this._mapMetaField(binding.metaSource?.fields, dependency.reference.path)
    return this._joinRaphPath(`${collectionPath}[*]`, fieldPath)
  }

  private _resolveDataMetaPath(
    reference: RComponentSFC_IR_DataMetaReference & { boundaryId?: string, rowKey?: unknown },
  ): { path: string, vars?: Record<string, unknown> } | null {
    if (this._inputSource?.kind !== 'raph') {
      return null
    }
    if (reference.kind === 'prop') {
      const binding = this._inputSource.bindings[reference.prop]
      if (!binding) {
        return null
      }
      return {
        path: this._joinRaphPath(
          binding.metaSource?.path ?? binding.path,
          this._mapMetaField(binding.metaSource?.fields, reference.path),
        ),
      }
    }

    const boundary = this.getRuntimeDependencies().boundaries.find(item => item.id === reference.boundaryId)
    const binding = boundary ? this._inputSource.bindings[boundary.sourceProp] : null
    const selectorKey = binding?.metaSource?.key ?? boundary?.rowKey
    if (!binding || !boundary || !selectorKey || reference.rowKey == null) {
      return null
    }
    const collectionPath = binding.metaSource?.path
      ?? this._joinRaphPath(binding.path, boundary.sourcePath)
    return {
      path: this._joinRaphPath(
        `${collectionPath}[${selectorKey}=$__endgeMetaRowKey]`,
        this._mapMetaField(binding.metaSource?.fields, reference.path),
      ),
      vars: { __endgeMetaRowKey: reference.rowKey },
    }
  }

  private _mapMetaField(fields: Record<string, string> | undefined, path: string[]): string[] {
    const authored = path.join('.')
    const mapped = fields?.[authored] ?? authored
    return mapped.split('.').map(part => part.trim()).filter(Boolean)
  }

  /**
   * Зависимости контекста основаны на Raph и не зависят от вида входных props компонента.
   */
  private _bindRaphContextSources(): void {
    if (!this.node) {
      return
    }

    const dependencies = this.getRuntimeDependencies()
    for (const dependency of dependencies.context) {
      this._observeContextPath(this.node, dependency.path)
    }

    for (const boundary of dependencies.boundaries) {
      if (!boundary.contextReads.length) {
        continue
      }
      const boundaryNode = this._findRuntimeNodeByMeta('boundaryId', boundary.id)
      if (!boundaryNode) {
        continue
      }
      for (const path of boundary.contextReads) {
        this._observeContextPath(boundaryNode, path)
      }
    }
  }

  private _observeContextPath(node: RaphNode, path: string[]): void {
    // Configuration неизменяема в рамках одной сборки и намеренно не публикуется в Raph.
    if (path[0] === 'config') {
      return
    }
    const observedPath = this._joinRaphPath(ENDGE_CONTEXT_RAPH_PATH, path)
    if (!observedPath) {
      return
    }
    this._raphInputDisposers.push(node.watch(
      Raph.runtime().path(observedPath),
      RUNTIME_BOUNDARY_UPDATE_PHASE_NAME,
      () => {},
    ))
  }

  private _bindRaphBoundaryInputSource(
    input: Extract<RuntimeHostInputSource, { kind: 'raph' }>,
    boundaries: RComponentSFC_RuntimeBoundaryDependency[],
  ): void {
    for (const boundary of boundaries) {
      const binding = input.bindings[boundary.sourceProp]
      if (!binding?.path) {
        continue
      }

      const sourcePath = this._joinRaphPath(binding.path, boundary.sourcePath)
      if (!sourcePath) {
        continue
      }

      const boundaryNode = this._findRuntimeNodeByMeta('boundaryId', boundary.id)
      if (boundaryNode) {
        this._raphInputDisposers.push(boundaryNode.watch(
          Raph.runtime().path(sourcePath),
          RUNTIME_BOUNDARY_UPDATE_PHASE_NAME,
          () => {},
        ))
      }
    }
  }

  private _isCoveredByPatchableBoundary(prop: string, path: string[]): boolean {
    return this.getRuntimeDependencies().boundaries.some((boundary) => {
      if (boundary.sourceProp !== prop) {
        return false
      }

      return boundary.sourcePath.every((part, index) => path[index] === part)
    })
  }

  private _findRuntimeNodeByMeta(key: string, value: unknown): RaphNode | null {
    const resource = this.resources.find((item) => {
      if (item.kind !== 'raph-node') {
        return false
      }

      const meta = item.payload?.meta
      return isRecord(meta) && meta[key] === value
    })

    const nodeId = String(resource?.title ?? '').trim()
    if (!nodeId) {
      return null
    }

    return Raph.runtime().getNode(nodeId) ?? null
  }

  private _makeBoundaryPatch(ctx: RuntimeHostUpdateContext): RuntimeBoundaryPatch | null {
    const meta = ctx.node.meta ?? {}
    if (meta.requiresRenderOnSourceChange === true) {
      return null
    }
    if (meta.boundaryType === 'timeline') {
      const sourcePath = this._resolveBoundarySourcePath(meta)
      return sourcePath ? createRuntimeTimelineDataPatch(ctx, String(meta.boundaryId ?? ''), sourcePath) : null
    }
    if (ctx.node.meta?.boundaryType === 'table-column') {
      return this._makeTableColumnPatch(ctx)
    }
    if (ctx.node.meta?.boundaryType === 'table') {
      return this._makeTableRowPatch(ctx)
    }

    return null
  }

  private _makeTableRowPatch(ctx: RuntimeHostUpdateContext): RuntimeBoundaryPatch | null {
    const meta = ctx.node.meta ?? {}
    const sourcePath = this._resolveBoundarySourcePath(meta)
    if (!sourcePath) {
      return null
    }

    const rowKey = typeof meta.rowKey === 'string' ? meta.rowKey : null
    const boundaryId = String(meta.boundaryId ?? '')
    const boundary = this.getRuntimeDependencies().boundaries.find(item => item.id === boundaryId)
    if (!boundary) {
      return null
    }

    const affectedProjections = boundary.columns.map(column => ({
      boundaryId: column.id,
      key: column.key,
      index: column.index,
    }))
    return this._makeCollectionPatch(ctx, sourcePath, boundaryId, rowKey, affectedProjections)
  }

  private _makeTableColumnPatch(ctx: RuntimeHostUpdateContext): RuntimeBoundaryPatch | null {
    const meta = ctx.node.meta ?? {}
    const sourcePath = this._resolveBoundarySourcePath(meta)
    if (!sourcePath) {
      return null
    }

    const rowKey = typeof meta.rowKey === 'string' ? meta.rowKey : null
    const projection = this._makeColumnProjection(ctx.node)
    const boundaryId = String(meta.tableBoundaryId ?? '')
    if (!boundaryId) {
      return null
    }
    return this._makeCollectionPatch(ctx, sourcePath, boundaryId, rowKey, projection ? [projection] : [])
  }

  /**
   * Собирает все keyed события frame-а, не теряя соседние SSE-изменения.
   */
  private _makeCollectionPatch(
    ctx: RuntimeHostUpdateContext,
    sourcePath: string,
    boundaryId: string,
    rowKey: string | null,
    affectedProjections: RuntimeCollectionProjectionPatch[],
  ): RuntimeBoundaryPatch | null {
    const sourceSegmentCount = DataPath.from(sourcePath).segments().length
    const collection = Raph.get(sourcePath)
    if (!Array.isArray(collection)) {
      return null
    }

    const groups = new Map<string, { events: typeof ctx.events, selectorKey: string | null, selectorValue: unknown }>()
    for (const event of ctx.events) {
      if (!isCollectionEventPath(sourcePath, event.path)) {
        return null
      }
      const selector = DataPath.from(event.path).segments()[sourceSegmentCount]
      if (selector?.kind !== 'index' && selector?.kind !== 'selector') {
        return null
      }
      const selectorKey = selector.kind === 'selector' ? selector.key : null
      const selectorValue = selector.kind === 'selector' ? selector.value : selector.index
      const groupKey = selectorKey
        ? `key:${selectorKey}:${typeof selectorValue}:${String(selectorValue)}`
        : `index:${String(selectorValue)}`
      const group = groups.get(groupKey) ?? { events: [] as Array<(typeof ctx.events)[number]>, selectorKey, selectorValue }
      group.events.push(event)
      groups.set(groupKey, group)
    }

    const items = [...groups.values()].map((group) => {
      const itemIndex = group.selectorKey
        ? collection.findIndex(item => isRecord(item) && Object.is(item[group.selectorKey!], group.selectorValue))
        : Number(group.selectorValue)
      const resolvedIndex = itemIndex >= 0 && itemIndex < collection.length ? itemIndex : null
      const itemSnapshot = resolvedIndex == null ? null : collection[resolvedIndex]
      const itemKey = group.selectorKey
        ? group.selectorValue
        : rowKey && isRecord(itemSnapshot)
          ? itemSnapshot[rowKey]
          : null
      return {
        itemIndex: resolvedIndex,
        itemKey,
        itemSnapshot,
        changedPaths: group.events
          .map(event => this._extractChangedPath(sourcePath, event.path))
          .filter((path): path is string[] => Array.isArray(path)),
      }
    })
    if (items.length === 0) {
      return null
    }
    if (items.length === 1) {
      return {
        kind: 'collection-projection-update',
        boundaryId,
        boundaryType: 'table',
        sourcePath,
        ...items[0]!,
        affectedProjections,
        events: ctx.events,
        node: ctx.node,
      }
    }
    return {
      kind: 'collection-projection-batch',
      boundaryId,
      boundaryType: 'table',
      sourcePath,
      items,
      affectedProjections,
      events: ctx.events,
      node: ctx.node,
    }
  }

  private _resolveBoundarySourcePath(meta: Record<string, unknown>): string {
    if (this._inputSource?.kind !== 'raph') {
      return ''
    }

    const sourceProp = String(meta.sourceProp ?? '').trim()
    const binding = this._inputSource.bindings[sourceProp]
    if (!binding?.path) {
      return ''
    }

    const sourcePath = Array.isArray(meta.sourcePath)
      ? meta.sourcePath.map(part => String(part))
      : []

    return this._joinRaphPath(binding.path, sourcePath)
  }

  private _extractChangedPath(sourcePath: string, canonical: string): string[] | null {
    const sourceSegmentCount = DataPath.from(sourcePath).segments().length
    const segments = DataPath.from(canonical).segments()
    const selector = segments[sourceSegmentCount]
    if (selector?.kind !== 'index' && selector?.kind !== 'selector') {
      return null
    }

    return segments
      .slice(sourceSegmentCount + 1)
      .map((segment) => {
        if (segment.kind === 'key') {
          return segment.key
        }
        if (segment.kind === 'index') {
          return String(segment.index)
        }
        return ''
      })
      .filter(Boolean)
  }

  private _makeColumnProjection(node: RaphNode): RuntimeCollectionProjectionPatch | null {
    const key = String(node.meta?.columnKey ?? '').trim()
    const index = Number(node.meta?.columnIndex)
    if (!key || !Number.isFinite(index)) {
      return null
    }

    return {
      boundaryId: String(node.meta?.boundaryId ?? ''),
      key,
      index,
    }
  }

  private _makeObservedRaphPaths(basePath: string, dependencyPath: string[]): string[] {
    const path = this._joinRaphPath(basePath, dependencyPath)
    // Exact PathHandle получает события собственного subtree и замен предков.
    return [path]
  }

  private _clearRaphInputSubscriptions(): void {
    for (const dispose of this._raphInputDisposers) {
      dispose()
    }
    this._raphInputDisposers = []
  }

  private _joinRaphPath(basePath: string, childPath: string[]): string {
    const base = String(basePath ?? '').trim().replace(/\.$/, '')
    const child = childPath
      .map(part => String(part ?? '').trim())
      .filter(Boolean)
      .join('.')

    if (!base) {
      return child
    }
    if (!child) {
      return base
    }

    return `${base}.${child}`
  }
}

function isCollectionEventPath(sourcePath: string, canonical: string): boolean {
  return canonical === sourcePath
    || canonical.startsWith(`${sourcePath}.`)
    || canonical.startsWith(`${sourcePath}[`)
}

// Нормализует target из runtime meta.
function normalizeTarget(raw: unknown): RComponentRenderTarget | null {
  return raw === 'dom' || raw === 'canvas'
    ? raw
    : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function cloneEditValue<T>(value: T): T {
  if (value == null || typeof value !== 'object') {
    return value
  }
  if (typeof structuredClone === 'function') {
    return structuredClone(value)
  }
  return JSON.parse(JSON.stringify(value)) as T
}
