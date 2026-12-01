import type { TimelineRecipeExpressionEvaluator, TimelineRecipeFillField } from '@/features/core/modules/domain/component/timeline-recipe-style'
import type { TimelineRecipeBorder, TimelineRecipeFill } from '@/features/core/modules/domain/component/timeline-task-recipe'
import type { ComponentSFCInteractionTriggerSet } from '@/features/core/modules/domain/types/component/sfc/ir.types'
import { normalizeComponentSFCInteractionTriggers } from '@/features/core/modules/domain/component/component-sfc-edit-trigger'
import { applyTimelineRecipeFillStyle, evaluateTimelineRecipeExpression, isTimelineRecipeColor, isTimelineVisualExpressions, readTimelineVisualNumber, resolveTimelineRecipeStyle, TIMELINE_RECIPE_FILL_FIELDS } from '@/features/core/modules/domain/component/timeline-recipe-style'

export type TimelineMarkerValue<T> = T | { expression: string }

export const TIMELINE_MARKER_MODIFIERS = ['ctrl', 'meta', 'shift', 'alt', 'option'] as const
export type TimelineMarkerModifier = typeof TIMELINE_MARKER_MODIFIERS[number]

export const TIMELINE_MARKER_CONDITIONS = {
  selection: '$timeline.selection.task != null',
  drag: '$timeline.drag != null',
} as const

export type TimelineMarkerLabelPreset = 'hidden' | 'text' | 'badge' | 'dot' | 'diamond' | 'square' | 'triangle'

export interface TimelineMarkerLabelAppearance {
  preset: TimelineMarkerLabelPreset
  text?: TimelineMarkerValue<string>
  color?: string
  background?: string
  /** Legacy horizontal alignment, used when offsetX is omitted. */
  position?: 'top' | 'right'
  /** Horizontal distance from the marker line to the center, in pixels. */
  offsetX?: number
  /** Vertical distance from the label row center, positive downwards, in pixels. */
  offsetY?: number
  /** Circle diameter, shape extent, or text font size, in pixels. */
  size?: number
}

const strokeParts = ['startStroke', 'endStroke'] as const
const labelParts = ['startLabel', 'endLabel'] as const
const strokeFields = ['color', 'width'] as const
const labelFields = ['color', 'background', 'offsetX', 'offsetY', 'size'] as const

export type TimelineMarkerVisualField = TimelineRecipeFillField
  | `${typeof strokeParts[number]}.${typeof strokeFields[number]}`
  | `${typeof labelParts[number]}.${typeof labelFields[number]}`

const markerVisualFields = [
  ...TIMELINE_RECIPE_FILL_FIELDS,
  ...strokeParts.flatMap(part => strokeFields.map(key => `${part}.${key}`)),
  ...labelParts.flatMap(part => labelFields.map(key => `${part}.${key}`)),
]

export interface TimelineMarkerVisual {
  expressions?: Partial<Record<TimelineMarkerVisualField, string>>
  startStroke?: TimelineRecipeBorder
  endStroke?: TimelineRecipeBorder
  startLabel?: TimelineMarkerLabelAppearance
  endLabel?: TimelineMarkerLabelAppearance
  fill?: TimelineRecipeFill
  opacity?: number
}

export type TimelineMarkerArea = 'main' | 'ungrouped' | 'both'

export interface TimelineMarkerAppearance {
  area?: TimelineMarkerArea
  visual?: TimelineMarkerVisual
  closable?: boolean
  label?: TimelineMarkerValue<string>
  color?: string
  lineWidth?: number
  lineStyle?: 'solid' | 'dashed'
}

export function resolveTimelineMarkerVisual(marker: TimelineMarkerAppearance, evaluate: TimelineRecipeExpressionEvaluator): TimelineMarkerVisual | undefined {
  const visual = marker.visual
  const expressions = visual?.expressions
  if (!visual || !expressions) {
    return visual
  }
  const color = (key: TimelineMarkerVisualField) => {
    const source = expressions[key]
    const value = source && evaluateTimelineRecipeExpression(source, evaluate)
    return isTimelineRecipeColor(value) ? value : undefined
  }
  const number = (key: TimelineMarkerVisualField, min: number, max?: number) =>
    readTimelineVisualNumber(expressions[key], evaluate, min, max)
  const { fill, opacity, fillFirst, fillSecond, fillAngle, stripeWidth } = expressions
  const paint = resolveTimelineRecipeStyle({ expressions: { fill, opacity, fillFirst, fillSecond, fillAngle, stripeWidth } }, evaluate)
  const result: TimelineMarkerVisual = {
    startStroke: visual.startStroke,
    endStroke: visual.endStroke,
    startLabel: visual.startLabel,
    endLabel: visual.endLabel,
    fill: visual.fill === undefined && paint.fill === undefined ? undefined : applyTimelineRecipeFillStyle(visual.fill ?? marker.color ?? '#ef4444', paint),
    opacity: paint.opacity ?? visual.opacity,
  }
  for (const part of strokeParts) {
    const stroke = visual[part]
    const strokeColor = color(`${part}.color`)
    const strokeWidth = number(`${part}.width`, 1, 12)
    if (strokeColor !== undefined || strokeWidth !== undefined) {
      result[part] = {
        color: strokeColor ?? stroke?.color ?? marker.color ?? '#ef4444',
        width: strokeWidth ?? stroke?.width ?? marker.lineWidth ?? 2,
        style: stroke?.style ?? marker.lineStyle ?? 'solid',
      }
    }
  }
  for (const part of labelParts) {
    const label = visual[part]
    const foreground = color(`${part}.color`)
    const background = color(`${part}.background`)
    const offsetX = number(`${part}.offsetX`, -Infinity)
    const offsetY = number(`${part}.offsetY`, -Infinity)
    const size = number(`${part}.size`, 1)
    if (foreground !== undefined || background !== undefined || offsetX !== undefined || offsetY !== undefined || size !== undefined) {
      result[part] = {
        ...label,
        preset: label?.preset ?? 'text',
        color: foreground ?? label?.color,
        background: background ?? label?.background,
        offsetX: offsetX ?? label?.offsetX,
        offsetY: offsetY ?? label?.offsetY,
        size: size ?? label?.size,
      }
    }
  }
  return result
}

export interface TimelineConfiguredMarker extends TimelineMarkerAppearance {
  id: string
  name?: string
  kind: 'line' | 'range'
  paused?: boolean
  when?: TimelineMarkerValue<boolean>
  time: TimelineMarkerValue<number | string>
  endTime?: TimelineMarkerValue<number | string>
  openStart?: boolean
  openEnd?: boolean
}

export interface TimelineUserMarkerSettings extends TimelineMarkerAppearance {
  enabled: boolean
  trigger?: TimelineMarkerValue<ComponentSFCInteractionTriggerSet>
  modifier?: TimelineMarkerValue<TimelineMarkerModifier | TimelineMarkerModifier[]>
  shortcut?: TimelineMarkerValue<string>
}

export interface TimelinePersonalMarkerVariant extends TimelineMarkerAppearance {
  id: string
  name: string
  /** Auto preserves the click/drag gesture of older workspaces. */
  kind: 'line' | 'range' | 'auto'
  paused?: boolean
  trigger: TimelineMarkerValue<ComponentSFCInteractionTriggerSet>
  shortcut?: TimelineMarkerValue<string>
  modifier?: TimelineUserMarkerSettings['modifier']
}

export interface TimelineMarkerSettings {
  personalVariants?: TimelinePersonalMarkerVariant[]
  configured?: TimelineConfiguredMarker[]
  user?: TimelineUserMarkerSettings
  dragGuides?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isTimelineMarkerExpression(value: unknown): value is { expression: string } {
  return isRecord(value) && typeof value.expression === 'string' && Object.keys(value).length === 1
}

export function isTimelineMarkerModifier(value: unknown): value is TimelineMarkerModifier {
  return typeof value === 'string' && (TIMELINE_MARKER_MODIFIERS as readonly string[]).includes(value)
}

export function readTimelineUserMarkerTrigger(value: unknown): ComponentSFCInteractionTriggerSet {
  const triggers = normalizeComponentSFCInteractionTriggers(value)
  if (!Array.isArray(value) || triggers.length !== value.length || triggers.some(trigger => trigger.event !== 'pointerdown')) {
    throw new TypeError('Триггер создания меток должен быть набором событий pointerdown.')
  }
  return triggers
}

export function readTimelinePersonalMarkerTrigger(value: unknown): ComponentSFCInteractionTriggerSet {
  const triggers = normalizeComponentSFCInteractionTriggers(value)
  if (!Array.isArray(value) || triggers.length !== value.length
    || triggers.some(trigger => trigger.event !== 'pointerdown' && trigger.event !== 'keydown')) {
    throw new TypeError('Триггер пользовательской метки должен быть событием клавиатуры или указателя.')
  }
  return triggers
}

function readAppearance(value: Record<string, unknown>): boolean {
  return (value.area === undefined || value.area === 'main' || value.area === 'ungrouped' || value.area === 'both')
    && (value.closable === undefined || typeof value.closable === 'boolean')
    && (value.visual === undefined || isMarkerVisual(value.visual))
    && (value.label === undefined || typeof value.label === 'string' || isTimelineMarkerExpression(value.label))
    && (value.lineStyle === undefined || value.lineStyle === 'solid' || value.lineStyle === 'dashed')
    && (value.lineWidth === undefined || (typeof value.lineWidth === 'number' && Number.isFinite(value.lineWidth) && value.lineWidth > 0))
    && (value.color === undefined || typeof value.color === 'string')
}

function isMarkerVisual(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  const isText = (item: unknown) => item === undefined || typeof item === 'string'
  const validStroke = (item: unknown) => item === undefined || (isRecord(item)
    && typeof item.color === 'string' && typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
    && (item.style === 'solid' || item.style === 'dashed'))
  const finite = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item)
  const validLabel = (item: unknown) => item === undefined || (isRecord(item)
    && ['hidden', 'text', 'badge', 'dot', 'diamond', 'square', 'triangle'].includes(String(item.preset))
    && (isText(item.text) || isTimelineMarkerExpression(item.text))
    && isText(item.color) && isText(item.background)
    && (item.position === undefined || item.position === 'top' || item.position === 'right')
    && (item.offsetX === undefined || finite(item.offsetX))
    && (item.offsetY === undefined || finite(item.offsetY))
    && (item.size === undefined || (finite(item.size) && item.size > 0)))
  const fill = value.fill
  const validFill = isText(fill) || (isRecord(fill) && typeof fill.angle === 'number' && Number.isFinite(fill.angle)
    && ((fill.type === 'linear-gradient' && typeof fill.from === 'string' && typeof fill.to === 'string')
      || (fill.type === 'stripe' && typeof fill.background === 'string' && typeof fill.color === 'string'
        && typeof fill.width === 'number' && Number.isFinite(fill.width) && fill.width > 0)))
  return isTimelineVisualExpressions(value.expressions, markerVisualFields) && validStroke(value.startStroke) && validStroke(value.endStroke)
    && validLabel(value.startLabel) && validLabel(value.endLabel) && validFill
    && (value.opacity === undefined || (typeof value.opacity === 'number' && value.opacity >= 0 && value.opacity <= 1))
}

function isTime(value: unknown): boolean {
  return (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string' || isTimelineMarkerExpression(value)
}

export function readTimelineMarkerSettings(value: unknown): TimelineMarkerSettings {
  if (!isRecord(value) || (value.dragGuides !== undefined && typeof value.dragGuides !== 'boolean')) {
    throw new TypeError('Некорректные настройки меток Timeline.')
  }
  if (value.configured !== undefined) {
    const ids = new Set<string>()
    if (!Array.isArray(value.configured) || value.configured.some((marker: unknown) => {
      if (!isRecord(marker) || typeof marker.id !== 'string' || !marker.id.trim() || ids.has(marker.id)
        || (marker.name !== undefined && typeof marker.name !== 'string')
        || (marker.kind !== 'line' && marker.kind !== 'range') || !isTime(marker.time)
        || (marker.openStart !== undefined && typeof marker.openStart !== 'boolean')
        || (marker.openEnd !== undefined && typeof marker.openEnd !== 'boolean')
        || (marker.kind === 'line' && (marker.openStart || marker.openEnd))
        || (marker.openStart && marker.openEnd)
        || (marker.paused !== undefined && typeof marker.paused !== 'boolean')
        || (marker.when !== undefined && typeof marker.when !== 'boolean' && !isTimelineMarkerExpression(marker.when))
        || (marker.kind === 'range' && !marker.openEnd && !isTime(marker.endTime)) || !readAppearance(marker)) {
        return true
      }
      ids.add(marker.id)
      return false
    })) {
      throw new TypeError('Некорректный список меток Timeline.')
    }
  }
  if (value.personalVariants !== undefined) {
    const ids = new Set<string>()
    if (!Array.isArray(value.personalVariants)) {
      throw new TypeError('Некорректный список вариантов пользовательских меток Timeline.')
    }
    for (const variant of value.personalVariants) {
      if (!isRecord(variant) || typeof variant.id !== 'string' || !variant.id.trim() || ids.has(variant.id)
        || typeof variant.name !== 'string' || !['line', 'range', 'auto'].includes(String(variant.kind))
        || (variant.paused !== undefined && typeof variant.paused !== 'boolean')
        || !readAppearance(variant)) {
        throw new TypeError('Некорректный вариант пользовательской метки Timeline.')
      }
      ids.add(variant.id)
      if (!isTimelineMarkerExpression(variant.trigger)) {
        readTimelinePersonalMarkerTrigger(variant.trigger)
      }
    }
  }
  if (value.user !== undefined) {
    const user = value.user
    if (!isRecord(user) || typeof user.enabled !== 'boolean' || !readAppearance(user)
      || (user.shortcut !== undefined && !isTimelineMarkerExpression(user.shortcut)
        && (typeof user.shortcut !== 'string' || !/^[a-z0-9]$/i.test(user.shortcut)))
      || (user.modifier !== undefined && !isTimelineMarkerModifier(user.modifier)
        && !isTimelineMarkerExpression(user.modifier)
        && !(Array.isArray(user.modifier) && user.modifier.length > 0 && user.modifier.every(isTimelineMarkerModifier)))) {
      throw new TypeError('Некорректные настройки пользовательских меток Timeline.')
    }
    if (user.trigger !== undefined && !isTimelineMarkerExpression(user.trigger)) {
      readTimelineUserMarkerTrigger(user.trigger)
    }
  }
  return value as TimelineMarkerSettings
}

export function mergeTimelineMarkerSettings(base?: TimelineMarkerSettings, local?: TimelineMarkerSettings): TimelineMarkerSettings {
  return {
    configured: local?.configured ?? base?.configured,
    user: local?.user ?? base?.user,
    personalVariants: local?.personalVariants ?? base?.personalVariants,
    dragGuides: local?.dragGuides ?? base?.dragGuides,
  }
}

/** Presents legacy drag guides as editable configured markers. */
export function listTimelineConfiguredMarkers(settings: TimelineMarkerSettings): readonly TimelineConfiguredMarker[] {
  const configured = settings.configured ?? []
  if (!settings.dragGuides) {
    return configured
  }
  const ids = new Set(configured.map(marker => marker.id))
  const guides = (['start', 'end'] as const).map((edge): TimelineConfiguredMarker => {
    const baseId = `drag-${edge}`
    let id = baseId
    for (let suffix = 2; ids.has(id); suffix++) {
      id = `${baseId}-${suffix}`
    }
    return {
      id,
      kind: 'line',
      when: { expression: TIMELINE_MARKER_CONDITIONS.drag },
      time: { expression: `$timeline.drag.${edge}Time` },
      label: { expression: `$timeline.drag.${edge}Label` },
      color: '#2563eb',
      lineStyle: 'dashed',
    }
  })
  return [...configured, ...guides]
}

/** The legacy shortcut applies to both a click and a drag. */
export function listTimelinePersonalMarkerVariants(settings: TimelineMarkerSettings): readonly TimelinePersonalMarkerVariant[] {
  if (settings.personalVariants !== undefined) {
    return settings.personalVariants
  }
  const user = settings.user
  if (!user?.enabled) {
    return []
  }
  const modifiers = Array.isArray(user.modifier) ? user.modifier : [typeof user.modifier === 'string' ? user.modifier : 'alt']
  const trigger: ComponentSFCInteractionTriggerSet = [{
    event: 'pointerdown',
    button: 0,
    modifiers: Object.fromEntries(modifiers.map(key => [key === 'option' ? 'alt' : key, true])),
  }]
  return [{ ...user, id: 'legacy', name: '', kind: 'auto', trigger: user.trigger ?? trigger, modifier: user.trigger ? undefined : user.modifier }]
}
