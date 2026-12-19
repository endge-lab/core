import type { EndgeWorkspaceStateDriver } from '@/features/core/modules/context/domain/workspace-state.types'

import type {
  DiagnosticsSeverityNumber,
  DiagnosticsShortcutOperation,
  DiagnosticsSignal,
  EndgeDiagnosticsConfiguration,
  EndgeDiagnosticsOutputConfiguration,
  EndgeDiagnosticsRoute,
} from '@/features/core/modules/diagnostics/domain/types/diagnostics.types'
import type { ComponentSFCInteractionKeyboardCondition, ComponentSFCInteractionTrigger, ComponentSFCInteractionTriggerActivation } from '@/features/core/modules/domain/types/component/sfc/ir.types'
import type { EndgeSFCRendererTag } from '@/features/core/modules/domain/types/component/sfc/renderer-tags'
import type { EndgeExecutionContext } from '@/features/core/modules/runtime/domain/execution-context.types'
import type { ModuleRendererReference, ModuleTimelinePresetReference } from '@/features/core/modules/runtime/module/module-reference'
import type { EndgeJSONValue } from '@/features/core/modules/source/domain/types/configuration-source.types'

export type EndgeConfigurationValues = Record<string, Record<string, EndgeJSONValue>>
export type EndgeConfigurationValuePatch = Record<string, Record<string, EndgeValueOverride<EndgeJSONValue>>>

export interface EndgeLocaleDefinition {
  code: string
  displayName: string
  shortLabel: string
  direction?: 'ltr' | 'rtl'
}

export interface EndgeThemeDefinition {
  identity: string
  displayName: string
}

export interface EndgeTimezoneDefinition {
  identity: string
  displayName: string
}

export interface EndgeVariableDefinition {
  name: string
  defaultValue: string
}

// Effective defaults завершения одной SFC edit session.
export interface EndgeSFCEditingConfiguration {
  cancelOn: ComponentSFCInteractionTrigger[]
  commitOn: ComponentSFCInteractionTrigger[]
}

export type EndgeTooltipSide = 'top' | 'right' | 'bottom' | 'left'
export type EndgeTooltipAlign = 'start' | 'center' | 'end'

// Фактические defaults поведения единственного tooltip-слоя, принадлежащего Shell.
export interface EndgeTooltipConfiguration {
  side: EndgeTooltipSide
  align: EndgeTooltipAlign
  openDelay: number
  closeDelay: number
  // Необязательное состояние клавиатуры, требуемое при активации tooltip указателем или focus.
  keyboard?: ComponentSFCInteractionKeyboardCondition
}

// Полная конфигурация, с которой компилируется один Endge context.
export interface EndgeConfiguration {
  userStateDriver?: EndgeWorkspaceStateDriver
  vars: EndgeVariableDefinition[]
  locales: EndgeLocaleDefinition[]
  defaultLocale: string
  fallbackLocale: string
  themes: EndgeThemeDefinition[]
  defaultTheme: string
  timezones: EndgeTimezoneDefinition[]
  defaultTimezone: string
  defaultAuthProfileIdentity: string | null
  sfcAdapterIds: string[]
  defaultSfcAdapterId: string
  // Legacy pinned catalog version or stable shared resource reference `{ resource: 'module:export' }`.
  defaultRenderers?: Partial<Record<EndgeSFCRendererTag, WorkspaceRendererReference>>
  timelinePresets?: WorkspaceTimelinePresetReference[]
  defaultTimelinePreset?: string
  // Effective triggers, которые наследуют editable-узлы без локальных атрибутов.
  sfcEditing: EndgeSFCEditingConfiguration
  // Фактическое поведение tooltip. Визуальные стили принадлежат CSS и хукам адаптера.
  tooltips: EndgeTooltipConfiguration
  // Настройки telemetry, output adapters, routing и snapshots.
  diagnostics: EndgeDiagnosticsConfiguration
  // Сохранённые и фактические значения, сгруппированные по идентификатору документа Configuration.
  values: EndgeConfigurationValues
}

// Глубоко readonly фактическая проекция конфигурации, доступная SFC.
export type EndgePublicConfigurationSnapshot = Readonly<
  Omit<EndgeConfiguration, 'vars' | 'diagnostics' | 'values'>
  & Record<string, unknown>
>

export type EndgeValueOverride<T>
  = | { op: 'set', value: T }
    | { op: 'remove' }

// Независимые override-операции SFC editing для одного configuration layer.
export interface EndgeSFCEditingConfigurationPatch {
  cancelOn?: EndgeValueOverride<ComponentSFCInteractionTrigger[]>
  commitOn?: EndgeValueOverride<ComponentSFCInteractionTrigger[]>
}

// Переопределения tooltip уровня поля для одного слоя каскада конфигурации.
export interface EndgeTooltipConfigurationPatch {
  side?: EndgeValueOverride<EndgeTooltipSide>
  align?: EndgeValueOverride<EndgeTooltipAlign>
  openDelay?: EndgeValueOverride<number>
  closeDelay?: EndgeValueOverride<number>
  keyboard?: EndgeValueOverride<ComponentSFCInteractionKeyboardCondition>
}

export type EndgeCollectionPatchEntry<T>
  = | { key: string, op: 'upsert', value: T }
    | { key: string, op: 'remove' }

export interface EndgeCollectionPatch<T> {
  entries: EndgeCollectionPatchEntry<T>[]
}

// Локальные операции inherit-слоя. Отсутствующее поле наследуется без изменений.
export interface EndgeConfigurationPatch {
  userStateDriver?: EndgeValueOverride<EndgeWorkspaceStateDriver>
  defaultRenderers?: Partial<Record<EndgeSFCRendererTag, EndgeValueOverride<WorkspaceRendererReference>>>
  vars?: EndgeCollectionPatch<EndgeVariableDefinition>
  locales?: EndgeCollectionPatch<EndgeLocaleDefinition>
  defaultLocale?: EndgeValueOverride<string>
  fallbackLocale?: EndgeValueOverride<string>
  themes?: EndgeCollectionPatch<EndgeThemeDefinition>
  defaultTheme?: EndgeValueOverride<string>
  timezones?: EndgeCollectionPatch<EndgeTimezoneDefinition>
  defaultTimezone?: EndgeValueOverride<string>
  defaultAuthProfileIdentity?: EndgeValueOverride<string>
  sfcAdapterIds?: EndgeCollectionPatch<string>
  defaultSfcAdapterId?: EndgeValueOverride<string>
  sfcEditing?: EndgeSFCEditingConfigurationPatch
  tooltips?: EndgeTooltipConfigurationPatch
  // Локальный contribution diagnostics для текущего configuration layer.
  diagnostics?: EndgeDiagnosticsConfigurationPatch
  // Переопределения значений Configuration уровня поля, основанных на Source.
  values?: EndgeConfigurationValuePatch
}

// Patch локальной collection policy модуля диагностики.
export interface EndgeDiagnosticsCollectionPatch {
  enabled?: EndgeValueOverride<boolean>
  signals?: EndgeCollectionPatch<DiagnosticsSignal>
  minSeverity?: EndgeValueOverride<DiagnosticsSeverityNumber>
  maxRecords?: EndgeValueOverride<number>
}

// Patch telemetry configuration с merge outputs и routes по стабильному id.
export interface EndgeDiagnosticsTelemetryPatch {
  collection?: EndgeDiagnosticsCollectionPatch
  outputs?: EndgeCollectionPatch<EndgeDiagnosticsOutputConfiguration>
  routes?: EndgeCollectionPatch<EndgeDiagnosticsRoute>
}

// Patch состава диагностического snapshot.
export interface EndgeDiagnosticsSnapshotContentPatch {
  telemetry?: EndgeValueOverride<boolean>
  problems?: EndgeValueOverride<boolean>
  configuration?: EndgeValueOverride<boolean>
  effectiveConfiguration?: EndgeValueOverride<boolean>
  domain?: EndgeValueOverride<boolean>
  program?: EndgeValueOverride<boolean>
  runtime?: EndgeValueOverride<boolean>
  raphData?: EndgeValueOverride<boolean>
  raphGraph?: EndgeValueOverride<boolean>
}

// Patch условий автоматического snapshot.
export interface EndgeDiagnosticsAutomaticSnapshotPatch {
  enabled?: EndgeValueOverride<boolean>
  errorCount?: EndgeValueOverride<number>
  windowSeconds?: EndgeValueOverride<number>
  cooldownSeconds?: EndgeValueOverride<number>
  outputIds?: EndgeCollectionPatch<string>
}

// Patch snapshot, скачиваемого глобальной комбинацией клавиш.
export interface EndgeDiagnosticsShortcutSnapshotPatch {
  triggerSet?: EndgeValueOverride<ComponentSFCInteractionTriggerActivation>
  content?: EndgeDiagnosticsSnapshotContentPatch
  action?: EndgeValueOverride<NonNullable<EndgeDiagnosticsConfiguration['snapshots']['shortcut']['action']>>
  bindings?: Partial<Record<DiagnosticsShortcutOperation, EndgeValueOverride<ComponentSFCInteractionTriggerActivation>>>
}

// Patch snapshots configuration текущего cascade layer.
export interface EndgeDiagnosticsSnapshotsPatch {
  content?: EndgeDiagnosticsSnapshotContentPatch
  shortcut?: EndgeDiagnosticsShortcutSnapshotPatch
  automatic?: EndgeDiagnosticsAutomaticSnapshotPatch
}

// Patch diagnostics configuration текущего cascade layer.
export interface EndgeDiagnosticsConfigurationPatch {
  telemetry?: EndgeDiagnosticsTelemetryPatch
  snapshots?: EndgeDiagnosticsSnapshotsPatch
  recording?: {
    enabled?: EndgeValueOverride<boolean>
    content?: EndgeDiagnosticsSnapshotContentPatch
  }
}

export type EndgeConfigurationContribution
  = | { mode: 'inherit', patch: EndgeConfigurationPatch }
    | { mode: 'replace', value: EndgeConfiguration }

export type EndgeConfigurationLayer = 'workspace' | { facetIdentity: string }

// Immutable input, передаваемый compiler strategies.
export interface EndgeBuildContext {
  workspaceIdentity: string
  execution: EndgeExecutionContext
  configuration: EndgeConfiguration
  contextHash: string
}

// Stable reference to an exported resource of a connected shared module.
export interface SharedResourceSelection {
  resource: string
}

export type WorkspaceRendererReference = ModuleRendererReference | SharedResourceSelection

// Shared preset entries keep the preset name used by `<TimelineChart preset="...">`.
export type WorkspaceTimelinePresetReference = ModuleTimelinePresetReference | (SharedResourceSelection & { name: string })

export function isSharedResourceSelection(value: unknown): value is SharedResourceSelection {
  return !!value && typeof value === 'object' && typeof (value as { resource?: unknown }).resource === 'string'
}
