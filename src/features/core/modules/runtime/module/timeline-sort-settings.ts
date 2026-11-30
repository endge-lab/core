import { compileComponentSFCExpression } from '@/features/core/modules/compiler/services/component-sfc/component-sfc-expression'

export interface TimelineSortKey {
  expression: string
  direction?: 'asc' | 'desc' | 'selected'
  nulls?: 'first' | 'last'
}

export type TimelineFilterOperator = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'empty' | 'not-empty'
export type TimelineFilterRule = { expression: string } | {
  field: string
  operator: TimelineFilterOperator
  value?: string | number | boolean | null
}

export interface TimelineFilterSettings {
  match: 'all' | 'any'
  rules: TimelineFilterRule[]
}

export interface TimelineColumnSortVariant {
  id: string
  label: string
  icon?: string
  defaultDirection?: 'asc' | 'desc'
  keys: TimelineSortKey[]
}

export interface TimelineColumnSortSettings {
  controls: 'button' | 'menu' | 'buttons' | 'custom'
  renderer?: string
  variants: TimelineColumnSortVariant[]
}

export interface TimelineSortSettings {
  groupOrder?: TimelineSortKey[] | null
  taskOrder?: TimelineSortKey[] | null
  groupFilter?: TimelineFilterSettings | null
  taskFilter?: TimelineFilterSettings | null
  columns?: Record<string, TimelineColumnSortSettings | null>
}

export const TIMELINE_FILTER_OPERATORS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not-empty'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkExpression(value: unknown): void {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError('Timeline rule requires an expression.')
  }
  const { diagnostics } = compileComponentSFCExpression(value)
  const invalid = diagnostics.find(item => item.severity === 'error')
  if (invalid) {
    throw new TypeError(invalid.message)
  }
}

function checkKeys(keys: unknown): void {
  if (!Array.isArray(keys)) {
    throw new TypeError('Timeline sort keys must be an array.')
  }
  for (const key of keys) {
    if (!isRecord(key)
      || (key.direction !== undefined && !['asc', 'desc', 'selected'].includes(String(key.direction)))
      || (key.nulls !== undefined && key.nulls !== 'first' && key.nulls !== 'last')) {
      throw new TypeError('Invalid Timeline sort key.')
    }
    checkExpression(key.expression)
  }
}

function checkFilter(filter: unknown): void {
  if (!isRecord(filter) || (filter.match !== 'all' && filter.match !== 'any') || !Array.isArray(filter.rules)) {
    throw new TypeError('Invalid Timeline filter.')
  }
  for (const rule of filter.rules) {
    if (!isRecord(rule)) {
      throw new TypeError('Invalid Timeline filter condition.')
    }
    if (Object.hasOwn(rule, 'expression')) {
      checkExpression(rule.expression)
      continue
    }
    checkExpression(rule.field)
    if (!(TIMELINE_FILTER_OPERATORS as readonly unknown[]).includes(rule.operator)
      || (rule.value != null && !['string', 'number', 'boolean'].includes(typeof rule.value))) {
      throw new TypeError('Invalid Timeline filter operator or value.')
    }
  }
}

export function readTimelineSortSettings(value: unknown): TimelineSortSettings {
  if (!isRecord(value)) {
    throw new TypeError('Timeline sort settings must be an object.')
  }
  for (const keys of [value.groupOrder, value.taskOrder]) {
    if (keys != null) {
      checkKeys(keys)
    }
  }
  for (const filter of [value.groupFilter, value.taskFilter]) {
    if (filter != null) {
      checkFilter(filter)
    }
  }
  if (value.columns !== undefined) {
    if (!isRecord(value.columns)) {
      throw new TypeError('Invalid Timeline column sort settings.')
    }
    for (const [id, column] of Object.entries(value.columns)) {
      if (column === null) {
        continue
      }
      if (!id.trim() || !isRecord(column) || !['button', 'menu', 'buttons', 'custom'].includes(String(column.controls))
        || !Array.isArray(column.variants)
        || (column.renderer !== undefined && typeof column.renderer !== 'string')) {
        throw new TypeError(`Invalid Timeline sort settings for column "${id}".`)
      }
      const ids = new Set<string>()
      for (const variant of column.variants) {
        if (!isRecord(variant) || typeof variant.id !== 'string' || !variant.id.trim() || ids.has(variant.id)
          || typeof variant.label !== 'string' || !variant.label.trim()
          || (variant.icon !== undefined && typeof variant.icon !== 'string')
          || (variant.defaultDirection !== undefined && variant.defaultDirection !== 'asc' && variant.defaultDirection !== 'desc')) {
          throw new TypeError(`Invalid or duplicate Timeline sort variant in column "${id}".`)
        }
        checkKeys(variant.keys)
        if (!(variant.keys as unknown[]).length) {
          throw new TypeError(`Timeline sort variant "${variant.id}" has no keys.`)
        }
        ids.add(variant.id)
      }
    }
  }
  return value as TimelineSortSettings
}

export function mergeTimelineSortSettings(inherited?: TimelineSortSettings, local?: TimelineSortSettings): TimelineSortSettings {
  return {
    ...inherited,
    ...local,
    ...((inherited?.columns || local?.columns) ? { columns: { ...inherited?.columns, ...local?.columns } } : {}),
  }
}
