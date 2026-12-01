import type { TimelineRecipeLayout } from './timeline-task-recipe'
import { timelineRecipeExpressions, validateTimelineRecipeLayout } from './timeline-task-recipe'

export interface TimelineGroupingRow {
  mode: 'columns' | 'full-width'
  background?: string
  layout?: TimelineRecipeLayout
}

export type TimelineGroupingLevel = ({ field: string } | { expression: string }) & { row?: TimelineGroupingRow }
export type TimelineGroupingValue = string | number | boolean | null

export interface TimelineGroupingSettings {
  mode: 'data' | 'levels'
  levels?: TimelineGroupingLevel[]
  defaultExpanded?: boolean
  disclosureColumnId?: string | null
}

export const TIMELINE_GROUPING_ID_PREFIX = 'endge:group:'

export function timelineGroupingGroupId(path: readonly TimelineGroupingValue[]): string {
  return TIMELINE_GROUPING_ID_PREFIX + JSON.stringify(path)
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function readTimelineGroupingSettings(value: unknown): TimelineGroupingSettings {
  if (!record(value) || (value.mode !== 'data' && value.mode !== 'levels')
    || (value.defaultExpanded !== undefined && typeof value.defaultExpanded !== 'boolean')
    || (value.disclosureColumnId != null && (typeof value.disclosureColumnId !== 'string' || !value.disclosureColumnId.trim()))
    || (value.levels !== undefined && (!Array.isArray(value.levels) || !value.levels.every(level => record(level)
      && ((typeof level.field === 'string' && level.expression === undefined)
        || (typeof level.expression === 'string' && level.field === undefined)))))) {
    throw new TypeError('Некорректная группировка строк Timeline.')
  }
  const settings = value as unknown as TimelineGroupingSettings
  for (const { row } of settings.levels ?? []) {
    if (row === undefined) {
      continue
    }
    if (!record(row) || (row.mode !== 'columns' && row.mode !== 'full-width')
      || (row.background !== undefined && typeof row.background !== 'string')) {
      throw new TypeError('Некорректное оформление строки группировки Timeline.')
    }
    if (row.layout !== undefined) {
      validateTimelineRecipeLayout(row.layout, { cell: true })
    }
  }
  return settings
}

export function timelineGroupingExpressions(settings: TimelineGroupingSettings): string[] {
  return settings.mode === 'levels' ? [...new Set((settings.levels ?? []).flatMap(level => 'expression' in level && level.expression.trim() ? [level.expression] : []))] : []
}

export function timelineGroupingRowExpressions(settings: TimelineGroupingSettings): string[] {
  if (settings.mode !== 'levels') {
    return []
  }
  return [...new Set(settings.levels?.flatMap(({ row }) =>
    row?.mode === 'full-width' && row.layout ? timelineRecipeExpressions(row.layout) : []) ?? [])]
}
