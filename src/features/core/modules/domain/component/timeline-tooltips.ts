import type { TimelineRecipeExpressionEvaluator, TimelineRecipeFillField } from './timeline-recipe-style'
import type { TimelineRecipeFill, TimelineRecipeLayout, TimelineRecipeNode, TimelineRecipeTextStyle } from './timeline-task-recipe'
import { applyTimelineRecipeFillStyle, isTimelineRecipeColor, isTimelineVisualExpressions, readTimelineVisualNumber, resolveTimelineRecipeStyle, TIMELINE_RECIPE_FILL_FIELDS } from './timeline-recipe-style'
import { createTimelineRecipeLayout, timelineRecipeExpressions, validateTimelineRecipeLayout } from './timeline-task-recipe'

export interface TimelineTooltipText {
  format: 'text' | 'markdown'
  value: string
  expression?: boolean
  style?: TimelineRecipeTextStyle
}

export interface TimelineTooltipBlock {
  fill?: TimelineRecipeFill
  opacity?: number
  padding?: number
  radius?: number
  layout:
    | { type: 'content', content: TimelineTooltipText }
    | { type: 'split', direction: 'horizontal' | 'vertical', ratio?: number, first: TimelineTooltipBlock, second: TimelineTooltipBlock }
}

export type TimelineTooltipFrame = Pick<TimelineTooltipBlock, 'fill' | 'opacity' | 'padding' | 'radius'>

export interface TimelineTooltipLayoutContent {
  format: 'layout'
  recipe: TimelineRecipeLayout
  height?: number
  heightExpression?: string
  /** Height chosen by the editor to place free-positioned elements. */
  freePlacementHeight?: number
  /** Frames of sections authored before tooltips used the recipe layout. */
  frames?: Record<string, TimelineTooltipFrame>
}

export const MAX_TIMELINE_TOOLTIP_LAYOUT_VARIANTS = 32

export interface TimelineTooltipLayoutVariant {
  id: string
  name: string
  paused?: boolean
  when?: string
  content: TimelineTooltipLayoutContent
}

export type TimelineTooltipAppearanceField = TimelineRecipeFillField | 'width' | 'radius' | 'padding'
const tooltipAppearanceFields = [...TIMELINE_RECIPE_FILL_FIELDS, 'width', 'radius', 'padding'] as const

export interface TimelineTooltipDefinition {
  name: string
  paused?: boolean
  basePaused?: boolean
  /** @deprecated Use the shared TimelineTooltipSettings.timing instead. */
  delay?: number
  /** @deprecated Use the shared TimelineTooltipSettings.timing instead. */
  hideDelay?: number
  width: number
  radius: number
  padding: number
  background: TimelineRecipeFill
  opacity?: number
  expressions?: Partial<Record<TimelineTooltipAppearanceField, string>>
  content: TimelineTooltipText | { format: 'blocks', block: TimelineTooltipBlock } | TimelineTooltipLayoutContent
  variants?: TimelineTooltipLayoutVariant[]
}

export function resolveTimelineTooltipAppearance<T extends TimelineTooltipDefinition>(definition: T, evaluate: TimelineRecipeExpressionEvaluator): T {
  if (!definition.expressions) {
    return definition
  }
  const { width, radius, padding, ...paint } = definition.expressions
  const style = resolveTimelineRecipeStyle({ expressions: paint }, evaluate)
  return {
    ...definition,
    width: readTimelineVisualNumber(width, evaluate, 80, 1000) ?? definition.width,
    radius: readTimelineVisualNumber(radius, evaluate, 0, 96) ?? definition.radius,
    padding: readTimelineVisualNumber(padding, evaluate, 0, 96) ?? definition.padding,
    background: applyTimelineRecipeFillStyle(definition.background, style),
    opacity: style.opacity ?? definition.opacity,
  }
}

export interface TimelineTooltipRule extends TimelineTooltipDefinition {
  id: string
  when: string
  /** Older configurations are interpreted as task rules. */
  area?: TimelineTooltipArea
}

export const TIMELINE_TOOLTIP_AREAS = [
  'task',
  'task-group',
  'background',
  'group',
  'group-header',
  'time-scale',
  'chart',
  'ungrouped',
  'point',
  'link',
  'scrollbar',
] as const

export type TimelineTooltipArea = typeof TIMELINE_TOOLTIP_AREAS[number]

export type TimelineRecipeTooltip = Omit<TimelineTooltipDefinition, 'variants' | 'basePaused' | 'paused' | 'delay' | 'hideDelay'> & {
  when?: string
}

export interface TimelineTooltipTiming {
  delay: number
  hideDelay: number
}

export const MAX_TIMELINE_TOOLTIP_DELAY = 60_000

export interface TimelineTooltipSettings {
  rules: TimelineTooltipRule[]
  timing?: TimelineTooltipTiming
}

export function resolveTimelineTooltipTiming(settings: TimelineTooltipSettings): TimelineTooltipTiming {
  return settings.timing ?? { delay: 300, hideDelay: 0 }
}

export function createTimelineTooltipDefinition(name: string): TimelineTooltipDefinition {
  return {
    name,
    width: 280,
    radius: 8,
    padding: 12,
    background: '#111827',
    opacity: 0.96,
    content: { format: 'layout', recipe: createTimelineRecipeLayout() },
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function isNumber(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum
}

function validFill(value: unknown): boolean {
  if (typeof value === 'string') {
    return isTimelineRecipeColor(value)
  }
  if (!record(value) || !isNumber(value.angle, -360, 360)) {
    return false
  }
  return value.type === 'linear-gradient'
    ? typeof value.from === 'string' && isTimelineRecipeColor(value.from) && typeof value.to === 'string' && isTimelineRecipeColor(value.to)
    : value.type === 'stripe' && isNumber(value.width, 1, 128)
      && typeof value.background === 'string' && isTimelineRecipeColor(value.background)
      && typeof value.color === 'string' && isTimelineRecipeColor(value.color)
}

function validText(value: unknown): boolean {
  if (!record(value) || (value.format !== 'text' && value.format !== 'markdown')
    || typeof value.value !== 'string' || (value.expression !== undefined && typeof value.expression !== 'boolean')) {
    return false
  }
  const style = value.style
  return style === undefined || (record(style)
    && (style.size === undefined || isNumber(style.size, 8, 48))
    && (style.color === undefined || (typeof style.color === 'string' && isTimelineRecipeColor(style.color)))
    && (style.family === undefined || typeof style.family === 'string')
    && (style.bold === undefined || typeof style.bold === 'boolean')
    && (style.italic === undefined || typeof style.italic === 'boolean'))
}

function validBlock(value: unknown, depth = 0): boolean {
  if (depth > 8 || !record(value) || (value.fill !== undefined && !validFill(value.fill))
    || (value.opacity !== undefined && !isNumber(value.opacity, 0, 1))
    || (value.padding !== undefined && !isNumber(value.padding, 0, 96))
    || (value.radius !== undefined && !isNumber(value.radius, 0, 96)) || !record(value.layout)) {
    return false
  }

  const layout = value.layout
  return layout.type === 'content'
    ? validText(layout.content)
    : layout.type === 'split'
      && (layout.direction === 'horizontal' || layout.direction === 'vertical')
      && (layout.ratio === undefined || isNumber(layout.ratio, 0.1, 0.9))
      && validBlock(layout.first, depth + 1)
      && validBlock(layout.second, depth + 1)
}

function validLayout(value: Record<string, unknown>): boolean {
  if ((value.height !== undefined && !isNumber(value.height, 1, 4096))
    || (value.freePlacementHeight !== undefined && !isNumber(value.freePlacementHeight, 1, 4096))) {
    return false
  }
  if (value.heightExpression !== undefined && (typeof value.heightExpression !== 'string' || !value.heightExpression.trim())) {
    return false
  }
  if (value.frames !== undefined && (!record(value.frames) || !Object.values(value.frames).every(frame =>
    record(frame) && (frame.fill === undefined || validFill(frame.fill))
    && (frame.padding === undefined || isNumber(frame.padding, 0, 96))
    && (frame.radius === undefined || isNumber(frame.radius, 0, 96))
    && (frame.opacity === undefined || isNumber(frame.opacity, 0, 1))))) {
    return false
  }
  try {
    validateTimelineRecipeLayout(value.recipe, { tooltip: true })
    return true
  }
  catch {
    return false
  }
}

export function timelineTooltipRecipe(content: TimelineTooltipDefinition['content']): TimelineTooltipLayoutContent {
  if (content.format === 'layout') {
    return content
  }
  const frames: NonNullable<TimelineTooltipLayoutContent['frames']> = Object.create(null)
  let index = 0
  function convert(block: TimelineTooltipBlock): TimelineRecipeNode {
    const id = `block-${++index}`
    const { layout, fill, padding, opacity, radius } = block
    if (layout.type === 'split') {
      if (fill !== undefined || padding) {
        frames[id] = { fill, padding, opacity, radius }
      }
      return {
        id,
        type: 'split',
        axis: layout.direction === 'horizontal' ? 'x' : 'y',
        at: { mode: 'ratio', offset: layout.ratio ?? 0.5 },
        first: convert(layout.first),
        second: convert(layout.second),
      }
    }
    if (padding) {
      frames[id] = { padding }
    }
    const text = layout.content
    return {
      id,
      type: 'rect',
      fill: fill ?? 'transparent',
      opacity,
      radius,
      content: {
        type: 'text',
        align: 'left',
        format: text.format,
        value: text.expression ? '' : text.value,
        expression: text.expression && text.value.trim() ? text.value : undefined,
        textStyle: { family: 'Arial', size: 13, vertical: 'top', paddingX: 0, minWidth: 0, ellipsis: false, ...text.style },
      },
    }
  }
  const layout = convert(content.format === 'blocks' ? content.block : { layout: { type: 'content', content } })
  return { format: 'layout', recipe: { layout }, frames: Object.keys(frames).length ? frames : undefined }
}

function validVariants(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_TIMELINE_TOOLTIP_LAYOUT_VARIANTS) {
    return false
  }
  const ids = new Set<string>()
  for (const variant of value) {
    if (!record(variant) || typeof variant.id !== 'string' || !variant.id.trim() || ids.has(variant.id)
      || typeof variant.name !== 'string' || !variant.name.trim()
      || (variant.paused !== undefined && typeof variant.paused !== 'boolean')
      || (variant.when !== undefined && (typeof variant.when !== 'string' || !variant.when.trim()))
      || !record(variant.content) || variant.content.format !== 'layout' || !validLayout(variant.content)) {
      return false
    }
    ids.add(variant.id)
  }
  return true
}

function validDefinition(value: unknown): value is TimelineTooltipDefinition {
  if (!record(value) || typeof value.name !== 'string'
    || (value.paused !== undefined && typeof value.paused !== 'boolean')
    || (value.basePaused !== undefined && (typeof value.basePaused !== 'boolean' || !Array.isArray(value.variants) || !value.variants.length))
    || (value.delay !== undefined && !isNumber(value.delay, 0, MAX_TIMELINE_TOOLTIP_DELAY))
    || (value.hideDelay !== undefined && !isNumber(value.hideDelay, 0, MAX_TIMELINE_TOOLTIP_DELAY))
    || !isNumber(value.radius, 0, 96) || !isNumber(value.padding, 0, 96) || !isNumber(value.width, 80, 1000)
    || (value.opacity !== undefined && !isNumber(value.opacity, 0, 1)) || !validFill(value.background) || !record(value.content)
    || !isTimelineVisualExpressions(value.expressions, tooltipAppearanceFields)
    || (value.variants !== undefined && !validVariants(value.variants))) {
    return false
  }
  if (value.content.format === 'layout') {
    return validLayout(value.content)
  }
  return value.content.format === 'blocks' ? validBlock(value.content.block) : validText(value.content)
}

function validRule(value: unknown): value is TimelineTooltipRule {
  return record(value) && typeof value.id === 'string' && Boolean(value.id.trim())
    && typeof value.when === 'string' && Boolean(value.when.trim())
    && (value.area === undefined || TIMELINE_TOOLTIP_AREAS.includes(value.area as TimelineTooltipArea))
    && validDefinition(value)
}

export function timelineRecipeTooltips(layout: TimelineRecipeLayout): TimelineRecipeTooltip[] {
  return [layout.tooltip, layout.baseTooltip, ...(layout.variants ?? []).map(variant => variant.tooltip)]
    .filter((tooltip): tooltip is TimelineRecipeTooltip => tooltip !== undefined)
}

export function validateTimelineRecipeTooltips(layout: TimelineRecipeLayout): void {
  for (const tooltip of timelineRecipeTooltips(layout)) {
    if (!validDefinition(tooltip) || (tooltip.when !== undefined && (typeof tooltip.when !== 'string' || !tooltip.when.trim()))
      || ['variants', 'basePaused', 'paused', 'delay', 'hideDelay'].some(key => Object.hasOwn(tooltip, key))) {
      throw new TypeError('Некорректный тултип рецепта Timeline.')
    }
  }
}

export function timelineRecipeTooltipExpressions(layout: TimelineRecipeLayout): string[] {
  const tooltips = timelineRecipeTooltips(layout)
  return collectTimelineTooltipExpressions(tooltips, new Set(tooltips.flatMap(tooltip => tooltip.when ? [tooltip.when] : [])))
}

export function readTimelineTooltipSettings(value: unknown): TimelineTooltipSettings {
  if (!record(value) || (value.default !== undefined && !validDefinition(value.default))
    || !Array.isArray(value.rules) || !value.rules.every(validRule)
    || new Set(value.rules.map(rule => rule.id)).size !== value.rules.length) {
    throw new TypeError('Некорректная конфигурация тултипов Timeline.')
  }
  const { default: legacy, rules, timing } = value
  const settings: TimelineTooltipSettings = { rules }
  if (timing !== undefined) {
    if (!record(timing) || !isNumber(timing.delay, 0, MAX_TIMELINE_TOOLTIP_DELAY)
      || !isNumber(timing.hideDelay, 0, MAX_TIMELINE_TOOLTIP_DELAY)) {
      throw new TypeError('Некорректные задержки тултипов Timeline.')
    }
    settings.timing = { delay: timing.delay, hideDelay: timing.hideDelay }
  }
  if (legacy) {
    const { name, delay, hideDelay, ...definition } = legacy
    const ids = new Set(rules.map(rule => rule.id))
    let index = rules.length + 1
    while (ids.has(`rule-${index}`)) {
      index++
    }
    const legacyName = name === 'По умолчанию' ? 'Тултип' : name
    settings.rules = [...rules, {
      ...definition,
      area: 'task',
      name: legacyName.trim() && legacyName !== 'Default' ? legacyName : 'Tooltip',
      id: `rule-${index}`,
      when: 'false',
    }]
    if (!settings.timing && (delay !== undefined || hideDelay !== undefined)) {
      const defaults = resolveTimelineTooltipTiming(settings)
      settings.timing = { delay: delay ?? defaults.delay, hideDelay: hideDelay ?? defaults.hideDelay }
    }
  }
  return settings
}

export function timelineTooltipExpressions(settings: TimelineTooltipSettings): string[] {
  return collectTimelineTooltipExpressions(settings.rules, new Set(settings.rules.map(rule => rule.when)))
}

function collectTimelineTooltipExpressions(definitions: readonly TimelineTooltipDefinition[], expressions: Set<string>): string[] {
  function collectText(content: TimelineTooltipText): void {
    if (content.expression && content.value.trim()) {
      expressions.add(content.value)
    }
  }
  function collectBlock(block: TimelineTooltipBlock): void {
    if (block.layout.type === 'content') {
      collectText(block.layout.content)
    }
    else {
      collectBlock(block.layout.first)
      collectBlock(block.layout.second)
    }
  }
  for (const definition of definitions) {
    const { content, variants } = definition
    for (const source of Object.values(definition.expressions ?? {})) {
      expressions.add(source)
    }
    for (const variant of variants ?? []) {
      if (variant.when) {
        expressions.add(variant.when)
      }
      if (variant.content.heightExpression) {
        expressions.add(variant.content.heightExpression)
      }
      for (const source of timelineRecipeExpressions(variant.content.recipe)) {
        expressions.add(source)
      }
    }
    if (content.format === 'layout') {
      if (content.heightExpression) {
        expressions.add(content.heightExpression)
      }
      for (const source of timelineRecipeExpressions(content.recipe)) {
        expressions.add(source)
      }
    }
    else if (content.format === 'blocks') {
      collectBlock(content.block)
    }
    else {
      collectText(content)
    }
  }
  return [...expressions]
}
