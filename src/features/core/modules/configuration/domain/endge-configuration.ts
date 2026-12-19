import type {
  EndgeCollectionPatch,
  EndgeConfiguration,
  EndgeConfigurationContribution,
  EndgeConfigurationPatch,
  EndgeConfigurationValues,
  EndgeDiagnosticsSnapshotContentPatch,
  EndgeLocaleDefinition,
  EndgePublicConfigurationSnapshot,
  EndgeSFCEditingConfiguration,
  EndgeThemeDefinition,
  EndgeTimezoneDefinition,
  EndgeTooltipConfiguration,
  EndgeVariableDefinition,
} from '@/features/core/modules/configuration/domain/types/configuration.type'
import type {
  DiagnosticsAdapterOptionValue,
  DiagnosticsAttributes,
  DiagnosticsFilter,
  DiagnosticsPhase,
  DiagnosticsSeverityNumber,
  DiagnosticsSignal,
  EndgeDiagnosticsConfiguration,
  EndgeDiagnosticsOutputConfiguration,
  EndgeDiagnosticsRoute,
  EndgeDiagnosticsSnapshotContentConfiguration,
} from '@/features/core/modules/diagnostics/domain/types/diagnostics.types'
import type { ComponentSFCInteractionTriggerActivation } from '@/features/core/modules/domain/types/component/sfc/ir.types'
import type { ModuleRendererReference } from '@/features/core/modules/runtime/module/module-reference'
import type { EndgeJSONValue } from '@/features/core/modules/source/domain/types/configuration-source.types'
import { DEFAULT_FALLBACK_LOCALE, DEFAULT_LOCALE, DEFAULT_THEME, DEFAULT_TIMEZONE } from '@/features/core/kernel/constants/kernel.constants'
import { isEndgeJSONValue } from '@/features/core/modules/configuration/domain/configuration-value'
import { DEFAULT_ENDGE_TOOLTIP_CONFIGURATION } from '@/features/core/modules/configuration/domain/tooltip.config'
import { DEFAULT_ENDGE_DIAGNOSTICS_CONFIGURATION, DEFAULT_ENDGE_DIAGNOSTICS_RECORDING_CONTENT } from '@/features/core/modules/diagnostics/config/diagnostics.config'
import { DIAGNOSTICS_SHORTCUT_OPERATIONS } from '@/features/core/modules/diagnostics/domain/diagnostics-shortcuts'
import { normalizeComponentSFCInteractionKeyboardCondition, normalizeComponentSFCInteractionTriggerActivation, normalizeComponentSFCInteractionTriggers } from '@/features/core/modules/domain/component/component-sfc-edit-trigger'
import { DEFAULT_ENDGE_SFC_EDITING_CONFIGURATION } from '@/features/core/modules/domain/component/sfc-editing.config'
import { isEndgeSFCRendererTag } from '@/features/core/modules/domain/types/component/sfc/renderer-tags'
import { isModuleReference, isModuleRendererId, isTimelinePresetName, parseModuleResourceReference } from '@/features/core/modules/runtime/module/module-reference'

const LEGACY_SFC_ADAPTER_IDS: Readonly<Record<string, string>> = {
  'native-vue': 'vue-native',
  'shadcn-vue': 'vue-shadcn',
}

function normalizeUserStateDriver(value: unknown): EndgeConfiguration['userStateDriver'] {
  if (value === undefined || value === 'local' || value === 'indexeddb' || value === 'backend' || value === 'disabled') {
    return value
  }
  throw new Error('[EndgeConfiguration] Invalid user state driver')
}

const DEFAULT_CONFIGURATION_VALUE: EndgeConfiguration = {
  vars: [],
  locales: [
    { code: 'ru', displayName: 'Русский', shortLabel: 'RU', direction: 'ltr' },
    { code: 'en', displayName: 'English', shortLabel: 'EN', direction: 'ltr' },
  ],
  defaultLocale: DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_FALLBACK_LOCALE,
  themes: [
    { identity: 'light', displayName: 'Светлая' },
    { identity: 'dark', displayName: 'Тёмная' },
  ],
  defaultTheme: DEFAULT_THEME,
  timezones: [
    { identity: 'local', displayName: 'Локальное время' },
    { identity: 'UTC', displayName: 'UTC' },
  ],
  defaultTimezone: DEFAULT_TIMEZONE,
  defaultAuthProfileIdentity: null,
  sfcAdapterIds: ['vue-native'],
  defaultSfcAdapterId: 'vue-native',
  sfcEditing: structuredCloneSafe(DEFAULT_ENDGE_SFC_EDITING_CONFIGURATION),
  tooltips: structuredCloneSafe(DEFAULT_ENDGE_TOOLTIP_CONFIGURATION),
  diagnostics: structuredCloneSafe(DEFAULT_ENDGE_DIAGNOSTICS_CONFIGURATION),
  values: {},
}

export const DEFAULT_ENDGE_CONFIGURATION: Readonly<EndgeConfiguration> = Object.freeze(DEFAULT_CONFIGURATION_VALUE)

// Создаёт независимую полную конфигурацию с системными defaults.
export function createDefaultEndgeConfiguration(): EndgeConfiguration {
  return cloneConfiguration(DEFAULT_ENDGE_CONFIGURATION)
}

// Нормализует и строго проверяет полную persisted-конфигурацию.
export function normalizeEndgeConfiguration(input: unknown): EndgeConfiguration {
  if (!isRecord(input)) {
    throw new Error('[EndgeConfiguration] configuration must be an object')
  }

  const locales = normalizeLocales(input.locales)
  const themes = normalizeThemes(input.themes)
  const timezones = normalizeTimezones(input.timezones)
  const sfcAdapterIds = normalizeSfcAdapterIds(input.sfcAdapterIds)
  const localeCodes = locales.map(item => item.code)
  const defaultLocale = requireMember(
    normalizeText(input.defaultLocale) || DEFAULT_LOCALE,
    localeCodes,
    'defaultLocale',
  )
  const fallbackLocale = requireMember(
    normalizeText(input.fallbackLocale) || DEFAULT_FALLBACK_LOCALE,
    localeCodes,
    'fallbackLocale',
  )
  const defaultTheme = requireMember(
    normalizeText(input.defaultTheme) || DEFAULT_THEME,
    themes.map(item => item.identity),
    'defaultTheme',
  )
  const defaultTimezone = requireMember(
    normalizeText(input.defaultTimezone) || DEFAULT_TIMEZONE,
    timezones.map(item => item.identity),
    'defaultTimezone',
  )
  const defaultSfcAdapterId = requireMember(
    normalizeSfcAdapterId(input.defaultSfcAdapterId),
    sfcAdapterIds,
    'defaultSfcAdapterId',
  )
  const defaultRenderers = normalizeDefaultRenderers(input.defaultRenderers)
  const timelinePresets = normalizeTimelinePresets(input.timelinePresets)
  const defaultTimelinePreset = timelinePresets?.find(preset => preset.name === input.defaultTimelinePreset)?.name

  const userStateDriver = normalizeUserStateDriver(input.userStateDriver)
  return {
    ...(userStateDriver ? { userStateDriver } : {}),
    vars: normalizeVars(input.vars),
    locales,
    defaultLocale,
    fallbackLocale,
    themes,
    defaultTheme,
    timezones,
    defaultTimezone,
    defaultAuthProfileIdentity: normalizeNullableText(input.defaultAuthProfileIdentity),
    sfcAdapterIds,
    defaultSfcAdapterId,
    ...(defaultRenderers ? { defaultRenderers } : {}),
    ...(timelinePresets?.length ? { timelinePresets } : {}),
    ...(defaultTimelinePreset ? { defaultTimelinePreset } : {}),
    sfcEditing: normalizeSFCEditingConfiguration(input.sfcEditing),
    tooltips: normalizeTooltipConfiguration(input.tooltips),
    diagnostics: normalizeDiagnosticsConfiguration(input.diagnostics),
    values: normalizeConfigurationValues(input.values),
  }
}

function normalizeTimelinePresets(input: unknown): EndgeConfiguration['timelinePresets'] {
  if (input === undefined) {
    return undefined
  }
  if (!Array.isArray(input)) {
    throw new TypeError('[EndgeConfiguration] timelinePresets must be an array of named module references')
  }
  const names = new Set<string>()
  return input.map((item) => {
    if (isRecord(item) && typeof item.resource === 'string' && isTimelinePresetName(item.name) && !names.has(item.name)) {
      if (!parseModuleResourceReference(item.resource)) {
        throw new TypeError('[EndgeConfiguration] Invalid shared Timeline preset resource')
      }
      names.add(item.name)
      return { name: item.name, resource: item.resource }
    }
    if (!isRecord(item) || !isTimelinePresetName(item.name)
      || typeof item.identity !== 'string' || typeof item.version !== 'string'
      || !isModuleReference(item.identity, item.version) || names.has(item.name)) {
      throw new TypeError('[EndgeConfiguration] Invalid or duplicate Timeline preset reference')
    }
    names.add(item.name)
    return { name: item.name, identity: item.identity, version: item.version }
  })
}

function normalizeDefaultRenderers(input: unknown): EndgeConfiguration['defaultRenderers'] {
  if (input === undefined) {
    return undefined
  }
  if (!isRecord(input)) {
    throw new Error('[EndgeConfiguration] defaultRenderers must map SFC tags to renderer references')
  }
  const renderers: NonNullable<EndgeConfiguration['defaultRenderers']> = {}
  for (const [tag, entry] of Object.entries(input)) {
    if (isEndgeSFCRendererTag(tag) && isRecord(entry) && typeof entry.resource === 'string') {
      if (!parseModuleResourceReference(entry.resource)) {
        throw new Error(`[EndgeConfiguration] invalid shared renderer resource for "${tag}"`)
      }
      renderers[tag] = { resource: entry.resource }
      continue
    }
    if (!isEndgeSFCRendererTag(tag) || !isRecord(entry) || typeof entry.identity !== 'string' || typeof entry.version !== 'string'
      || !isModuleReference(entry.identity, entry.version) || !isModuleRendererId(entry.rendererId)) {
      throw new Error(`[EndgeConfiguration] invalid renderer reference for "${tag}"`)
    }
    const reference: ModuleRendererReference = { identity: entry.identity, version: entry.version, rendererId: entry.rendererId }
    renderers[tag] = reference
  }
  return Object.keys(renderers).length ? renderers : undefined
}

// Мигрирует сохранённые идентификаторы адаптеров, предоставляя только канонические runtime-id.
function normalizeSfcAdapterIds(input: unknown): string[] {
  return [...new Set(
    normalizeStringCollection(input, 'sfcAdapterIds').map(normalizeSfcAdapterId),
  )]
}

function normalizeSfcAdapterId(input: unknown): string {
  const id = String(input ?? '').trim()
  return LEGACY_SFC_ADAPTER_IDS[id] ?? id
}

// Нормализует contribution сущности; пустое значение означает чистое наследование.
export function normalizeEndgeConfigurationContribution(input: unknown): EndgeConfigurationContribution {
  if (!isRecord(input)) {
    return { mode: 'inherit', patch: {} }
  }

  if (input.mode === 'replace') {
    return {
      mode: 'replace',
      value: normalizeEndgeConfiguration(input.value),
    }
  }

  return {
    mode: 'inherit',
    patch: normalizePatch(input.patch),
  }
}

// Применяет один contribution Workspace или выбранного фасетного документа к upstream configuration.
export function applyEndgeConfigurationContribution(
  upstream: EndgeConfiguration,
  contribution: EndgeConfigurationContribution,
): EndgeConfiguration {
  if (contribution.mode === 'replace') {
    return cloneConfiguration(contribution.value)
  }

  const next = cloneConfiguration(upstream)
  const patch = contribution.patch

  if (patch.defaultRenderers) {
    const renderers = { ...next.defaultRenderers }
    for (const [tag, override] of Object.entries(patch.defaultRenderers)) {
      if (!isEndgeSFCRendererTag(tag) || (override?.op !== 'set' && override?.op !== 'remove')) {
        throw new Error('[EndgeConfiguration] Invalid renderer override')
      }
      if (override.op === 'remove') {
        delete renderers[tag]
      }
      else {
        renderers[tag] = override.value
      }
    }
    next.defaultRenderers = renderers
  }

  if (patch.vars) {
    next.vars = applyCollectionPatch(next.vars, patch.vars, item => item.name)
  }
  if (patch.locales) {
    next.locales = applyCollectionPatch(next.locales, patch.locales, item => item.code)
  }
  if (patch.themes) {
    next.themes = applyCollectionPatch(next.themes, patch.themes, item => item.identity)
  }
  if (patch.timezones) {
    next.timezones = applyCollectionPatch(next.timezones, patch.timezones, item => item.identity)
  }
  if (patch.sfcAdapterIds) {
    next.sfcAdapterIds = applyCollectionPatch(next.sfcAdapterIds, patch.sfcAdapterIds, item => item)
  }
  if (patch.diagnostics) {
    next.diagnostics = applyDiagnosticsPatch(next.diagnostics, patch.diagnostics)
  }
  if (patch.sfcEditing) {
    applySFCEditingPatch(next.sfcEditing, patch.sfcEditing)
  }
  if (patch.tooltips) {
    applyTooltipPatch(next.tooltips, patch.tooltips)
  }
  if (patch.values) {
    next.values = applyConfigurationValuePatch(next.values, patch.values)
  }

  if (patch.userStateDriver?.op === 'set') {
    next.userStateDriver = normalizeUserStateDriver(patch.userStateDriver.value)
  }

  applyRequiredValue(next, 'defaultLocale', patch.defaultLocale)
  applyRequiredValue(next, 'fallbackLocale', patch.fallbackLocale)
  applyRequiredValue(next, 'defaultTheme', patch.defaultTheme)
  applyRequiredValue(next, 'defaultTimezone', patch.defaultTimezone)
  applyNullableValue(next, 'defaultAuthProfileIdentity', patch.defaultAuthProfileIdentity)
  applyRequiredValue(next, 'defaultSfcAdapterId', patch.defaultSfcAdapterId)

  return normalizeEndgeConfiguration(next)
}

// Возвращает стабильный hash полного build context без platform crypto API.
export function createEndgeContextHash(input: unknown): string {
  const source = stableStringify(input)
  let hash = 0x811C9DC5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `ctx-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

// Строит стабильную публичную проекцию SFC без внутренних vars, diagnostics и namespace storage.
export function createEndgePublicConfigurationSnapshot(
  configuration: EndgeConfiguration,
): EndgePublicConfigurationSnapshot {
  const {
    vars: _vars,
    diagnostics: _diagnostics,
    values,
    ...publicSystemConfiguration
  } = cloneConfiguration(configuration)
  const result: Record<string, unknown> = { ...publicSystemConfiguration }
  for (const [identity, category] of Object.entries(values)) {
    result[identity] = structuredCloneSafe(category)
  }
  return deepFreeze(result) as EndgePublicConfigurationSnapshot
}

function normalizePatch(input: unknown): EndgeConfigurationPatch {
  if (!isRecord(input)) {
    return {}
  }

  return structuredCloneSafe(input) as EndgeConfigurationPatch
}

function normalizeConfigurationValues(input: unknown): EndgeConfigurationValues {
  if (!isRecord(input)) {
    return {}
  }
  const result: EndgeConfigurationValues = {}
  for (const [configurationIdentity, rawValues] of Object.entries(input)) {
    if (!isSafeConfigurationKey(configurationIdentity) || !isRecord(rawValues)) {
      continue
    }
    const values: Record<string, EndgeJSONValue> = {}
    for (const [field, value] of Object.entries(rawValues)) {
      if (isSafeConfigurationKey(field) && isEndgeJSONValue(value)) {
        values[field] = structuredCloneSafe(value)
      }
    }
    result[configurationIdentity] = values
  }
  return result
}

function applyConfigurationValuePatch(
  upstream: EndgeConfigurationValues,
  patch: NonNullable<EndgeConfigurationPatch['values']>,
): EndgeConfigurationValues {
  const result = structuredCloneSafe(upstream)
  for (const [configurationIdentity, fields] of Object.entries(patch)) {
    if (!isSafeConfigurationKey(configurationIdentity) || !isRecord(fields)) {
      continue
    }
    const category = result[configurationIdentity] ?? {}
    for (const [field, operation] of Object.entries(fields)) {
      if (!isSafeConfigurationKey(field) || !isRecord(operation)) {
        continue
      }
      if (operation.op === 'remove') {
        // Операция remove удаляет переопределение этого слоя и сохраняет upstream-значение.
        continue
      }
      if (operation.op === 'set' && isEndgeJSONValue(operation.value)) {
        category[field] = structuredCloneSafe(operation.value)
      }
    }
    result[configurationIdentity] = category
  }
  return result
}

function isSafeConfigurationKey(value: string): boolean {
  return value.length > 0 && value !== '__proto__' && value !== 'prototype' && value !== 'constructor'
}

// Нормализует persisted literal triggers и поддерживает документы до появления sfcEditing.
function normalizeSFCEditingConfiguration(input: unknown): EndgeSFCEditingConfiguration {
  const source = isRecord(input) ? input : {}
  return {
    cancelOn: normalizeTriggerSetConfiguration(
      source.cancelOn,
      DEFAULT_ENDGE_SFC_EDITING_CONFIGURATION.cancelOn,
      'sfcEditing.cancelOn',
    ),
    commitOn: normalizeTriggerSetConfiguration(
      source.commitOn,
      DEFAULT_ENDGE_SFC_EDITING_CONFIGURATION.commitOn,
      'sfcEditing.commitOn',
    ),
  }
}

// Нормализует persisted TriggerSet и проверяет общие несовместимые flags.
function normalizeTriggerSetConfiguration(
  input: unknown,
  fallback: readonly EndgeSFCEditingConfiguration['cancelOn'][number][],
  path: string,
): EndgeSFCEditingConfiguration['cancelOn'] {
  if (input == null) {
    return structuredCloneSafe(fallback) as EndgeSFCEditingConfiguration['cancelOn']
  }

  const normalized = normalizeComponentSFCInteractionTriggers(input)
  if ((Array.isArray(input) ? input.length > 0 : true) && normalized.length === 0) {
    throw new Error(`[EndgeConfiguration] ${path} contains no valid triggers`)
  }
  if (normalized.some(trigger => trigger.passive && trigger.prevent)) {
    throw new Error(`[EndgeConfiguration] ${path} cannot combine passive and prevent`)
  }

  return normalized.map(trigger => ({
    event: trigger.event,
    ...(trigger.key?.length ? { key: [...trigger.key] } : {}),
    ...(trigger.code?.length ? { code: [...trigger.code] } : {}),
    ...(trigger.held
      ? {
          held: {
            ...(trigger.held.key?.length ? { key: [...trigger.held.key] } : {}),
            ...(trigger.held.code?.length ? { code: [...trigger.held.code] } : {}),
            ...(trigger.held.match ? { match: trigger.held.match } : {}),
            ...(trigger.held.exact != null ? { exact: trigger.held.exact } : {}),
          },
        }
      : {}),
    ...(trigger.modifiers ? { modifiers: { ...trigger.modifiers } } : {}),
    ...(trigger.repeat != null ? { repeat: trigger.repeat } : {}),
    ...(trigger.composing != null ? { composing: trigger.composing } : {}),
    ...(trigger.button != null ? { button: trigger.button } : {}),
    ...(trigger.stop ? { stop: true } : {}),
    ...(trigger.prevent ? { prevent: true } : {}),
    ...(trigger.self ? { self: true } : {}),
    ...(trigger.once ? { once: true } : {}),
    ...(trigger.capture ? { capture: true } : {}),
    ...(trigger.passive ? { passive: true } : {}),
  }))
}

// Нормализует универсальную активацию, принимая legacy TriggerSet без mode и migration.
function normalizeTriggerActivationConfiguration(
  input: unknown,
  fallback: ComponentSFCInteractionTriggerActivation,
  path: string,
): ComponentSFCInteractionTriggerActivation {
  if (input == null) {
    return structuredCloneSafe(fallback) as ComponentSFCInteractionTriggerActivation
  }

  const normalized = normalizeComponentSFCInteractionTriggerActivation(input)
  if (Array.isArray(normalized)) {
    return normalizeTriggerSetConfiguration(input, [], path)
  }
  if (!isRecord(input) || input.mode !== 'sequence' || !Array.isArray(input.steps)) {
    throw new Error(`[EndgeConfiguration] ${path} must be a TriggerSet or sequence`)
  }
  const rawSteps = input.steps
  if (rawSteps.length < 2 || normalized.steps.length !== rawSteps.length) {
    throw new Error(`[EndgeConfiguration] ${path}.steps must contain at least two valid steps`)
  }

  return {
    mode: 'sequence',
    steps: normalized.steps.map((step, index) => {
      const source = rawSteps[index]
      if (!isRecord(source)) {
        throw new Error(`[EndgeConfiguration] ${path}.steps.${index} must be an object`)
      }
      const triggerSet = normalizeTriggerSetConfiguration(
        source.triggerSet,
        [],
        `${path}.steps.${index}.triggerSet`,
      )
      if (triggerSet.length === 0) {
        throw new Error(`[EndgeConfiguration] ${path}.steps.${index}.triggerSet cannot be empty`)
      }
      if (index > 0 && source.maxIntervalMs != null) {
        const interval = Number(source.maxIntervalMs)
        if (!Number.isFinite(interval) || interval <= 0 || interval > 60_000) {
          throw new Error(`[EndgeConfiguration] ${path}.steps.${index}.maxIntervalMs must be between 1 and 60000`)
        }
      }
      return {
        triggerSet,
        ...(index > 0 ? { maxIntervalMs: step.maxIntervalMs } : {}),
      }
    }),
  }
}

function applySFCEditingPatch(
  target: EndgeSFCEditingConfiguration,
  patch: NonNullable<EndgeConfigurationPatch['sfcEditing']>,
): void {
  for (const key of ['cancelOn', 'commitOn'] as const) {
    const override = patch[key]
    if (!override) {
      continue
    }
    if (override.op === 'remove') {
      throw new Error(`[EndgeConfiguration] Required field "sfcEditing.${key}" cannot be removed`)
    }
    target[key] = structuredCloneSafe(override.value)
  }
}

function normalizeTooltipConfiguration(input: unknown): EndgeTooltipConfiguration {
  const source = isRecord(input) ? input : {}
  const side = source.side ?? DEFAULT_ENDGE_TOOLTIP_CONFIGURATION.side
  const align = source.align ?? DEFAULT_ENDGE_TOOLTIP_CONFIGURATION.align
  if (!['top', 'right', 'bottom', 'left'].includes(String(side))) {
    throw new Error('[EndgeConfiguration] tooltips.side must be top, right, bottom or left')
  }
  if (!['start', 'center', 'end'].includes(String(align))) {
    throw new Error('[EndgeConfiguration] tooltips.align must be start, center or end')
  }
  const keyboard = normalizeComponentSFCInteractionKeyboardCondition(source.keyboard)
  return {
    side: side as EndgeTooltipConfiguration['side'],
    align: align as EndgeTooltipConfiguration['align'],
    openDelay: normalizeTooltipDelay(source.openDelay, DEFAULT_ENDGE_TOOLTIP_CONFIGURATION.openDelay, 'openDelay'),
    closeDelay: normalizeTooltipDelay(source.closeDelay, DEFAULT_ENDGE_TOOLTIP_CONFIGURATION.closeDelay, 'closeDelay'),
    ...(keyboard ? { keyboard } : {}),
  }
}

function normalizeTooltipDelay(input: unknown, fallback: number, name: string): number {
  const value = input == null ? fallback : Number(input)
  if (!Number.isFinite(value) || value < 0 || value > 60_000) {
    throw new Error(`[EndgeConfiguration] tooltips.${name} must be between 0 and 60000 ms`)
  }
  return Math.round(value)
}

function applyTooltipPatch(
  target: EndgeTooltipConfiguration,
  patch: NonNullable<EndgeConfigurationPatch['tooltips']>,
): void {
  for (const key of ['side', 'align', 'openDelay', 'closeDelay', 'keyboard'] as const) {
    const override = patch[key]
    if (!override) {
      continue
    }
    if (override.op === 'remove' && key === 'keyboard') {
      delete target.keyboard
      continue
    }
    if (override.op === 'remove') {
      throw new Error(`[EndgeConfiguration] Required field "tooltips.${key}" cannot be removed`)
    }
    (target as unknown as Record<string, unknown>)[key] = override.value
  }
}

// Применяет diagnostics patch без замены остальных configuration fields.
function applyDiagnosticsPatch(
  upstream: EndgeDiagnosticsConfiguration,
  patch: NonNullable<EndgeConfigurationPatch['diagnostics']>,
): EndgeDiagnosticsConfiguration {
  const next = structuredCloneSafe(upstream)
  const legacyPatch = patch as typeof patch & {
    collection?: NonNullable<typeof patch.telemetry>['collection']
    routes?: NonNullable<typeof patch.telemetry>['routes']
  }
  const telemetry = patch.telemetry ?? {
    collection: legacyPatch.collection,
    routes: legacyPatch.routes,
  }
  const collection = telemetry.collection

  if (collection?.enabled?.op === 'set') {
    next.telemetry.collection.enabled = collection.enabled.value
  }
  if (collection?.enabled?.op === 'remove') {
    throw new Error('[EndgeConfiguration] Required field "diagnostics.telemetry.collection.enabled" cannot be removed')
  }

  if (collection?.signals) {
    next.telemetry.collection.signals = applyCollectionPatch(next.telemetry.collection.signals, collection.signals, item => item)
  }

  if (collection?.minSeverity?.op === 'set') {
    next.telemetry.collection.minSeverity = collection.minSeverity.value
  }
  if (collection?.minSeverity?.op === 'remove') {
    throw new Error('[EndgeConfiguration] Required field "diagnostics.telemetry.collection.minSeverity" cannot be removed')
  }

  if (collection?.maxRecords?.op === 'set') {
    next.telemetry.collection.maxRecords = collection.maxRecords.value
  }
  if (collection?.maxRecords?.op === 'remove') {
    throw new Error('[EndgeConfiguration] Required field "diagnostics.telemetry.collection.maxRecords" cannot be removed')
  }

  if (telemetry.outputs) {
    next.telemetry.outputs = applyCollectionPatch(next.telemetry.outputs, telemetry.outputs, item => item.id)
  }
  if (telemetry.routes) {
    next.telemetry.routes = applyCollectionPatch(next.telemetry.routes, telemetry.routes, item => item.id)
  }

  const snapshots = patch.snapshots
  applyDiagnosticsContentPatch(next.snapshots.content, snapshots?.content)
  applyDiagnosticsRequiredValue(next.snapshots.shortcut, 'triggerSet', snapshots?.shortcut?.triggerSet)
  const actionPatch = snapshots?.shortcut?.action
  if (actionPatch?.op === 'set') {
    next.snapshots.shortcut.action = actionPatch.value
  }
  else if (actionPatch?.op === 'remove') {
    delete next.snapshots.shortcut.action
  }
  if (snapshots?.shortcut?.bindings) {
    const bindings = next.snapshots.shortcut.bindings ??= {}
    for (const operation of DIAGNOSTICS_SHORTCUT_OPERATIONS) {
      const override = snapshots.shortcut.bindings[operation]
      if (override?.op === 'set') {
        bindings[operation] = override.value
      }
      else if (override?.op === 'remove') {
        delete bindings[operation]
      }
    }
  }
  applyDiagnosticsContentPatch(next.snapshots.shortcut.content, snapshots?.shortcut?.content)
  if (patch.recording) {
    next.recording ??= { enabled: false, content: { ...DEFAULT_ENDGE_DIAGNOSTICS_RECORDING_CONTENT } }
    applyDiagnosticsRequiredValue(next.recording, 'enabled', patch.recording.enabled)
    applyDiagnosticsContentPatch(next.recording.content, patch.recording.content)
  }
  applyDiagnosticsRequiredValue(next.snapshots.automatic, 'enabled', snapshots?.automatic?.enabled)
  applyDiagnosticsRequiredValue(next.snapshots.automatic, 'errorCount', snapshots?.automatic?.errorCount)
  applyDiagnosticsRequiredValue(next.snapshots.automatic, 'windowSeconds', snapshots?.automatic?.windowSeconds)
  applyDiagnosticsRequiredValue(next.snapshots.automatic, 'cooldownSeconds', snapshots?.automatic?.cooldownSeconds)
  if (snapshots?.automatic?.outputIds) {
    next.snapshots.automatic.outputIds = applyCollectionPatch(
      next.snapshots.automatic.outputIds,
      snapshots.automatic.outputIds,
      item => item,
    )
  }

  return normalizeDiagnosticsConfiguration(next)
}

function applyDiagnosticsContentPatch(
  target: EndgeDiagnosticsSnapshotContentConfiguration,
  patch?: EndgeDiagnosticsSnapshotContentPatch,
): void {
  for (const key of Object.keys(DEFAULT_ENDGE_DIAGNOSTICS_RECORDING_CONTENT) as (keyof EndgeDiagnosticsSnapshotContentConfiguration)[]) {
    applyDiagnosticsRequiredValue(target, key, patch?.[key])
  }
}

// Применяет required diagnostics override и запрещает remove для scalar policy.
function applyDiagnosticsRequiredValue<TTarget extends object, TKey extends keyof TTarget>(
  target: TTarget,
  key: TKey,
  override: { op: 'set', value: TTarget[TKey] } | { op: 'remove' } | undefined,
): void {
  if (!override) {
    return
  }
  if (override.op === 'remove') {
    throw new Error(`[EndgeConfiguration] Required field "diagnostics.${String(key)}" cannot be removed`)
  }
  target[key] = override.value
}

function applyCollectionPatch<T>(
  upstream: T[],
  patch: EndgeCollectionPatch<T>,
  getKey: (item: T) => string,
): T[] {
  const result = new Map(upstream.map(item => [getKey(item), structuredCloneSafe(item)]))
  for (const entry of patch.entries ?? []) {
    const key = String(entry.key ?? '').trim()
    if (!key) {
      continue
    }
    if (entry.op === 'remove') {
      result.delete(key)
    }
    else if (entry.op === 'upsert') {
      result.set(key, structuredCloneSafe(entry.value))
    }
  }
  return [...result.values()]
}

function applyRequiredValue<K extends 'defaultLocale' | 'fallbackLocale' | 'defaultTheme' | 'defaultTimezone' | 'defaultSfcAdapterId'>(
  target: EndgeConfiguration,
  key: K,
  override: EndgeConfigurationPatch[K],
): void {
  if (!override) {
    return
  }
  if (override.op === 'remove') {
    throw new Error(`[EndgeConfiguration] Required field "${key}" cannot be removed`)
  }
  target[key] = override.value
}

function applyNullableValue<K extends 'defaultAuthProfileIdentity'>(
  target: EndgeConfiguration,
  key: K,
  override: EndgeConfigurationPatch[K],
): void {
  if (!override) {
    return
  }
  target[key] = override.op === 'remove' ? null : override.value
}

function cloneConfiguration(input: Readonly<EndgeConfiguration>): EndgeConfiguration {
  return structuredCloneSafe(input) as EndgeConfiguration
}

function normalizeVars(input: unknown): EndgeVariableDefinition[] {
  const result: EndgeVariableDefinition[] = []
  const used = new Set<string>()
  for (const raw of Array.isArray(input) ? input : []) {
    if (!isRecord(raw)) {
      continue
    }
    const name = normalizeText(raw.name)
    if (!name || used.has(name)) {
      continue
    }
    used.add(name)
    result.push({ name, defaultValue: String(raw.defaultValue ?? '') })
  }
  return result
}

function normalizeLocales(input: unknown): EndgeLocaleDefinition[] {
  const result: EndgeLocaleDefinition[] = []
  const used = new Set<string>()
  for (const raw of Array.isArray(input) ? input : []) {
    if (!isRecord(raw)) {
      continue
    }
    const code = normalizeText(raw.code ?? raw.identity)
    if (!code || used.has(code)) {
      continue
    }
    used.add(code)
    result.push({
      code,
      displayName: normalizeText(raw.displayName) || code,
      shortLabel: normalizeText(raw.shortLabel) || code.toUpperCase(),
      direction: raw.direction === 'rtl' ? 'rtl' : 'ltr',
    })
  }
  if (!result.length) {
    throw new Error('[EndgeConfiguration] locales must contain at least one locale')
  }
  return result
}

function normalizeThemes(input: unknown): EndgeThemeDefinition[] {
  const result: EndgeThemeDefinition[] = []
  const used = new Set<string>()
  for (const raw of Array.isArray(input) ? input : []) {
    if (!isRecord(raw)) {
      continue
    }
    const identity = normalizeText(raw.identity)
    if (!identity || used.has(identity)) {
      continue
    }
    used.add(identity)
    result.push({ identity, displayName: normalizeText(raw.displayName) || identity })
  }
  if (!result.length) {
    throw new Error('[EndgeConfiguration] themes must contain at least one theme')
  }
  return result
}

function normalizeTimezones(input: unknown): EndgeTimezoneDefinition[] {
  const source = Array.isArray(input)
    ? input
    : DEFAULT_CONFIGURATION_VALUE.timezones
  const result: EndgeTimezoneDefinition[] = []
  const used = new Set<string>()
  for (const raw of source) {
    if (!isRecord(raw)) {
      continue
    }
    const identity = normalizeText(raw.identity)
    if (!identity || used.has(identity) || !isValidTimezone(identity)) {
      continue
    }
    used.add(identity)
    result.push({ identity, displayName: normalizeText(raw.displayName) || identity })
  }
  if (!result.length) {
    throw new Error('[EndgeConfiguration] timezones must contain at least one valid timezone')
  }
  return result
}

export function isValidTimezone(identity: string): boolean {
  if (identity === 'local') {
    return true
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: identity }).format()
    return true
  }
  catch {
    return false
  }
}

function normalizeStringCollection(input: unknown, field: string): string[] {
  const result = [...new Set((Array.isArray(input) ? input : []).map(normalizeText).filter(Boolean))]
  if (!result.length) {
    throw new Error(`[EndgeConfiguration] ${field} must contain at least one item`)
  }
  return result
}

// Нормализует полную diagnostics configuration и добавляет системные defaults.
function normalizeDiagnosticsConfiguration(input: unknown): EndgeDiagnosticsConfiguration {
  const defaults = structuredCloneSafe(DEFAULT_ENDGE_DIAGNOSTICS_CONFIGURATION)
  if (!isRecord(input)) {
    return defaults
  }

  const rawTelemetry = isRecord(input.telemetry) ? input.telemetry : input
  const rawCollection = isRecord(rawTelemetry.collection) ? rawTelemetry.collection : {}
  const signals = normalizeDiagnosticsSignals(rawCollection.signals)
  const minSeverity = normalizeDiagnosticsSeverity(rawCollection.minSeverity, defaults.telemetry.collection.minSeverity)
  const maxRecords = normalizePositiveInteger(rawCollection.maxRecords, defaults.telemetry.collection.maxRecords)
  const rawSnapshots = isRecord(input.snapshots) ? input.snapshots : {}
  const rawContent = isRecord(rawSnapshots.content) ? rawSnapshots.content : {}
  const rawShortcut = isRecord(rawSnapshots.shortcut) ? rawSnapshots.shortcut : {}
  const rawShortcutBindings = isRecord(rawShortcut.bindings) ? rawShortcut.bindings : {}
  const bindings: NonNullable<EndgeDiagnosticsConfiguration['snapshots']['shortcut']['bindings']> = {}
  for (const operation of DIAGNOSTICS_SHORTCUT_OPERATIONS) {
    if (rawShortcutBindings[operation] !== undefined) {
      bindings[operation] = normalizeTriggerActivationConfiguration(
        rawShortcutBindings[operation],
        [],
        `diagnostics.snapshots.shortcut.bindings.${operation}`,
      )
    }
  }
  const rawShortcutContent = isRecord(rawShortcut.content) ? rawShortcut.content : {}
  const rawAutomatic = isRecord(rawSnapshots.automatic) ? rawSnapshots.automatic : {}
  const rawRecording = isRecord(input.recording) ? input.recording : {}
  const rawRecordingContent = isRecord(rawRecording.content) ? rawRecording.content : {}
  const shortcutAction = rawShortcut.action
  let action: EndgeDiagnosticsConfiguration['snapshots']['shortcut']['action']
  if (shortcutAction !== undefined) {
    if (!isRecord(shortcutAction) || typeof shortcutAction.identity !== 'string' || !shortcutAction.identity.trim()
      || (shortcutAction.input !== undefined && !isEndgeJSONValue(shortcutAction.input))) {
      throw new Error('[EndgeConfiguration] Invalid diagnostics shortcut action binding')
    }
    action = {
      identity: shortcutAction.identity.trim(),
      ...(shortcutAction.input !== undefined ? { input: structuredCloneSafe(shortcutAction.input) } : {}),
    }
  }

  return {
    telemetry: {
      collection: {
        enabled: typeof rawCollection.enabled === 'boolean' ? rawCollection.enabled : defaults.telemetry.collection.enabled,
        signals,
        minSeverity,
        maxRecords,
      },
      outputs: Array.isArray(rawTelemetry.outputs)
        ? normalizeDiagnosticsOutputs(rawTelemetry.outputs)
        : defaults.telemetry.outputs,
      routes: Array.isArray(rawTelemetry.routes)
        ? normalizeDiagnosticsRoutes(rawTelemetry.routes)
        : defaults.telemetry.routes,
    },
    recording: {
      enabled: rawRecording.enabled === true,
      content: {
        ...DEFAULT_ENDGE_DIAGNOSTICS_RECORDING_CONTENT,
        ...Object.fromEntries(Object.entries(rawRecordingContent).filter(
          ([key, value]) => Object.hasOwn(DEFAULT_ENDGE_DIAGNOSTICS_RECORDING_CONTENT, key) && typeof value === 'boolean',
        )),
      },
    },
    snapshots: {
      content: {
        telemetry: normalizeBoolean(rawContent.telemetry, defaults.snapshots.content.telemetry),
        problems: normalizeBoolean(rawContent.problems, defaults.snapshots.content.problems),
        configuration: normalizeBoolean(rawContent.configuration, defaults.snapshots.content.configuration),
        effectiveConfiguration: normalizeBoolean(
          rawContent.effectiveConfiguration,
          defaults.snapshots.content.effectiveConfiguration ?? true,
        ),
        domain: normalizeBoolean(rawContent.domain, defaults.snapshots.content.domain ?? true),
        program: normalizeBoolean(rawContent.program, defaults.snapshots.content.program ?? true),
        runtime: normalizeBoolean(rawContent.runtime, defaults.snapshots.content.runtime ?? true),
        raphData: normalizeBoolean(rawContent.raphData, defaults.snapshots.content.raphData ?? true),
        raphGraph: normalizeBoolean(rawContent.raphGraph, defaults.snapshots.content.raphGraph ?? true),
      },
      shortcut: {
        ...(action ? { action } : {}),
        ...(Object.keys(bindings).length ? { bindings } : {}),
        triggerSet: normalizeTriggerActivationConfiguration(
          rawShortcut.triggerSet,
          defaults.snapshots.shortcut.triggerSet,
          'diagnostics.snapshots.shortcut.triggerSet',
        ),
        content: {
          telemetry: normalizeBoolean(rawShortcutContent.telemetry, defaults.snapshots.shortcut.content.telemetry),
          problems: normalizeBoolean(rawShortcutContent.problems, defaults.snapshots.shortcut.content.problems),
          configuration: normalizeBoolean(rawShortcutContent.configuration, defaults.snapshots.shortcut.content.configuration),
          effectiveConfiguration: normalizeBoolean(
            rawShortcutContent.effectiveConfiguration,
            defaults.snapshots.shortcut.content.effectiveConfiguration ?? true,
          ),
          domain: normalizeBoolean(rawShortcutContent.domain, defaults.snapshots.shortcut.content.domain ?? true),
          program: normalizeBoolean(rawShortcutContent.program, defaults.snapshots.shortcut.content.program ?? true),
          runtime: normalizeBoolean(rawShortcutContent.runtime, defaults.snapshots.shortcut.content.runtime ?? true),
          raphData: normalizeBoolean(rawShortcutContent.raphData, defaults.snapshots.shortcut.content.raphData ?? true),
          raphGraph: normalizeBoolean(rawShortcutContent.raphGraph, defaults.snapshots.shortcut.content.raphGraph ?? true),
        },
      },
      automatic: {
        enabled: normalizeBoolean(rawAutomatic.enabled, defaults.snapshots.automatic.enabled),
        errorCount: normalizePositiveInteger(rawAutomatic.errorCount, defaults.snapshots.automatic.errorCount),
        windowSeconds: normalizePositiveInteger(rawAutomatic.windowSeconds, defaults.snapshots.automatic.windowSeconds),
        cooldownSeconds: normalizeNonNegativeInteger(rawAutomatic.cooldownSeconds, defaults.snapshots.automatic.cooldownSeconds),
        outputIds: Array.isArray(rawAutomatic.outputIds)
          ? [...new Set(rawAutomatic.outputIds.map(normalizeText).filter(Boolean))]
          : defaults.snapshots.automatic.outputIds,
      },
    },
  }
}

// Нормализует уникальный список поддерживаемых diagnostics signals.
function normalizeDiagnosticsSignals(input: unknown): DiagnosticsSignal[] {
  const source = Array.isArray(input) ? input : DEFAULT_ENDGE_DIAGNOSTICS_CONFIGURATION.telemetry.collection.signals
  return [...new Set(source.filter((item): item is DiagnosticsSignal => item === 'log' || item === 'span'))]
}

// Нормализует базовый OpenTelemetry severity number.
function normalizeDiagnosticsSeverity(input: unknown, fallback: DiagnosticsSeverityNumber): DiagnosticsSeverityNumber {
  const value = Number(input)
  return value === 1 || value === 5 || value === 9 || value === 13 || value === 17 || value === 21
    ? value
    : fallback
}

// Нормализует outputs и сохраняет только JSON-safe adapter options.
function normalizeDiagnosticsOutputs(input: unknown): EndgeDiagnosticsOutputConfiguration[] {
  const outputs: EndgeDiagnosticsOutputConfiguration[] = []
  const used = new Set<string>()

  for (const raw of Array.isArray(input) ? input : []) {
    if (!isRecord(raw)) {
      continue
    }
    const id = normalizeText(raw.id)
    const adapterType = normalizeText(raw.adapterType)
    if (!id || !adapterType || used.has(id)) {
      continue
    }

    used.add(id)
    outputs.push({
      id,
      name: normalizeText(raw.name) || id,
      enabled: raw.enabled !== false,
      adapterType,
      options: normalizeDiagnosticsAdapterOptions(raw.options),
    })
  }

  return outputs
}

// Нормализует routes и поддерживает legacy target.adapterId при чтении.
function normalizeDiagnosticsRoutes(input: unknown): EndgeDiagnosticsRoute[] {
  const routes: EndgeDiagnosticsRoute[] = []
  const used = new Set<string>()

  for (const raw of Array.isArray(input) ? input : []) {
    if (!isRecord(raw)) {
      continue
    }

    const id = normalizeText(raw.id)
    const legacyTarget = isRecord(raw.target) ? raw.target : {}
    const outputId = normalizeText(raw.outputId ?? legacyTarget.adapterId)
    if (!id || !outputId || used.has(id)) {
      continue
    }

    used.add(id)
    routes.push({
      id,
      name: normalizeText(raw.name) || id,
      enabled: raw.enabled !== false,
      match: normalizeDiagnosticsFilter(raw.match),
      outputId,
    })
  }

  return routes
}

// Нормализует persisted route filter до поддерживаемого подмножества.
function normalizeDiagnosticsFilter(input: unknown): DiagnosticsFilter {
  if (!isRecord(input)) {
    return {}
  }

  const signals = Array.isArray(input.signals) ? normalizeDiagnosticsSignals(input.signals) : undefined
  const phases = normalizeDiagnosticsPhases(input.phases)
  const spanStatuses = normalizeDiagnosticsSpanStatuses(input.spanStatuses)
  const scopes = normalizeOptionalStringArray(input.scopes)
  const eventNames = normalizeOptionalStringArray(input.eventNames)
  const attributes = normalizeDiagnosticsAttributes(input.attributes)
  const minSeverity = input.minSeverity == null ? undefined : normalizeDiagnosticsSeverity(input.minSeverity, 1)

  return {
    ...(signals ? { signals } : {}),
    ...(phases ? { phases } : {}),
    ...(minSeverity ? { minSeverity } : {}),
    ...(spanStatuses ? { spanStatuses } : {}),
    ...(input.minDurationMs != null ? { minDurationMs: normalizeNonNegativeInteger(input.minDurationMs, 0) } : {}),
    ...(scopes ? { scopes } : {}),
    ...(eventNames ? { eventNames } : {}),
    ...(normalizeText(input.traceId) ? { traceId: normalizeText(input.traceId) } : {}),
    ...(normalizeText(input.spanId) ? { spanId: normalizeText(input.spanId) } : {}),
    ...(attributes ? { attributes } : {}),
  }
}

// Нормализует optional список diagnostics phases.
function normalizeDiagnosticsPhases(input: unknown): DiagnosticsPhase[] | undefined {
  if (!Array.isArray(input)) {
    return undefined
  }
  const values = [...new Set(input.filter((item): item is DiagnosticsPhase => item === 'authoring' || item === 'build' || item === 'runtime'))]
  return values.length ? values : undefined
}

// Нормализует optional список статусов завершённых spans.
function normalizeDiagnosticsSpanStatuses(input: unknown): Array<'unset' | 'ok' | 'error'> | undefined {
  if (!Array.isArray(input)) {
    return undefined
  }
  const values = [...new Set(input.filter((item): item is 'unset' | 'ok' | 'error' => item === 'unset' || item === 'ok' || item === 'error'))]
  return values.length ? values : undefined
}

// Нормализует JSON-safe options без функций и undefined.
function normalizeDiagnosticsAdapterOptions(input: unknown): Record<string, DiagnosticsAdapterOptionValue> {
  if (!isRecord(input)) {
    return {}
  }
  const result: Record<string, DiagnosticsAdapterOptionValue> = {}
  for (const [key, value] of Object.entries(input)) {
    const normalized = normalizeDiagnosticsAdapterOptionValue(value)
    if (normalized !== undefined) {
      result[key] = normalized
    }
  }
  return result
}

// Рекурсивно оставляет только JSON-safe adapter option value.
function normalizeDiagnosticsAdapterOptionValue(input: unknown): DiagnosticsAdapterOptionValue | undefined {
  if (input === null || typeof input === 'string' || typeof input === 'boolean') {
    return input
  }
  if (typeof input === 'number') {
    return Number.isFinite(input) ? input : undefined
  }
  if (Array.isArray(input)) {
    const values = input.map(normalizeDiagnosticsAdapterOptionValue).filter((value): value is DiagnosticsAdapterOptionValue => value !== undefined)
    return values
  }
  if (isRecord(input)) {
    return normalizeDiagnosticsAdapterOptions(input)
  }
  return undefined
}

// Возвращает boolean или заданное default value.
function normalizeBoolean(input: unknown, fallback: boolean): boolean {
  return typeof input === 'boolean' ? input : fallback
}

// Нормализует обязательное положительное целое число.
function normalizePositiveInteger(input: unknown, fallback: number): number {
  const value = Number(input)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

// Нормализует целое число, допускающее нулевое значение.
function normalizeNonNegativeInteger(input: unknown, fallback: number): number {
  const value = Number(input)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

// Нормализует непустой список строк или возвращает undefined.
function normalizeOptionalStringArray(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) {
    return undefined
  }
  const values = [...new Set(input.map(normalizeText).filter(Boolean))]
  return values.length > 0 ? values : undefined
}

// Нормализует безопасные scalar/array attributes route.
function normalizeDiagnosticsAttributes(input: unknown): DiagnosticsAttributes | undefined {
  if (!isRecord(input)) {
    return undefined
  }

  const attributes: DiagnosticsAttributes = {}
  for (const [key, value] of Object.entries(input)) {
    const normalizedKey = normalizeText(key)
    if (!normalizedKey) {
      continue
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      attributes[normalizedKey] = value
    }
    else if (Array.isArray(value) && value.every(item => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) {
      attributes[normalizedKey] = value as Array<string | number | boolean>
    }
  }

  return Object.keys(attributes).length > 0 ? attributes : undefined
}

function requireMember(input: unknown, values: string[], field: string): string {
  const value = normalizeText(input)
  if (!value || !values.includes(value)) {
    throw new Error(`[EndgeConfiguration] ${field} must reference an available item`)
  }
  return value
}

function normalizeNullableText(input: unknown): string | null {
  return normalizeText(input) || null
}

function normalizeText(input: unknown): string {
  return String(input ?? '').trim()
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return input != null && typeof input === 'object' && !Array.isArray(input)
}

function structuredCloneSafe<T>(input: T): T {
  return JSON.parse(JSON.stringify(input)) as T
}

function deepFreeze<T>(value: T): T {
  if (value != null && typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested)
    }
    Object.freeze(value)
  }
  return value
}

function stableStringify(input: unknown): string {
  if (Array.isArray(input)) {
    return `[${input.map(stableStringify).join(',')}]`
  }
  if (isRecord(input)) {
    return `{${Object.keys(input).sort().map(key => `${JSON.stringify(key)}:${stableStringify(input[key])}`).join(',')}}`
  }
  return JSON.stringify(input)
}
