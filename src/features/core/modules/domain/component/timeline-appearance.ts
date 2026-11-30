import type { TimelineRecipeIconShape, TimelineRecipeLayout, TimelineRecipeTarget } from './timeline-task-recipe'
import { createTimelineRecipeLayout, isTimelineRecipeTarget, timelineRecipeExpressions, timelineRecipeIconSvg, validateTimelineRecipeLayout } from './timeline-task-recipe'
import { timelineRecipeTooltipExpressions, validateTimelineRecipeTooltips } from './timeline-tooltips'

export type TimelineAppearanceValue<T> = T | { expression: string }
export type TimelineGroupCellAlign = 'left' | 'center' | 'right'
export type TimelineGroupCellFormat = 'text' | 'number' | 'percent' | 'date'

export interface TimelineGroupCellBlock {
  id: string
  type: 'row' | 'column' | 'text' | 'icon' | 'dot' | 'meter'
  children?: TimelineGroupCellBlock[]
  when?: string
  value?: TimelineAppearanceValue<string | number>
  color?: TimelineAppearanceValue<string>
  size?: TimelineAppearanceValue<number>
  weight?: TimelineAppearanceValue<number>
  align?: TimelineGroupCellAlign
  format?: TimelineGroupCellFormat
  icon?: { name: string, shapes: TimelineRecipeIconShape[] }
}

export interface TimelineGroupCellAppearance {
  mode?: 'text' | 'indicator' | 'layout'
  color?: TimelineAppearanceValue<string>
  background?: TimelineAppearanceValue<string>
  fontFamily?: TimelineAppearanceValue<string>
  fontSize?: TimelineAppearanceValue<number>
  fontWeight?: TimelineAppearanceValue<number>
  padding?: TimelineAppearanceValue<number>
  align?: TimelineGroupCellAlign
  overflow?: 'clip' | 'ellipsis'
  format?: TimelineGroupCellFormat
  indicator?: TimelineGroupCellBlock
  indicatorPlacement?: 'before' | 'after'
  layout?: TimelineGroupCellBlock
}

export interface TimelineGroupColumnAppearance {
  base?: TimelineGroupCellAppearance
  rules?: { id: string, when: string, appearance: TimelineGroupCellAppearance }[]
  cellRecipe?: { enabled: boolean, layout: TimelineRecipeLayout }
}

export type TimelineGroupAppearance = Record<string, TimelineGroupColumnAppearance | false>

export function createTimelineGroupCellRecipeLayout(): TimelineRecipeLayout {
  return {
    ...createTimelineRecipeLayout(),
    layout: {
      id: 'body',
      type: 'rect',
      fill: 'transparent',
      content: { type: 'text', align: 'left', value: '$value', template: true },
    },
  }
}

export interface TimelineAppearanceOutline {
  color?: string
  width?: number
  radius?: number
  dash?: [number, number]
}

export interface TimelineAppearanceSelection {
  color?: string
  width?: number
  offset?: number
  radius?: number | 'auto'
  minVisibleWidth?: number
}

export const timelineDragCursors = [
  'auto',
  'default',
  'none',
  'pointer',
  'text',
  'move',
  'grab',
  'grabbing',
  'not-allowed',
  'crosshair',
  'ew-resize',
  'ns-resize',
  'col-resize',
  'row-resize',
  'e-resize',
  'w-resize',
  'n-resize',
  's-resize',
  'ne-resize',
  'nw-resize',
  'se-resize',
  'sw-resize',
  'nesw-resize',
  'nwse-resize',
] as const
export type TimelineDragCursor = typeof timelineDragCursors[number]
export type TimelineDragHandle
  = | { type: 'lines', color?: string }
    | { type: 'lucide', name: string, shapes: TimelineRecipeIconShape[], color?: string }
    | { type: 'asset', value: string }

export interface TimelineDragAppearanceSet {
  cursors: Record<'moveGroup' | 'moveTime' | 'resizeStart' | 'resizeEnd', TimelineDragCursor>
  handles: Record<'resizeStart' | 'resizeEnd', TimelineDragHandle>
}

export interface TimelineDragAppearanceSettings {
  base: TimelineDragAppearanceSet
  rules?: { id: string, when: string, appearance: TimelineDragAppearanceSet }[]
}

export const defaultTimelineDragAppearance: Readonly<TimelineDragAppearanceSet> = {
  cursors: { moveGroup: 'ns-resize', moveTime: 'ew-resize', resizeStart: 'w-resize', resizeEnd: 'e-resize' },
  handles: { resizeStart: { type: 'lines' }, resizeEnd: { type: 'lines' } },
}

export interface TimelineInteractionAppearance {
  groupHover?: false | {
    source?: 'labels' | 'tasks' | 'row'
    target?: 'labels' | 'chart' | 'row'
    fill?: string
    color?: string
    opacity?: number
    outline?: TimelineAppearanceOutline
  }
  selection?: false | TimelineAppearanceSelection
  selectionByTarget?: Partial<Record<TimelineRecipeTarget, false | TimelineAppearanceSelection>>
  taskHover?: false | TimelineAppearanceOutline
  dragPreview?: 'shadow' | 'task'
  dragShadow?: false | {
    fill?: string
    opacity?: number
    radius?: number
    outline?: false | TimelineAppearanceOutline
  }
  dragOrigin?: false | TimelineAppearanceOutline
  dragAppearance?: TimelineDragAppearanceSettings
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fields(value: unknown, strings: string[], numbers: string[]): value is Record<string, unknown> {
  return record(value) && strings.every(key => value[key] === undefined || typeof value[key] === 'string')
    && numbers.every(key => value[key] === undefined || (typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0))
}

function choices(value: unknown, options: string[]): boolean {
  return value === undefined || (typeof value === 'string' && options.includes(value))
}

function bound(value: unknown, types: string[]): boolean {
  return value === undefined || (record(value) ? typeof value.expression === 'string' && !!value.expression.trim() : types.includes(typeof value))
}

function validateBlock(block: unknown, depth = 0): boolean {
  if (depth > 4 || !record(block) || typeof block.id !== 'string' || !block.id
    || block.type === undefined || !choices(block.type, ['row', 'column', 'text', 'icon', 'dot', 'meter'])
    || !choices(block.align, ['left', 'center', 'right']) || !choices(block.format, ['text', 'number', 'percent', 'date'])
    || (block.when !== undefined && typeof block.when !== 'string')
    || !bound(block.value, ['string', 'number']) || !bound(block.color, ['string'])
    || !bound(block.size, ['number']) || !bound(block.weight, ['number'])) {
    return false
  }
  if (block.icon !== undefined && (!record(block.icon) || typeof block.icon.name !== 'string' || !Array.isArray(block.icon.shapes)
    || !block.icon.shapes.every(shape => record(shape) && typeof shape.tag === 'string' && record(shape.attrs)
      && Object.values(shape.attrs).every(value => typeof value === 'string')))) {
    return false
  }
  return block.children === undefined || ((block.type === 'row' || block.type === 'column')
    && Array.isArray(block.children) && block.children.every(child => validateBlock(child, depth + 1))
    && new Set(block.children.map(child => child.id)).size === block.children.length)
}

function validateCell(value: unknown): boolean {
  return record(value) && choices(value.mode, ['text', 'indicator', 'layout'])
    && choices(value.align, ['left', 'center', 'right']) && choices(value.format, ['text', 'number', 'percent', 'date'])
    && choices(value.overflow, ['clip', 'ellipsis'])
    && choices(value.indicatorPlacement, ['before', 'after'])
    && ['color', 'background', 'fontFamily'].every(key => bound(value[key], ['string']))
    && ['fontSize', 'fontWeight', 'padding'].every(key => bound(value[key], ['number']))
    && (value.indicator === undefined || validateBlock(value.indicator))
    && (value.layout === undefined || validateBlock(value.layout))
}

export function readTimelineGroupAppearance(value: unknown): TimelineGroupAppearance {
  if (!record(value) || Object.entries(value).some(([id, entry]) => !id || (entry !== false && (!record(entry)
    || (entry.base !== undefined && !validateCell(entry.base))
    || (entry.rules !== undefined && (!Array.isArray(entry.rules) || !entry.rules.every(rule => record(rule)
      && typeof rule.id === 'string' && !!rule.id && typeof rule.when === 'string' && validateCell(rule.appearance))
    || new Set(entry.rules.map(rule => rule.id)).size !== entry.rules.length)))))) {
    throw new TypeError('Некорректное оформление колонок Timeline.')
  }
  for (const entry of Object.values(value)) {
    if (!record(entry) || entry.cellRecipe === undefined) {
      continue
    }
    if (!record(entry.cellRecipe) || typeof entry.cellRecipe.enabled !== 'boolean') {
      throw new TypeError('Некорректный макет ячейки Timeline.')
    }
    validateTimelineRecipeLayout(entry.cellRecipe.layout, { cell: true })
    validateTimelineRecipeTooltips(entry.cellRecipe.layout)
  }
  return value as TimelineGroupAppearance
}

export function timelineGroupAppearanceExpressions(appearance: TimelineGroupAppearance): string[] {
  const expressions = new Set<string>()
  function block(item: TimelineGroupCellBlock | undefined) {
    if (!item) {
      return
    }
    if (item.when?.trim()) {
      expressions.add(item.when)
    }
    values([item.value, item.color, item.size, item.weight])
    item.children?.forEach(block)
  }
  function values(items: readonly unknown[]) {
    for (const item of items) {
      if (record(item) && typeof item.expression === 'string') {
        expressions.add(item.expression)
      }
    }
  }
  function cell(item: TimelineGroupCellAppearance | undefined) {
    if (!item) {
      return
    }
    values([item.color, item.background, item.fontFamily, item.fontSize, item.fontWeight, item.padding])
    block(item.indicator)
    block(item.layout)
  }
  for (const entry of Object.values(appearance)) {
    if (!entry) {
      continue
    }
    cell(entry.base)
    for (const rule of entry.rules ?? []) {
      if (rule.when.trim()) {
        expressions.add(rule.when)
      }
      cell(rule.appearance)
    }
  }
  return [...expressions]
}

export function timelineGroupCellRecipeExpressions(appearance: TimelineGroupAppearance): string[] {
  const expressions = Object.values(appearance).flatMap(entry =>
    entry && entry.cellRecipe ? timelineRecipeExpressions(entry.cellRecipe.layout) : [])
  return [...new Set(expressions)]
}

export function timelineGroupCellTooltipExpressions(appearance: TimelineGroupAppearance): string[] {
  return [...new Set(Object.values(appearance).flatMap(entry =>
    entry && entry.cellRecipe ? timelineRecipeTooltipExpressions(entry.cellRecipe.layout) : []))]
}

function outline(value: unknown): boolean {
  return value === undefined || (fields(value, ['color'], ['width', 'radius'])
    && (value.dash === undefined || (Array.isArray(value.dash) && value.dash.length === 2
      && value.dash.every(length => typeof length === 'number' && Number.isFinite(length) && length > 0))))
}

export function readTimelineAppearanceSelection(value: unknown): false | TimelineAppearanceSelection {
  if (value === false) {
    return false
  }
  if (!fields(value, ['color'], ['width', 'offset', 'minVisibleWidth'])
    || (value.radius !== undefined && value.radius !== 'auto'
      && (typeof value.radius !== 'number' || !Number.isFinite(value.radius) || value.radius < 0))) {
    throw new TypeError('Некорректный контур выбранной задачи Timeline.')
  }
  return value
}

function validDragHandle(value: unknown): boolean {
  if (!record(value)) {
    return false
  }
  if (value.type === 'lines') {
    return value.color === undefined || typeof value.color === 'string'
  }
  if (value.type === 'asset') {
    return typeof value.value === 'string'
  }
  if (value.type !== 'lucide' || typeof value.name !== 'string'
    || (value.color !== undefined && typeof value.color !== 'string')
    || !Array.isArray(value.shapes) || !value.shapes.length || value.shapes.length > 64
    || !value.shapes.every(shape => record(shape) && record(shape.attrs))) {
    return false
  }
  timelineRecipeIconSvg(value.shapes as TimelineRecipeIconShape[])
  return true
}

function validDragAppearanceSet(value: unknown): boolean {
  if (!record(value) || !record(value.cursors) || !record(value.handles)) {
    return false
  }
  const { cursors, handles } = value
  return ['moveGroup', 'moveTime', 'resizeStart', 'resizeEnd'].every(action => timelineDragCursors.includes(cursors[action] as TimelineDragCursor))
    && validDragHandle(handles.resizeStart) && validDragHandle(handles.resizeEnd)
}

function validDragAppearance(value: unknown): boolean {
  if (!record(value) || !validDragAppearanceSet(value.base)) {
    return false
  }
  const { rules } = value
  return rules === undefined || (Array.isArray(rules)
    && rules.every(rule => record(rule) && typeof rule.id === 'string' && rule.id.trim()
      && typeof rule.when === 'string' && validDragAppearanceSet(rule.appearance))
    && new Set(rules.map(rule => rule.id)).size === rules.length)
}

export function readTimelineInteractionAppearance(value: unknown): TimelineInteractionAppearance {
  if (!record(value)) {
    throw new TypeError('Некорректное оформление взаимодействий Timeline.')
  }
  const { groupHover, selection, selectionByTarget, taskHover, dragPreview, dragShadow, dragOrigin, dragAppearance } = value
  if (selection !== undefined) {
    readTimelineAppearanceSelection(selection)
  }
  if (selectionByTarget !== undefined) {
    if (!record(selectionByTarget) || !Object.keys(selectionByTarget).every(isTimelineRecipeTarget)) {
      throw new TypeError('Некорректные категории выделения Timeline.')
    }
    for (const style of Object.values(selectionByTarget)) {
      if (style !== undefined) {
        readTimelineAppearanceSelection(style)
      }
    }
  }
  if (!choices(dragPreview, ['shadow', 'task']) || (dragAppearance !== undefined && !validDragAppearance(dragAppearance))
    || (taskHover !== false && !outline(taskHover)) || (dragOrigin !== false && !outline(dragOrigin))
    || (groupHover !== undefined && groupHover !== false && (!fields(groupHover, ['fill', 'color'], ['opacity'])
      || Number(groupHover.opacity ?? 0) > 1 || !choices(groupHover.source, ['labels', 'tasks', 'row'])
      || !choices(groupHover.target, ['labels', 'chart', 'row']) || !outline(groupHover.outline)))
    || (dragShadow !== undefined && dragShadow !== false && (!fields(dragShadow, ['fill'], ['opacity', 'radius'])
      || Number(dragShadow.opacity ?? 0) > 1 || (dragShadow.outline !== false && !outline(dragShadow.outline))))) {
    throw new TypeError('Некорректное оформление взаимодействий Timeline.')
  }
  return value
}

export function mergeTimelineInteractionAppearance(inherited?: TimelineInteractionAppearance, local?: TimelineInteractionAppearance): TimelineInteractionAppearance {
  return {
    ...inherited,
    ...local,
    ...(inherited?.selectionByTarget && local?.selectionByTarget
      ? { selectionByTarget: { ...inherited.selectionByTarget, ...local.selectionByTarget } }
      : {}),
  }
}
