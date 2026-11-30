export type TimelineGroupingLevel = { field: string } | { expression: string }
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
  return value as unknown as TimelineGroupingSettings
}

export function timelineGroupingExpressions(settings: TimelineGroupingSettings): string[] {
  return settings.mode === 'levels' ? [...new Set((settings.levels ?? []).flatMap(level => 'expression' in level && level.expression.trim() ? [level.expression] : []))] : []
}
