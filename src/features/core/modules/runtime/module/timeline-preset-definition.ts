import type { ModuleManifest } from './module-artifact'
import type { TimelineMarkerSettings } from './timeline-marker-settings'
import type { TimelineSortSettings } from './timeline-sort-settings'
import type { TimelineAppearanceSelection, TimelineGroupAppearance, TimelineInteractionAppearance } from '@/features/core/modules/domain/component/timeline-appearance'
import type { TimelineGroupingSettings } from '@/features/core/modules/domain/component/timeline-grouping'
import type { TimelineRecipeLayout, TimelineRecipeTarget } from '@/features/core/modules/domain/component/timeline-task-recipe'
import type { TimelineTooltipSettings } from '@/features/core/modules/domain/component/timeline-tooltips'
import { readTimelineAppearanceSelection, readTimelineGroupAppearance, readTimelineInteractionAppearance } from '@/features/core/modules/domain/component/timeline-appearance'
import { readTimelineGroupingSettings } from '@/features/core/modules/domain/component/timeline-grouping'
import { isTimelineRecipeTarget, validateTimelineRecipeLayout } from '@/features/core/modules/domain/component/timeline-task-recipe'
import { readTimelineTooltipSettings, validateTimelineRecipeTooltips } from '@/features/core/modules/domain/component/timeline-tooltips'
import { isTimelinePresetName } from './module-reference'
import { readTimelineMarkerSettings } from './timeline-marker-settings'
import { readTimelineSortSettings } from './timeline-sort-settings'

export interface TimelinePresetRecipe {
  id: string
  name?: string
  kind?: string
  target?: TimelineRecipeTarget
  when?: string
  paused?: boolean
  selectionHighlight?: false | TimelineAppearanceSelection
  recipe: TimelineRecipeLayout
}

export interface TimelinePresetDefinition {
  name: string
  attributes?: Partial<Record<'title' | 'height' | 'min-height' | 'max-height' | 'hidden' | 'collapsed' | 'timezone', string | number | boolean>>
  options?: Record<string, unknown>
  columns?: Record<string, unknown>[]
  columnPresentation?: Record<string, unknown>
  groupAppearance?: TimelineGroupAppearance
  grouping?: TimelineGroupingSettings
  interactionAppearance?: TimelineInteractionAppearance
  markers?: TimelineMarkerSettings
  sorting?: TimelineSortSettings
  recipes?: TimelinePresetRecipe[]
  tooltips?: TimelineTooltipSettings
  profiles?: Record<string, Omit<TimelinePresetRecipe, 'id'>>
}

export interface TimelinePresetLocalState {
  settings?: Record<string, unknown>
  pausedRecipes?: string[]
  pausedTooltips?: string[]
}

export const timelinePresetAttributes = ['title', 'height', 'min-height', 'max-height', 'hidden', 'collapsed', 'timezone'] as const

export function timelinePresetStateKey(name: unknown, identity?: string): string {
  return typeof name === 'string' && name ? JSON.stringify([identity ?? '', name]) : ''
}

export function timelinePresetLocalState(input: unknown, key: string): TimelinePresetLocalState | undefined {
  if (!key || !isRecord(input) || !Object.hasOwn(input, key)) {
    return undefined
  }
  const value = input[key]
  if (!isRecord(value)) {
    return undefined
  }
  const ids = (list: unknown) => Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : undefined
  return {
    settings: isRecord(value.settings) ? value.settings : undefined,
    pausedRecipes: ids(value.pausedRecipes),
    pausedTooltips: ids(value.pausedTooltips),
  }
}

export function timelinePresetManagedPaths(definition?: TimelinePresetDefinition, declared: readonly string[] = []): string[] {
  const paths = new Set(declared)
  const add = (value: unknown, path: string): void => {
    if (value === undefined) {
      return
    }
    const atomic = /^(?:options\.snap|sorting\.(?:groupFilter|taskFilter|columns\.[^.]+)|groupAppearance\.[^.]+\.cellRecipe)$/.test(path)
    if (isRecord(value) && Object.keys(value).length && !atomic) {
      for (const [key, item] of Object.entries(value)) {
        add(item, `${path}.${key}`)
      }
    }
    else {
      paths.add(path)
    }
  }
  if (definition) {
    for (const key of ['options', 'attributes', 'interactionAppearance', 'groupAppearance', 'columnPresentation', 'sorting', 'markers'] as const) {
      add(definition[key], key)
    }
    for (const key of ['columns', 'grouping'] as const) {
      if (definition[key] !== undefined) {
        paths.add(key)
      }
    }
    add(definition.tooltips?.timing, 'tooltips.timing')
  }
  return [...paths]
}

export function timelinePresetManages(paths: readonly string[], path: string): boolean {
  return paths.some(key => key === path || path.startsWith(`${key}.`))
}

/** Resolve preset defaults and local values without mutating either source. */
export function resolveTimelinePresetValue(preset: unknown, local: unknown, paths: readonly string[], path: string): unknown {
  if (timelinePresetManages(paths, path) || local === undefined) {
    return preset
  }
  const managedChildren = paths.some(key => key.startsWith(`${path}.`))
  if ((isRecord(preset) && isRecord(local)) || (managedChildren && (isRecord(preset) || isRecord(local)))) {
    const inherited = isRecord(preset) ? preset : {}
    const authored = isRecord(local) ? local : {}
    return Object.fromEntries([...new Set([...Object.keys(inherited), ...Object.keys(authored)])].flatMap((key) => {
      const value = resolveTimelinePresetValue(inherited[key], authored[key], paths, `${path}.${key}`)
      return value === undefined ? [] : [[key, value]]
    }))
  }
  return local
}

export function validateTimelinePresetManagedPaths(paths: unknown): void {
  if (paths === undefined) {
    return
  }
  const pattern = /^(?:options|attributes|columns|grouping|groupAppearance|columnPresentation|interactionAppearance|sorting|markers|tooltips\.timing)(?:\.[\w-]+)*$/
  if (!Array.isArray(paths) || paths.length > 256 || new Set(paths).size !== paths.length
    || paths.some(path => typeof path !== 'string' || path.length > 160 || !pattern.test(path)
      || path.split('.').some(key => ['__proto__', 'prototype', 'constructor'].includes(key)))) {
    throw new TypeError('Invalid managed Timeline preset settings')
  }
}

export function moduleManifestHasCode(manifest: ModuleManifest): boolean {
  return manifest.formatVersion === 1 || manifest.moduleCode === true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readRecipe(value: unknown, id: string): TimelinePresetRecipe {
  if (!isRecord(value) || !id.trim()
    || ['name', 'kind', 'when'].some(key => value[key] !== undefined && typeof value[key] !== 'string')
    || (value.target !== undefined && !isTimelineRecipeTarget(value.target))
    || (value.paused !== undefined && typeof value.paused !== 'boolean')) {
    throw new Error(`Invalid Timeline recipe "${id}"`)
  }
  validateTimelineRecipeLayout(value.recipe)
  validateTimelineRecipeTooltips(value.recipe)
  if (value.selectionHighlight !== undefined) {
    readTimelineAppearanceSelection(value.selectionHighlight)
  }
  return { ...value, id } as unknown as TimelinePresetRecipe
}

export function readTimelinePresetDefinitions(value: unknown, manifest: ModuleManifest): TimelinePresetDefinition[] {
  if (manifest.formatVersion !== 2 || !Array.isArray(value) || !value.length) {
    throw new Error('Expected declarative Timeline presets in module format 2')
  }
  const descriptors = manifest.contributes?.timelinePresets ?? []
  descriptors.forEach(item => validateTimelinePresetManagedPaths(item.managed))
  const declared = new Set(descriptors.map(item => item.name))
  const withCode = moduleManifestHasCode(manifest)
  const definitions = value.map((definition: unknown) => {
    if (!isRecord(definition) || !isTimelinePresetName(definition.name) || !declared.delete(definition.name)
      || (definition.options !== undefined && !isRecord(definition.options))
      || (definition.attributes !== undefined && (!isRecord(definition.attributes)
        || !Object.entries(definition.attributes).every(([key, value]) => (timelinePresetAttributes as readonly string[]).includes(key)
          && (key === 'hidden' || key === 'collapsed' ? typeof value === 'boolean' : typeof value === 'string' || typeof value === 'number'))))
        || (definition.columnPresentation !== undefined && !isRecord(definition.columnPresentation))
        || (definition.columns !== undefined && (!Array.isArray(definition.columns) || !definition.columns.every(isRecord)))
        || (definition.recipes !== undefined && !Array.isArray(definition.recipes))
        || (definition.profiles !== undefined && (!withCode || !isRecord(definition.profiles)))) {
      throw new Error('Invalid or undeclared Timeline preset definition')
    }
    if (definition.grouping !== undefined) {
      readTimelineGroupingSettings(definition.grouping)
    }
    if (definition.groupAppearance !== undefined) {
      readTimelineGroupAppearance(definition.groupAppearance)
    }
    if (definition.interactionAppearance !== undefined) {
      readTimelineInteractionAppearance(definition.interactionAppearance)
    }
    if (definition.sorting !== undefined) {
      readTimelineSortSettings(definition.sorting)
    }
    if (definition.markers !== undefined) {
      readTimelineMarkerSettings(definition.markers)
    }
    if (definition.tooltips !== undefined) {
      readTimelineTooltipSettings(definition.tooltips)
    }
    const recipes = definition.recipes?.map((recipe: unknown) => readRecipe(recipe, isRecord(recipe) && typeof recipe.id === 'string' ? recipe.id : ''))
    if (recipes && new Set(recipes.map(recipe => recipe.id)).size !== recipes.length) {
      throw new Error(`Duplicate recipe in Timeline preset "${definition.name}"`)
    }
    if (definition.profiles) {
      for (const [id, recipe] of Object.entries(definition.profiles)) {
        readRecipe(recipe, id)
      }
    }
    return definition as unknown as TimelinePresetDefinition
  })
  if (!withCode && declared.size) {
    throw new Error('Every preset in a data-only module needs a definition')
  }
  return definitions
}
