import type {
  CompiledContextDescriptor,
  CompiledProgramCatalog,
  ExecutionBundle,
  PreparedProgramInstall,
  ProgramHostActionRequirement,
} from './domain/types/execution-bundle.types'
import type {
  ActionProgramPayload,
  ComponentSFCTagRegistryEntry,
  ComputationProgramPayload,
  DataViewProgramPayload,
  EndgeProgramSnapshot,
  EndgeStyleProgramPayload,
  ProgramArtifact,
  ProgramArtifactKey,
  ProgramArtifactRef,
  ProgramArtifactStatus,
  ProgramDiagnostic,
  ProgramEntityType,
  QueryProgramPayload,
} from '@/features/core/modules/program/domain/types/program.types'
import type { CompositionProgramPayload } from '@/features/core/modules/source/domain/types/composition-source.types'
import type { FilterProgramPayload } from '@/features/core/modules/source/domain/types/filter-source.types'
import type { SimulationSourceArtifact } from '@/features/core/modules/source/domain/types/simulation-source.types'
import type { StoreSourceArtifact } from '@/features/core/modules/source/domain/types/store-source.types'
import type { StreamSourceArtifact } from '@/features/core/modules/source/domain/types/stream-source.types'
import type {
  TypeProgramCatalogEntry,
  TypeProgramPayload,
} from '@/features/core/modules/source/domain/types/type-source.types'
import type { UpdateSourceArtifact } from '@/features/core/modules/source/domain/types/update-source.types'
import type { VocabProgramPayload } from '@/features/core/modules/source/domain/types/vocab-source.types'
import { v4 as uuid } from 'uuid'
import { copyBundleJson } from '@/features/core/kernel/tools/bundle-json'
import { EndgeModule } from '@/features/federation/EndgeModule'
import {
  collectProgramArtifactTypes,
  packProgramArtifact,
  readExecutionBundle,
} from './tools/execution-bundle'
import { selectStartupBundle } from './tools/startup-bundle'

/**
 * Хранилище compiled artifacts, полученных после компиляции домена.
 */
export class EndgeProgram_Module extends EndgeModule {
  private _artifacts = new Map<ProgramArtifactKey, ProgramArtifact>()
  private readonly _freshnessChecks = new Map<
    ProgramArtifactKey,
    () => boolean
  >()

  private readonly _validating = new Set<ProgramArtifactKey>()
  private _indexByIdentity = new Map<ProgramArtifactKey, ProgramArtifactKey>()

  // Для компонентов в пользовательским SFC <Тегом>
  private _componentIdentityByTag = new Map<string, string>()

  private _status: ProgramArtifactStatus = 'valid'
  private _compilerVersion = '0'
  private _programId: string | null = null
  private _startupProgramId: string | null = null
  private _executionGraphVersion: 1 | undefined
  private _exportScope: 'startup-composition' | undefined
  private _createdAt = ''
  private _hostActions: ProgramHostActionRequirement[] = []
  private _catalog: CompiledProgramCatalog = { folders: {}, documents: {} }
  private _compiledContext: CompiledContextDescriptor | null = null
  private _catalogIsCurrent: (() => boolean) | null = null
  private _immutableBundle = false

  public get programId(): string | null {
    return this._programId
  }

  public get catalog(): Readonly<CompiledProgramCatalog> {
    return this._catalog
  }

  /**
   * Публикует завершённый compile snapshot; incremental builds не создают новую экспортируемую сборку.
   */
  public completeCompile(
    catalog: CompiledProgramCatalog,
    context: CompiledContextDescriptor,
    isCurrent?: () => boolean,
    hostActions: ProgramHostActionRequirement[] = [],
  ): void {
    if (this._status === 'error') {
      return
    }
    this._catalog = copyBundleJson(
      catalog,
    ) as unknown as CompiledProgramCatalog
    this._compiledContext = copyBundleJson(
      context,
    ) as unknown as CompiledContextDescriptor
    this._hostActions = copyBundleJson(hostActions) as unknown as ProgramHostActionRequirement[]
    this._catalogIsCurrent = isCurrent ?? null
    this._createdAt = new Date().toISOString()
    this._exportScope = undefined
    this._executionGraphVersion = 1
    this._programId = uuid()
    this._startupProgramId = null
    this.notify()
  }

  /**
   * Упаковывает проверенную текущую программу без второго постоянного владельца artifacts.
   */
  public exportBundle(options: { includeAst?: boolean, scope?: 'complete-model' | 'startup-composition' } = {}): ExecutionBundle {
    if (options.scope !== undefined && !['complete-model', 'startup-composition'].includes(options.scope)) {
      throw new Error('[Bundle] Unsupported export scope')
    }
    const checked = new Set<ProgramArtifactKey>()
    for (const artifact of this._artifacts.values()) {
      this._getArtifact(artifact.ref.entityType, artifact.ref.id ?? artifact.ref.identity, checked)
    }
    if (
      !this._programId
      || !this._compiledContext
      || this._status === 'error'
      || this._catalogIsCurrent?.() === false
    ) {
      throw new Error('[Bundle] Complete current compilation is required')
    }
    if (options.scope === 'startup-composition' && this._executionGraphVersion !== 1) {
      throw new Error('[Bundle] Recompile the model before exporting a context-specific program')
    }
    if ((options.scope === 'startup-composition' || this._exportScope === 'startup-composition') && options.includeAst) {
      throw new Error('[Bundle] AST is not allowed in a context-specific export')
    }
    const controllerFeatures = new Set<'retention-v1' | 'page-cache-v1'>()
    for (const artifact of this.getArtifacts()) {
      if (artifact.ref.entityType !== 'composition') {
        continue
      }
      for (const runtime of (artifact.payload as CompositionProgramPayload).runtimes) {
        if (runtime.kind === 'controller' && runtime.identity === 'endge.collection-window' && runtime.props?.retention) {
          controllerFeatures.add('retention-v1')
        }
        if (Object.values(runtime.controllerDependencies ?? {
        }).some(binding => 'query' in binding && binding.cache)) {
          controllerFeatures.add('page-cache-v1')
        }
      }
    }
    const bundle: ExecutionBundle = {
      ...(this._exportScope ? { exportScope: this._exportScope } : {}),
      ...(this._executionGraphVersion ? { executionGraphVersion: this._executionGraphVersion } : {}),
      version: 1,
      programId: this._programId,
      compilerVersion: this._compilerVersion,
      createdAt: this._createdAt,
      context: this._compiledContext,
      catalog: this._catalog,
      requirements: {
        ...(controllerFeatures.size ? { controllerFeatures: [...controllerFeatures] } : {}),
        hostControllers: this.getArtifacts().filter(artifact => artifact.ref.entityType === 'controller').map((artifact) => {
          const definition = (artifact.payload as import('@/features/core/modules/runtime/domain/controllers/controller.types').ControllerProgramPayload).definition
          return { identity: definition.identity, providerKey: definition.defaultProviderKey }
        }),
        ...(this._hostActions.length ? { hostActions: this._hostActions } : {}),
        artifactTypes: collectProgramArtifactTypes(this.getArtifacts()),
        componentTags: this.getComponentTags(),
      },
      artifacts: Object.fromEntries(
        [...this._artifacts].map(([key, artifact]) => [
          key,
          packProgramArtifact(artifact, options.includeAst === true),
        ]),
      ),
    }
    if (options.scope === 'startup-composition') {
      this._startupProgramId ??= uuid()
      return readExecutionBundle(selectStartupBundle(bundle, this._startupProgramId))
    }
    return readExecutionBundle(bundle)
  }

  public prepareInstall(value: unknown): PreparedProgramInstall {
    return { bundle: readExecutionBundle(value) }
  }

  /**
   * Строит все индексы до замены, не публикуя промежуточную очищенную программу.
   */
  public installBundle(prepared: PreparedProgramInstall): void {
    const value = readExecutionBundle(prepared.bundle)
    const artifacts = new Map(Object.entries(value.artifacts))
    const identities = new Map(
      [...artifacts].map(([key, item]) => [
        `${item.ref.entityType}:${item.ref.identity}`,
        key,
      ]),
    )
    const tags = new Map(
      value.requirements.componentTags.map(item => [item.tag, item.identity]),
    )
    this._artifacts = artifacts
    this._indexByIdentity = identities
    this._componentIdentityByTag = tags
    this._freshnessChecks.clear()
    this._validating.clear()
    this._immutableBundle = ![...artifacts.values()].some(hasStaleDiagnostic)
    this._catalogIsCurrent = null
    this._hostActions = value.requirements.hostActions ?? []
    this._catalog = value.catalog
    this._compiledContext = value.context
    this._compilerVersion = value.compilerVersion
    this._exportScope = value.exportScope
    this._executionGraphVersion = value.executionGraphVersion
    this._startupProgramId = value.exportScope ? value.programId : null
    this._programId = value.programId
    this._createdAt = value.createdAt
    this.recalculateStatus()
  }

  /**
   * Возвращает общий статус текущей compiled program.
   */
  public get status(): ProgramArtifactStatus {
    return this._status
  }

  /**
   * Возвращает версию компилятора, которой собрана текущая program.
   */
  public get compilerVersion(): string {
    return this._compilerVersion
  }

  /**
   * Открывает новую сессию компиляции и очищает предыдущие artifacts.
   */
  public beginCompile(compilerVersion: string): void {
    this.clear()
    this._compilerVersion = compilerVersion
  }

  /**
   * Обновляет общий статус program с учетом приоритета warning/error.
   */
  public setStatus(status: ProgramArtifactStatus): void {
    this._status = mergeStatus(this._status, status)
  }

  /**
   * Пересчитывает общий status после compiler linking pass.
   */
  public recalculateStatus(): void {
    this._status = 'valid'
    for (const artifact of this._artifacts.values()) {
      this._status = mergeStatus(this._status, artifact.status)
    }
    this.notify()
  }

  /**
   * Добавляет compiled artifact и индексирует его по id и identity.
   */
  public addArtifact<TPayload>(
    artifact: ProgramArtifact<TPayload>,
    isCurrent?: () => boolean,
  ): ProgramArtifact<TPayload> {
    this._immutableBundle = false
    this._hostActions = []
    this._programId = null
    const key = this._keyFor(artifact.ref.entityType, artifact.ref.id)
    const previous = this._artifacts.get(key)
    if (previous) {
      const oldIdentityKey = this._keyFor(
        previous.ref.entityType,
        previous.ref.identity,
      )
      if (this._indexByIdentity.get(oldIdentityKey) === key) {
        this._indexByIdentity.delete(oldIdentityKey)
      }
      if (
        previous.sourceHash !== artifact.sourceHash
        || previous.contextHash !== artifact.contextHash
        || previous.compilerVersion !== artifact.compilerVersion
      ) {
        for (const dependent of this._artifacts.values()) {
          if (
            dependent !== previous
            && dependent.dependencies.some(
              dependency =>
                dependency.entityType === previous.ref.entityType
                && (dependency.identity === previous.ref.identity
                  || String(dependency.id) === String(previous.ref.id)),
            )
          ) {
            this._markStale(dependent, 'program-dependency-stale')
          }
        }
      }
    }
    this._freshnessChecks.delete(key)
    if (isCurrent) {
      this._freshnessChecks.set(key, isCurrent)
    }
    this._artifacts.set(key, artifact as ProgramArtifact)
    this._indexByIdentity.set(
      this._keyFor(artifact.ref.entityType, artifact.ref.identity),
      key,
    )
    if (previous) {
      this.recalculateStatus()
    }
    else {
      this.setStatus(artifact.status)
      this.notify()
    }
    return artifact
  }

  /**
   * Заменяет build-derived registry пользовательских SFC tags.
   */
  public setComponentTags(
    entries: readonly ComponentSFCTagRegistryEntry[],
  ): void {
    this._componentIdentityByTag.clear()
    for (const entry of entries) {
      this._componentIdentityByTag.set(entry.tag, entry.identity)
    }
    this.notify()
  }

  /**
   * Разрешает пользовательский SFC tag в persisted identity компонента.
   */
  public resolveComponentTag(tag: string): string | null {
    return this._componentIdentityByTag.get(tag) ?? null
  }

  /**
   * Возвращает snapshot build-derived registry без выдачи mutable Map наружу.
   */
  public getComponentTags(): ComponentSFCTagRegistryEntry[] {
    return Array.from(this._componentIdentityByTag, ([tag, identity]) => ({
      tag,
      identity,
    }))
  }

  /**
   * Возвращает artifact по типу сущности и id или identity.
   */
  public getArtifact<TPayload = unknown>(
    entityType: ProgramEntityType,
    idOrIdentity: string | number,
  ): ProgramArtifact<TPayload> | null {
    return this._getArtifact<TPayload>(entityType, idOrIdentity, null).artifact
  }

  private _getArtifact<TPayload = unknown>(
    entityType: ProgramEntityType,
    idOrIdentity: string | number,
    checked: Set<ProgramArtifactKey> | null,
  ): { artifact: ProgramArtifact<TPayload> | null, cycleSkipped: boolean } {
    const key = this._keyFor(entityType, idOrIdentity)
    const resolvedKey = this._artifacts.has(key)
      ? key
      : this._indexByIdentity.get(key)
    const artifact = resolvedKey ? this._artifacts.get(resolvedKey) : null
    if (!artifact || !resolvedKey || artifact.status === 'error') {
      return {
        artifact: (artifact as ProgramArtifact<TPayload> | null) ?? null,
        cycleSkipped: false,
      }
    }
    if (this._immutableBundle && this._freshnessChecks.size === 0) {
      return {
        artifact: artifact as ProgramArtifact<TPayload>,
        cycleSkipped: false,
      }
    }
    if (checked?.has(resolvedKey)) {
      return {
        artifact: artifact as ProgramArtifact<TPayload>,
        cycleSkipped: false,
      }
    }
    if (this._validating.has(resolvedKey)) {
      return {
        artifact: artifact as ProgramArtifact<TPayload>,
        cycleSkipped: true,
      }
    }

    this._validating.add(resolvedKey)
    let cycleSkipped = false
    try {
      if (this._freshnessChecks.get(resolvedKey)?.() === false) {
        this._markStale(artifact, 'program-artifact-stale')
      }
      else if (artifact.dependencies.length > 0) {
        const visited = checked ?? new Set<ProgramArtifactKey>()
        for (const dependency of artifact.dependencies) {
          const primaryId = dependency.id ?? dependency.identity
          let lookup = this._getArtifact(
            dependency.entityType as ProgramEntityType,
            primaryId,
            visited,
          )
          if (
            !lookup.artifact
            && dependency.identity
            && dependency.id != null
            && String(dependency.id) !== String(dependency.identity)
          ) {
            lookup = this._getArtifact(
              dependency.entityType as ProgramEntityType,
              dependency.identity,
              visited,
            )
          }
          if (lookup.cycleSkipped) {
            cycleSkipped = true
          }
          if (lookup.artifact && hasStaleDiagnostic(lookup.artifact)) {
            this._markStale(artifact, 'program-dependency-stale')
            break
          }
        }
        if (!cycleSkipped) {
          visited.add(resolvedKey)
        }
      }
      else if (checked) {
        checked.add(resolvedKey)
      }
    }
    finally {
      this._validating.delete(resolvedKey)
    }
    return {
      artifact: artifact as ProgramArtifact<TPayload>,
      cycleSkipped,
    }
  }

  /**
   * Возвращает artifact по compact reference.
   */
  public getArtifactByRef<TPayload = unknown>(
    ref: Pick<ProgramArtifactRef, 'entityType'> & {
      id?: string | number
      identity?: string
    },
  ): ProgramArtifact<TPayload> | null {
    const idOrIdentity = ref.id ?? ref.identity
    if (idOrIdentity == null) {
      return null
    }
    return this.getArtifact<TPayload>(ref.entityType, idOrIdentity)
  }

  /**
   * Возвращает скомпилированный артефакт Action по id или identity.
   */
  public getActionArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<ActionProgramPayload> | null {
    return this.getArtifact<ActionProgramPayload>('action', idOrIdentity)
  }

  /**
   * Возвращает compiled query artifact по id или identity.
   */
  public getQueryArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<QueryProgramPayload> | null {
    return this.getArtifact<QueryProgramPayload>('query', idOrIdentity)
  }

  /**
   * Возвращает compiled Vocab artifact по id или identity.
   */
  public getVocabArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<VocabProgramPayload> | null {
    return this.getArtifact<VocabProgramPayload>('vocab', idOrIdentity)
  }

  /**
   * Возвращает скомпилированный артефакт Computation по id или identity.
   */
  public getComputationArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<ComputationProgramPayload> | null {
    return this.getArtifact<ComputationProgramPayload>(
      'computation',
      idOrIdentity,
    )
  }

  /**
   * Возвращает compiled DataView artifact по id или identity.
   */
  public getDataViewArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<DataViewProgramPayload> | null {
    return this.getArtifact<DataViewProgramPayload>('data-view', idOrIdentity)
  }

  /**
   * Возвращает compiled Store artifact по id или identity.
   */
  public getStoreArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<StoreSourceArtifact> | null {
    return this.getArtifact<StoreSourceArtifact>('store', idOrIdentity)
  }

  /**
   * Возвращает compiled Stream artifact по id или identity.
   */
  public getStreamArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<StreamSourceArtifact> | null {
    return this.getArtifact<StreamSourceArtifact>('stream', idOrIdentity)
  }

  /**
   * Возвращает compiled Simulation artifact по id или identity.
   */
  public getSimulationArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<SimulationSourceArtifact> | null {
    return this.getArtifact<SimulationSourceArtifact>(
      'simulation',
      idOrIdentity,
    )
  }

  /**
   * Возвращает compiled Update artifact по id или identity.
   */
  public getUpdateArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<UpdateSourceArtifact> | null {
    return this.getArtifact<UpdateSourceArtifact>('update', idOrIdentity)
  }

  /**
   * Возвращает compiled Filter artifact по id или identity.
   */
  public getFilterArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<FilterProgramPayload> | null {
    return this.getArtifact<FilterProgramPayload>('filter', idOrIdentity)
  }

  /**
   * Возвращает compiled Composition artifact по id или identity.
   */
  public getCompositionArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<CompositionProgramPayload> | null {
    return this.getArtifact<CompositionProgramPayload>(
      'composition',
      idOrIdentity,
    )
  }

  /**
   * Возвращает скомпилированный документ EndgeCSS по сохранённому id или identity.
   */
  public getStyleArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<EndgeStyleProgramPayload> | null {
    return this.getArtifact<EndgeStyleProgramPayload>('style', idOrIdentity)
  }

  /**
   * Возвращает один артефакт Type, принадлежащий компилятору.
   */
  public getTypeArtifact(
    idOrIdentity: string | number,
  ): ProgramArtifact<TypeProgramPayload> | null {
    return this.getArtifact<TypeProgramPayload>('type', idOrIdentity)
  }

  /**
   * Стабильный каталог для редактора, полученный только из скомпилированных артефактов Type.
   */
  public getTypeCatalog(): TypeProgramCatalogEntry[] {
    return this.getArtifacts()
      .filter(
        (artifact): artifact is ProgramArtifact<TypeProgramPayload> =>
          artifact.ref.entityType === 'type',
      )
      .map(artifact => ({
        id: artifact.ref.id,
        identity: artifact.ref.identity,
        displayName: artifact.payload.displayName ?? artifact.ref.identity,
        category: artifact.payload.category ?? 'user',
        sourceVersion: artifact.payload.sourceVersion,
        definition: artifact.payload.definition,
        runtimeType: artifact.payload.runtimeType,
        entityReference: artifact.payload.entityReference,
        status: artifact.status,
      }))
      .sort((left, right) => {
        const rank = { primitive: 0, reference: 1, user: 2 }
        return (
          rank[left.category] - rank[right.category]
          || left.displayName.localeCompare(right.displayName)
        )
      })
  }

  /**
   * Возвращает diagnostics для конкретного artifact или всей program.
   */
  public getDiagnostics(
    ref?: Pick<ProgramArtifactRef, 'entityType'> & {
      id?: string | number
      identity?: string
    },
  ): ProgramDiagnostic[] {
    if (ref) {
      return this.getArtifactByRef(ref)?.diagnostics ?? []
    }

    const diagnostics: ProgramDiagnostic[] = []
    for (const artifact of this._artifacts.values()) {
      diagnostics.push(...artifact.diagnostics)
    }
    return diagnostics
  }

  /**
   * Возвращает все compiled artifacts.
   */
  public getArtifacts(): ProgramArtifact[] {
    return Array.from(this._artifacts.values())
  }

  /**
   * Очищает compiled program и возвращает статус в `valid`.
   */
  public clear(): void {
    this._startupProgramId = null
    this._executionGraphVersion = undefined
    this._exportScope = undefined
    this._hostActions = []
    this._programId = null
    this._compiledContext = null
    this._catalogIsCurrent = null
    this._catalog = { folders: {}, documents: {} }
    this._artifacts.clear()
    this._freshnessChecks.clear()
    this._validating.clear()
    this._immutableBundle = false
    this._indexByIdentity.clear()
    this._componentIdentityByTag.clear()
    this._status = 'valid'
    this.notify()
  }

  /**
   * Сбрасывает program при reset federation.
   */
  public override reset(): void {
    this.clear()
  }

  /**
   * Включает summary compiled program в диагностическое дерево Module.
   */
  public override createDiagnosticsSnapshot(): EndgeProgramSnapshot {
    return this.snapshot()
  }

  /**
   * Формирует summary snapshot для диагностики compiled program.
   */
  public snapshot(): EndgeProgramSnapshot {
    const artifacts = this.getArtifacts()
    const byStatus: Record<ProgramArtifactStatus, number> = {
      valid: 0,
      warning: 0,
      error: 0,
    }
    const byEntityType: Record<string, number> = {}

    for (const artifact of artifacts) {
      byStatus[artifact.status] += 1
      byEntityType[artifact.ref.entityType]
        = (byEntityType[artifact.ref.entityType] ?? 0) + 1
    }

    return {
      generatedAt: Date.now(),
      status: this._status,
      compilerVersion: this._compilerVersion,
      total: artifacts.length,
      byStatus,
      byEntityType,
      diagnostics: this.getDiagnostics(),
      artifacts: artifacts.map(artifact => ({
        ref: artifact.ref,
        status: artifact.status,
        diagnostics: artifact.diagnostics.length,
        dependencies: artifact.dependencies.length,
        capabilities: [...artifact.capabilities],
        sourceHash: artifact.sourceHash,
        compilerVersion: artifact.compilerVersion,
      })),
    }
  }

  /**
   * Внутренний helper модуля: key For.
   */
  private _markStale(artifact: ProgramArtifact, code: string): void {
    if (artifact.diagnostics.some(item => item.code === code)) {
      return
    }
    artifact.status = 'error'
    artifact.capabilities = []
    artifact.diagnostics.push({
      severity: 'error',
      code,
      entityRef: artifact.ref,
      message: `Artifact "${artifact.ref.identity}" is stale. Rebuild the program before execution.`,
    })
    this._status = 'error'
    this.notify()
  }

  private _keyFor(
    entityType: ProgramEntityType,
    idOrIdentity: string | number,
  ): ProgramArtifactKey {
    return `${entityType}:${String(idOrIdentity ?? '').trim()}`
  }
}

function hasStaleDiagnostic(artifact: ProgramArtifact): boolean {
  return artifact.diagnostics.some(
    diagnostic =>
      diagnostic.code === 'program-artifact-stale'
      || diagnostic.code === 'program-dependency-stale',
  )
}

function mergeStatus(
  current: ProgramArtifactStatus,
  next: ProgramArtifactStatus,
): ProgramArtifactStatus {
  if (current === 'error' || next === 'error') {
    return 'error'
  }
  if (current === 'warning' || next === 'warning') {
    return 'warning'
  }
  return 'valid'
}
