import type { ProgramMetadataMap } from '@/features/core/modules/program/domain/types/program-metadata.types'
import type { TypeSourceExpression } from '@/features/core/modules/source/domain/types/type-source.types'

// Identity Type Registry для контрактов полей Query и Filter.
export type SourceFieldType
  = | 'String'
    | 'Number'
    | 'Boolean'
    | 'Date'
    | 'Time'
    | 'DateTime'
    | 'Object'
    | 'Any'
    | (string & {})

// Источник безопасного чтения значения внутри source expression.
export type SourceExpressionReadKind
  = | 'env'
    | 'prop'
    | 'value'
    | 'row'
    | 'response'
    | 'graphql-errors'
    | 'store'
    | 'current'
    | 'scope'
    | 'composition-output'
    | 'composition-outputs'
    | 'composition-data'
    | 'composition-store'
    | 'composition-filter-fields'
    | 'composition-runtime-metadata'
    | 'metadata'
    | 'computation-output'
    | 'update-input'
    | 'update-item'
    | 'update-parent'
    | 'update-data'
    | 'update-meta'
    | 'update-has-data'
    | 'update-has-meta'

// Whitelist операций статического expression IR.
export type SourceExpressionOperation
  = | 'merge'
    | 'compact'
    | 'get'
    | 'get-or'
    | 'has'
    | 'default-to'
    | 'pick'
    | 'omit'
    | 'defaults'
    | 'keys'
    | 'values'
    | 'entries'
    | 'map'
    | 'where'
    | 'reject'
    | 'find'
    | 'some'
    | 'every'
    | 'flat-map'
    | 'flatten'
    | 'uniq'
    | 'uniq-by'
    | 'concat'
    | 'take'
    | 'drop'
    | 'sort-by'
    | 'group-by'
    | 'key-by'
    | 'size'
    | 'sum'
    | 'sum-by'
    | 'min'
    | 'max'
    | 'min-by'
    | 'max-by'
    | 'trim'
    | 'lower-case'
    | 'upper-case'
    | 'split'
    | 'join'
    | 'match'
    | 'eq'
    | 'ne'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'includes'
    | 'or'
    | 'when'
    | 'not'
    | 'is-nil'
    | 'is-empty'
    | 'and'
    | 'between'
    | 'in-list'
    | 'in-array'
    | 'relative-date'
    | 'relative-date-time'
    | 'left-join'
    | 'full-join'
    | 'join-by'
    | 'join-by-any'
    | 'join-coalesce'
    | 'lookup-one'
    | 'lookup-many'
    | 'enrich'
    | 'coalesce'
    | 'choose'
    | 'lookup-value'
    | 'to-string'
    | 'to-number'
    | 'to-boolean'
    | 'type-of'
    | 'is-string'
    | 'is-number'
    | 'is-boolean'
    | 'is-array'
    | 'is-object'
    | 'is-date-time'
    | 'is-duration'
    | 'add'
    | 'subtract'
    | 'multiply'
    | 'divide'
    | 'modulo'
    | 'abs'
    | 'negate'
    | 'round'
    | 'floor'
    | 'ceil'
    | 'clamp'
    | 'average'
    | 'average-by'
    | 'starts-with'
    | 'ends-with'
    | 'replace'
    | 'replace-all'
    | 'slice'
    | 'pad-start'
    | 'pad-end'
    | 'normalize-whitespace'
    | 'set'
    | 'unset'
    | 'rename'
    | 'get-key'
    | 'from-entries'
    | 'first'
    | 'last'
    | 'at'
    | 'reverse'
    | 'sort-by-desc'
    | 'order-by'
    | 'chunk'
    | 'union'
    | 'intersection'
    | 'difference'
    | 'count-by'
    | 'date-time'
    | 'duration'
    | 'date-time-add'
    | 'date-time-subtract'
    | 'date-time-difference'
    | 'date-time-start-of'
    | 'date-time-end-of'
    | 'date-time-part'
    | 'duration-add'
    | 'duration-subtract'
    | 'duration-total'
    | 'contains-all'
    | 'contains-any'

// Безопасное runtime-выражение, полученное из source callback.
//
// IR не содержит исполняемого JavaScript и вычисляется только штатным evaluator-ом.
export type SourceExpressionIR
  = | { type: 'literal', value: unknown }
    | { type: 'object', properties: Record<string, SourceExpressionIR> }
    | { type: 'array', items: SourceExpressionIR[] }
    | { type: 'read', source: SourceExpressionReadKind, path: string, parameters?: string[] }
    | {
      type: 'transform'
      transform: 'data-view' | 'converter'
      identity: string
      input: SourceExpressionIR
      options?: SourceExpressionIR
    }
    | {
      type: 'operation'
      operation: SourceExpressionOperation
      arguments: SourceExpressionIR[]
    }

// Статический вариант выбора source-field.
export interface SourceFieldOption {
  value: string | number | boolean
  label?: string
}

// Ссылка source-field на доменный vocab.
export interface SourceFieldVocab {
  identity: string
  valuePath: string
  labelPath: string
}

// Общий compiled field contract для Filter и Query props.
export interface SourceFieldDefinition {
  key: string
  type: SourceFieldType
  // Точный inline-контракт для objectOf/recordOf; type сохраняет coarse runtime identity.
  typeExpression?: TypeSourceExpression
  // field(contextSwitch({...})): все ветки типа (default первым) для проверки ссылок и зависимостей;
  // type/typeExpression содержат ветку, выбранную по фасетам сборки.
  typeVariants?: TypeSourceExpression[]
  optional: boolean
  array: boolean
  defaultValue?: SourceExpressionIR
  options?: SourceFieldOption[]
  vocab?: SourceFieldVocab
  // Статическая presentation metadata поля, не влияющая на Filter state.
  metadata?: ProgramMetadataMap
}

// Default value prop, вычисляемый через output внешнего или локального Filter.
export type SourceFieldDefaultSource
  = | { kind: 'filter', identity: string, output: string }
    | { kind: 'inline-filter', source: string, output: string }
    | {
      kind: 'local-filter'
      ref: { entityType: 'filter', id: string | number, identity: string }
      output: string
    }

// Query prop на базе общего field contract.
export interface QueryProgramProp extends SourceFieldDefinition {
  // Доступен только на время run(), без привязки к графу и сохранения в снимках.
  file?: true
  defaultSource?: SourceFieldDefaultSource
}

// Контекст вычисления безопасного source expression.
export interface SourceExpressionContext {
  // Разрешает чтение env(name), не предоставляя workspace вычислителю.
  environment?: (name: string) => unknown
  props?: Record<string, unknown>
  values?: Record<string, unknown>
  row?: unknown
  response?: unknown
  // Полные GraphQL errors ответа для reader errors(path?) в выходах GraphQL Query.
  graphQLErrors?: readonly unknown[]
  stores?: Record<string, unknown>
  current?: unknown
  scope?: unknown
  read?: (expression: Extract<SourceExpressionIR, { type: 'read' }>) => unknown
  transform?: (expression: Extract<SourceExpressionIR, { type: 'transform' }>, input: unknown, options: unknown) => unknown
  onWarning?: (warning: SourceExpressionWarning) => void
}

// Публичное имя общего декларативного value DSL.
export type ValueExpressionIR = SourceExpressionIR
export type ValueExpressionContext = SourceExpressionContext

// Runtime warning безопасного expression evaluator.
export interface SourceExpressionWarning {
  code: string
  message: string
  data?: unknown
}
