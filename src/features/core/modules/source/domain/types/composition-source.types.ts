import type { ComponentSFCInteractionTrigger } from '@/features/core/modules/domain/types/component/sfc/ir.types'
import type { ComponentSFCEventInputValue } from '@/features/core/modules/domain/types/component/sfc/ports.types'
import type { EndgeSFCRendererTag } from '@/features/core/modules/domain/types/component/sfc/renderer-tags'
import type { I18nCompiledLocales } from '@/features/core/modules/i18n/domain/i18n.types'
import type { EndgeMockReference } from '@/features/core/modules/mock/domain/types/mock-data.type'
import type { ProgramMetadataMap } from '@/features/core/modules/program/domain/types/program-metadata.types'
import type { ProgramDiagnostic } from '@/features/core/modules/program/domain/types/program.types'
import type { ControllerDependencyBindings } from '@/features/core/modules/runtime/domain/controllers/controller.types'
import type { QueryCachePolicy } from '@/features/core/modules/runtime/domain/query-cache.types'
import type { RuntimeHost } from '@/features/core/modules/runtime/domain/runtime-host.types'
import type { RuntimeScopeHandle } from '@/features/core/modules/runtime/domain/runtime-scope.types'
import type { VocabLoadPolicy } from '@/features/core/modules/runtime/domain/vocab-cache.types'
import type { ModuleReference } from '@/features/core/modules/runtime/module/module-reference'
import type { FilterViewControlDefinition } from '@/features/core/modules/source/domain/types/filter-view.type'
import type { SourceExpressionIR, SourceFieldDefinition } from '@/features/core/modules/source/domain/types/source-expression.types'
import type { UpdateMutationStrategy } from '@/features/core/modules/source/domain/types/update-source.types'
import type { EndgeDataMode } from '@/features/core/modules/workspace/domain/workspace.types'

export type CompositionRuntimeKind = 'controller' | 'filter' | 'query' | 'component' | 'composition' | 'stream' | 'filter-view'

export type CompositionActivationMode = 'startup' | 'manual'

export interface CompositionActivationDescriptor {
  mode: CompositionActivationMode
}

interface CompositionResourceDescriptorBase {
  name: string
  path: string
  scopePath: string
  sourceOrder: number
}

type CompositionSourceAssetResourceDescriptor = CompositionResourceDescriptorBase & {
  kind: 'style' | 'i18n'
  identity: string
}

type CompositionOperationHistoryResourceDescriptor = CompositionResourceDescriptorBase & {
  kind: 'operation-history'
  operationHistory: {
    limit: number
    limitConfigurationPath: string | null
    shortcuts: OperationHistoryShortcutDescriptor[] | null
  }
}

type CompositionModuleResourceDescriptor = CompositionResourceDescriptorBase & ModuleReference & {
  kind: 'module'
  contextSwitch?: {
    default: ModuleReference | null
    cases: Array<{ when: Readonly<Record<string, string>>, reference: ModuleReference | null }>
  }
}

// `name: resource('module:export')`: named shared module resource of a scope.
export type CompositionSharedResourceDescriptor = CompositionResourceDescriptorBase & {
  kind: 'module-resource'
  // Selected `module:export` for the build context.
  reference: string
  contextSwitch?: {
    default: string | null
    cases: Array<{ when: Readonly<Record<string, string>>, reference: string | null }>
  }
}

export type CompositionResourceDescriptor
  = | CompositionSourceAssetResourceDescriptor
    | CompositionOperationHistoryResourceDescriptor
    | CompositionModuleResourceDescriptor
    | CompositionSharedResourceDescriptor

export interface OperationHistoryShortcutDescriptor {
  command: 'undo' | 'redo'
  triggerSet:
    | { kind: 'configuration', path: string }
    | { kind: 'literal', value: ComponentSFCInteractionTrigger[] }
}

// Материализованный i18n-resource внутри Composition program artifact.
export interface CompositionI18nResourceArtifact {
  name: string
  path: string
  scopePath: string
  identity: string
  sourceOrder: number
  messages: I18nCompiledLocales
}

export interface CompositionScopeDescriptor {
  name: string
  // Публичный path; implicit scope_default имеет path "scope_default".
  path: string
  parentPath: string | null
  activationOverride: CompositionActivationDescriptor | null
  effectiveActivation: CompositionActivationDescriptor
  // `.enabledWhen(context({...}))`: условие сборки (вместе с условиями предков). Scope в программе — условие выполнено.
  enabledWhen?: Readonly<Record<string, string>>
  // `.activateWhen(expr)`: runtime-условие; true → activate, false → deactivate. effectiveActivation при этом manual.
  activateWhen?: CompositionBindingValue
  // Data dependencies, активируемые вместе с lifecycle scope.
  data?: string[]
  resources: string[]
  runtimes: string[]
  children: string[]
  sourceOrder: number
}

export type CompositionBindingValue
  = | { kind: 'literal', value: unknown }
    | { kind: 'output', runtime: string, output: string }
    | { kind: 'outputs', runtime: string, outputs?: string[] }
    | { kind: 'store', key: string }
    | { kind: 'data', data: string, path: string, metaSource?: CompositionMetaSourceBinding }
    | { kind: 'runtime-metadata', runtime: string, namespace?: string }
    | { kind: 'filter-fields', runtime: string, fields: string[] }
    | {
      kind: 'data-view'
      data: string
      path: string
      identity: string
      props: Record<string, CompositionBindingValue>
      metaSource?: CompositionMetaSourceBinding
    }
    | { kind: 'expression', expression: SourceExpressionIR }

// Явная provenance-ссылка Meta-plane для преобразованного входного значения.
export interface CompositionMetaSourceBinding {
  data: string
  path: string
  key?: string
  fields?: Record<string, string>
}

export interface CompositionDataDescriptor {
  name: string
  // Полный data path. Для root data совпадает с name.
  path?: string
  // Lifecycle scope, которому принадлежит dependency.
  scopePath?: string
  kind: 'store' | 'vocab'
  identity: string
  // Политика разрешения Store; для Vocab не используется.
  resolution?: 'contextual' | 'isolated' | 'injected'
  // Provider slot для нескольких Store instances с одной identity.
  slot?: string | null
  // Нормализованная политика загрузки Vocab; для Store не используется.
  policy?: VocabLoadPolicy
}

export interface CompositionStorePublication {
  data: string
  fields: Record<string, string>
}

export interface CompositionFilterFieldsSlice {
  kind: 'filter-fields'
  runtimeId: string
  runtimeName: string
  fieldKeys: string[]
  fields: SourceFieldDefinition[]
  values: Record<string, unknown>
}

export interface CompositionRuntimeDescriptor {
  name: string
  // Полный публичный path runtime внутри Composition.
  path: string
  // Внутренний путь, владеющий RuntimeScope.
  scopePath: string
  // Смещения Source для authoring-инструментов; runtime их не интерпретирует.
  sourceLocations?: {
    runtime: { start: number, end: number }
    call: { start: number, end: number }
    withProps: { start: number, end: number } | null
  }
  controllerDependencies?: ControllerDependencyBindings
  kind: CompositionRuntimeKind
  identity: string
  // Compiler-resolved selector metadata. Runtime executes only kind/identity above.
  contextSwitch?: {
    selected: 'default' | number
    default: { kind: CompositionRuntimeKind, identity: string }
    cases: Array<{
      when: Readonly<Record<string, string>>
      kind: CompositionRuntimeKind
      identity: string
    }>
  }
  // Явный override в месте вызова runtime.
  activationOverride: CompositionActivationDescriptor | null
  // Compiler-linked activation, которую runtime применяет без интерпретации source.
  effectiveActivation: CompositionActivationDescriptor
  // Ошибка автоматического монтирования этого вложенного экземпляра не отклоняет mount владельца.
  isolateStartupErrors?: true
  // `.enabledWhen(context({...}))`: условие сборки (вместе с условиями scope-предков). Runtime в программе — условие выполнено.
  enabledWhen?: Readonly<Record<string, string>>
  // `.activateWhen(expr)`: runtime-условие; true → activate, false → deactivate. effectiveActivation при этом manual.
  activateWhen?: CompositionBindingValue
  fields?: string[]
  controls?: Record<string, FilterViewControlDefinition>
  componentIdentity?: string
  renderers?: Partial<Record<EndgeSFCRendererTag, string>>
  // Every statically possible renderer selection per tag (all contextSwitch branches),
  // used only for validation; stripped from execution bundles.
  rendererVariants?: Partial<Record<EndgeSFCRendererTag, string[]>>
  persistKey?: string
  props: Record<string, CompositionBindingValue>
  // Локальный data alias child -> data alias owner Composition.
  dataBindings?: Record<string, string>
  storeTo: CompositionStorePublication[]
  // `.cache({...})` Query-ноды: политика кэша HTTP-ответа REST GET для запусков этого экземпляра.
  // Публикацию outputs в Store по-прежнему выполняет `.storeTo(...)` Composition.
  cache?: QueryCachePolicy
  // Псевдонимы данных Store, получающие нормализованные события Stream.
  dispatchTo?: string[]
  // Необязательная политика пакетной обработки событий, принадлежащая Composition.
  batch?: {
    maxItems: number
    maxWaitMs: number
  }
}

export interface CompositionRuntimeChildHandle {
  name: string
  descriptor: CompositionRuntimeDescriptor
  runtime: RuntimeHost<any, any>
}

// Источник изменения для управляемого повторного запуска Query.
export type CompositionChangeSource
  = | { kind: 'runtime-output', runtime: string, output: string }
    | { kind: 'prop', path: string }
    | { kind: 'data', data: string, path: string }

export type CompositionHook
  = | { kind: 'mount', target: string }
    | { kind: 'change', source: CompositionChangeSource, target: string, debounceMs: number }
    | { kind: 'success', runtime: string, target: string }
    | CompositionComponentEventHook

export interface ComponentEventApplyUpdateEffect {
  kind: 'apply-update'
  data: string
  update: string
  input?: ComponentSFCEventInputValue
}

export interface ComponentEventStoreMutationEffect {
  kind: 'mutate-store'
  data: string
  mutation: {
    strategy: UpdateMutationStrategy
    path: string
    value?: ComponentSFCEventInputValue
    vars?: Record<string, ComponentSFCEventInputValue>
  }
}

export interface ComponentEventExecuteActionEffect {
  kind: 'execute-action'
  action: string
  input?: ComponentSFCEventInputValue
  target?: { runtime: string, ref: string }
}

export type CompositionComponentEventEffect
  = { kind: 'controller-command', runtime: string, command: string, input?: ComponentSFCEventInputValue }
    | ComponentEventApplyUpdateEffect
    | ComponentEventStoreMutationEffect
    | ComponentEventExecuteActionEffect

export interface CompositionComponentEventHook {
  kind: 'event'
  runtime: string
  event: string
  effect: CompositionComponentEventEffect
}

export interface CompositionRuntimeOutputDescriptor {
  key: string
  kind: 'runtime'
  runtime: string
  output?: string
}

export interface CompositionScopeOutputDescriptor {
  key: string
  kind: 'scope'
  scope: string
}

export type CompositionOutputDescriptor
  = | CompositionRuntimeOutputDescriptor
    | CompositionScopeOutputDescriptor

export type CompositionPreviewLiteral
  = | null
    | string
    | number
    | boolean
    | CompositionPreviewLiteral[]
    | { [key: string]: CompositionPreviewLiteral }

export type CompositionPreviewPropValue
  = | { kind: 'literal', value: CompositionPreviewLiteral }
    | EndgeMockReference

export type CompositionPreviewProps = Record<string, CompositionPreviewPropValue>

export interface CompositionSourceDocument {
  // Локальный override режима данных; отсутствие значения наследует runtime ancestry.
  dataMode?: EndgeDataMode | null
  // Всегда поставлять Mock-данные дерева; без поля решает режим его узлов.
  includeMocks?: boolean
  activation: CompositionActivationDescriptor | null
  // Публичный props contract Composition.
  props: SourceFieldDefinition[]
  // Preview-only fixtures. Не являются runtime defaults.
  previewProps?: CompositionPreviewProps | null
  data: CompositionDataDescriptor[]
  resources: CompositionResourceDescriptor[]
  scopes: CompositionScopeDescriptor[]
  runtimes: CompositionRuntimeDescriptor[]
  hooks: CompositionHook[]
  outputs: CompositionOutputDescriptor[]
}

// Добавление data dependency в canonical Composition source.
export interface CompositionSourceAddDataPatch {
  type: 'add-data'
  name: string
  kind: CompositionDataDescriptor['kind']
  identity: string
}

// Добавление owned resource в canonical Composition source.
export interface CompositionSourceAddResourcePatch {
  type: 'add-resource'
  name: string
  kind: CompositionResourceDescriptor['kind']
  identity?: string
  version?: string
}

// Добавление runtime dependency в canonical Composition source.
export interface CompositionSourceAddRuntimePatch {
  type: 'add-runtime'
  name: string
  kind: Exclude<CompositionRuntimeKind, 'filter-view'>
  identity: string
  activation?: CompositionActivationMode
}

// Одна узкая source-preserving операция над Composition dependencies.
export type CompositionSourcePatchOperation
  = | CompositionSourceAddDataPatch
    | CompositionSourceAddResourcePatch
    | CompositionSourceAddRuntimePatch

// Composition source patch: одиночная операция или атомарная пачка.
export type CompositionSourcePatch
  = | CompositionSourcePatchOperation
    | CompositionSourcePatchOperation[]

// Нормализованная связь input runtime-ноды.
export interface CompositionRuntimeInputConnection {
  targetRuntime: string
  targetProp: string
  source: CompositionBindingValue
}

// Явная передача Store data из owner Composition во вложенную Composition.
export interface CompositionRuntimeDataConnection {
  targetRuntime: string
  targetData: string
  sourceData: string
}

// Нормализованный trigger логического update runtime-ноды.
export interface CompositionRuntimeUpdateConnection {
  id: string
  source: CompositionChangeSource
  targetRuntime: string
  updateKind: 'run'
  debounceMs: number
}

// Запуск target Query после успешного выполнения source Query.
export interface CompositionRuntimeSuccessConnection {
  id: string
  sourceRuntime: string
  targetRuntime: string
  updateKind: 'run'
}

// Публикация output runtime-ноды в Composition data.
export interface CompositionRuntimePublicationConnection {
  id: string
  sourceRuntime: string
  sourceOutput: string
  targetData: string
  targetPath: string
}

// Действие, выполняемое после mount всего графа.
export interface CompositionRuntimeMountConnection {
  targetRuntime: string
  updateKind: 'run'
}

export interface CompositionRuntimeEventConnection extends CompositionComponentEventHook {
  id: string
}

// Исполняемый граф Composition, построенный компилятором из source document.
export interface CompositionRuntimeGraph {
  inputs: CompositionRuntimeInputConnection[]
  dataInputs?: CompositionRuntimeDataConnection[]
  updates: CompositionRuntimeUpdateConnection[]
  // Optional для чтения artifacts, скомпилированных до появления onSuccess.
  successes?: CompositionRuntimeSuccessConnection[]
  publications: CompositionRuntimePublicationConnection[]
  mounts: CompositionRuntimeMountConnection[]
  // Семантические эффекты Event компонента, принадлежащие этой Composition.
  events?: CompositionRuntimeEventConnection[]
}

// Payload Composition artifact без runtime state.
export interface CompositionProgramPayload extends CompositionSourceDocument {
  // Optional parser tree retained for inspection; runtime does not require it.
  ast?: unknown
  type: 'composition'
  sourceVersion: number
  // Снимки словарей, которые runtime читает без обращения к Domain.
  i18nResources?: CompositionI18nResourceArtifact[]
  graph: CompositionRuntimeGraph
}

export interface CompositionSourceCompileResult {
  ast: unknown | null
  document: CompositionSourceDocument | null
  artifact: CompositionProgramPayload | null
  metadata: ProgramMetadataMap
  diagnostics: Omit<ProgramDiagnostic, 'entityRef'>[]
}

export interface CompositionRuntimeOutputHandle {
  kind: 'runtime'
  runtime: RuntimeHost<any, any> | null
  output?: string
}

// Публичный контракт Composition host без зависимости Domain от concrete Model runtime.
export interface CompositionRuntimeHostHandle extends RuntimeHost<'composition', any, CompositionProgramPayload> {
  mountGraph: () => Promise<void>
  getChild: (name: string) => RuntimeHost<any, any> | null
  getChildren: () => CompositionRuntimeChildHandle[]
  getFilterFieldsSlice: (runtimeName: string, fieldKeys: string[]) => CompositionFilterFieldsSlice | null
  getOutputs: () => Readonly<Record<string, CompositionPublicOutputHandle>>
  getScope: (path: string) => RuntimeScopeHandle | null
  getRuntimeHandle: (path: string) => CompositionRuntimeActivationHandle | null
  getOutput: (name: string) => unknown
  getDataSnapshot: () => Readonly<Record<string, unknown>>
  getProps: () => Readonly<Record<string, unknown>>
  getDataPath: (name: string, path?: string) => string
}

export interface CompositionRuntimeActivationOptions {
  /** Overrides declared props for this activation of a nested Composition. */
  props?: Record<string, unknown>
}

export interface CompositionRuntimeActivationHandle {
  readonly path: string
  readonly state: 'inactive' | 'active' | 'paused' | 'disposed'
  readonly runtime: RuntimeHost<any, any> | null
  readonly lastError?: string | null
  activate: (options?: CompositionRuntimeActivationOptions) => Promise<RuntimeHost<any, any>>
  pause: () => Promise<void>
  resume: () => Promise<void>
  deactivate: () => Promise<void>
  dispose: () => Promise<void>
  getOutput: (name: string) => unknown
}

export type CompositionPublicOutputHandle
  = | CompositionRuntimeOutputHandle
    | CompositionRuntimeActivationHandle
    | RuntimeScopeHandle

export interface CompositionMountOptions {
  id?: string
  // Значения публичных Composition props для standalone mount.
  props?: Record<string, unknown>
  // Явные runtime-id Store instances для data aliases.
  dataRuntimes?: Record<string, string>
}

export interface CompositionSession<THost extends CompositionRuntimeHostHandle = CompositionRuntimeHostHandle> {
  id: string
  host: THost
  outputs: Readonly<Record<string, CompositionPublicOutputHandle>>
  output: <T = unknown>(name: string) => T | undefined
  unmount: () => Promise<void>
}
