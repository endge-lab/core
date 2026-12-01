import type { Node } from '@babel/types'
import type { EndgeRuntimeContextSnapshot } from '@/features/core/modules/context/domain/context-persistence.types'
import type { TimelineTooltipArea } from '@/features/core/modules/domain/component/timeline-tooltips'
import type { RComponentDiagnostic } from '@/features/core/modules/domain/types/component/component-core.types'

import type {
  RComponentSFC_IR_DataMetaRead,
  RComponentSFC_IR_Read,
  RComponentSFC_IR_Value,
  RComponentSFC_IR_VocabRead,
} from '@/features/core/modules/domain/types/component/sfc/ir.types'
import type { EndgeConfigurationSchemaEntry } from '@/features/core/modules/source/domain/types/configuration-source.types'
import { parseExpression } from '@babel/parser'
import { TIMELINE_TOOLTIP_AREAS } from '@/features/core/modules/domain/component/timeline-tooltips'
import { lowerComponentSFCExpression } from './component-sfc-expression-ir'

const SFC_PLATFORM_LOCALS = new Set(['$table', '$row', '$column', '$cell'])
const SFC_TABLE_LOCALS = new Set(['row', 'rowId', 'rowIndex', 'columnKey', 'columnMeta', 'value'])

// Контекст анализа выражения SFC template/script.
export interface ComponentSFCExpressionContext {
  // Имена props, доступные выражению.
  props?: Iterable<string>

  // Имена локальных bindings, доступные выражению.
  locals?: Iterable<string>

  // Путь source для diagnostics.
  sourcePath?: string
}

// Результат компиляции expression в renderer-neutral IR value.
export interface ComponentSFCExpressionCompileResult {
  // Нормализованное значение IR.
  value: RComponentSFC_IR_Value

  // Diagnostics, найденные при анализе expression.
  diagnostics: RComponentDiagnostic[]
}

export type ComponentSFCExpressionCompletionScope = 'table-row-menu' | 'table-column-menu' | 'timeline-recipe' | 'timeline-column' | 'timeline-title' | 'timeline-marker' | 'timeline-tooltip'

export interface ComponentSFCExpressionCompletionRequest {
  source: string
  cursor: number
  scope: ComponentSFCExpressionCompletionScope
  context?: Readonly<EndgeRuntimeContextSnapshot> | Record<string, unknown>
  configurations?: Iterable<EndgeConfigurationSchemaEntry>
  bindings?: Readonly<Record<string, unknown>>
}

export interface ComponentSFCExpressionCompletion {
  label: string
  insertText: string
  kind: 'variable' | 'property' | 'configuration' | 'value'
  detail: string
  documentation?: string
  replace: {
    start: number
    end: number
  }
}

interface ExpressionCompletionCandidate {
  label: string
  kind: ComponentSFCExpressionCompletion['kind']
  detail: string
  documentation?: string
}

const TABLE_ROW_MENU_EXPRESSION_ROOTS: readonly ExpressionCompletionCandidate[] = [
  { label: '$row', kind: 'variable', detail: 'Строка таблицы: id, index и data' },
  { label: '$cell', kind: 'variable', detail: 'Текущая ячейка: value' },
  { label: '$column', kind: 'variable', detail: 'Колонка: key, index, title и metadata' },
  { label: '$table', kind: 'variable', detail: 'Таблица и её runtime state' },
  { label: '$context', kind: 'variable', detail: 'Read-only Endge runtime context' },
  { label: '$data', kind: 'variable', detail: 'Read-only API метаданных входных данных' },
  { label: 'props', kind: 'variable', detail: 'Входные параметры Component SFC' },
  { label: 'row', kind: 'variable', detail: 'Исходные данные строки' },
  { label: 'rowId', kind: 'variable', detail: 'Identity текущей строки' },
  { label: 'rowIndex', kind: 'variable', detail: 'Индекс текущей строки' },
  { label: 'columnKey', kind: 'variable', detail: 'Key текущей колонки' },
  { label: 'columnMeta', kind: 'variable', detail: 'Metadata текущей колонки' },
  { label: 'value', kind: 'variable', detail: 'Значение текущей ячейки' },
]

const TABLE_COLUMN_MENU_EXPRESSION_ROOTS: readonly ExpressionCompletionCandidate[] = [
  { label: '$table', kind: 'variable', detail: 'Таблица и её runtime state' },
  { label: '$context', kind: 'variable', detail: 'Read-only Endge runtime context' },
  { label: '$data', kind: 'variable', detail: 'Read-only API метаданных входных данных' },
  { label: 'props', kind: 'variable', detail: 'Входные параметры Component SFC' },
]

const TIMELINE_RECIPE_EXPRESSION_ROOTS: readonly ExpressionCompletionCandidate[] = [
  { label: '$task', kind: 'variable', detail: 'Текущая задача на диаграмме' },
  { label: '$group', kind: 'variable', detail: 'Группа текущей задачи' },
  { label: '$context', kind: 'variable', detail: 'Контекст пользователя, рабочего пространства и конфигурации' },
  { label: '$data', kind: 'variable', detail: 'Метаданные входных данных' },
  { label: 'props', kind: 'variable', detail: 'Входные параметры компонента' },
]

const TIMELINE_RECIPE_MEMBER_DETAILS: Readonly<Record<string, string>> = {
  '$task.id': 'Идентификатор задачи',
  '$task.kind': 'Тип задачи',
  '$task.title': 'Название задачи',
  '$task.groupId': 'Идентификатор группы задачи',
  '$task.startTime': 'Начало задачи в миллисекундах',
  '$task.endTime': 'Конец задачи в миллисекундах',
  '$task.workStartTime': 'Начало рабочего участка в миллисекундах',
  '$task.workEndTime': 'Конец рабочего участка в миллисекундах',
  '$task.delayMs': 'Длительность задержки в миллисекундах',
  '$task.takeoffDurationMinutes': 'Длительность взлёта в минутах',
  '$task.landingDurationMinutes': 'Длительность посадки в минутах',
  '$group.id': 'Идентификатор группы',
  '$group.title': 'Название группы',
}

const TIMELINE_TIME_MEMBER_DETAILS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  '$timeline.time': {
    now: 'Текущее время в миллисекундах Unix',
    timezone: 'Часовой пояс диаграммы',
    today: 'Сегодня в часовом поясе диаграммы',
    yesterday: 'Вчера в часовом поясе диаграммы',
    tomorrow: 'Завтра в часовом поясе диаграммы',
  },
  '$timeline.time.today': { start: 'Начало текущего дня в миллисекундах Unix' },
  '$timeline.time.yesterday': { start: 'Начало предыдущего дня в миллисекундах Unix' },
  '$timeline.time.tomorrow': { start: 'Начало следующего дня в миллисекундах Unix' },
}

const TIMELINE_MARKER_MEMBER_DETAILS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  '$timeline': {
    selection: 'Текущее выделение задач на этой диаграмме',
    drag: 'Текущее перетаскивание задачи или null',
  },
  '$timeline.selection': {
    task: 'Данные задачи, если выделена ровно одна задача, иначе null',
    taskIds: 'Идентификаторы всех выделенных задач',
  },
  '$timeline.drag': {
    task: 'Исходные данные перемещаемой задачи',
    targetGroupId: 'Идентификатор предполагаемой группы или null',
    startTime: 'Предполагаемое начало задачи в миллисекундах Unix',
    endTime: 'Предполагаемый конец задачи в миллисекундах Unix',
    startLabel: 'Предполагаемое начало в часовом поясе диаграммы',
    endLabel: 'Предполагаемый конец в часовом поясе диаграммы',
    mode: 'Вид жеста: full, start-time или end-time',
  },
}

const TIMELINE_POINTER_MEMBER_DETAILS = {
  area: 'Область под курсором',
  x: 'Горизонтальная координата в пикселях',
  y: 'Вертикальная координата в пикселях',
  time: 'Время под курсором в миллисекундах Unix',
  taskId: 'ID задачи под курсором',
  recipeId: 'ID показанного рецепта',
  variantId: 'ID показанного варианта макета',
  blockId: 'Пользовательский ID блока под курсором',
  groupId: 'ID группы под курсором',
  columnId: 'ID колонки под курсором',
  pointId: 'ID точки под курсором',
  linkId: 'ID связи под курсором',
  taskZone: 'Край начала, середина или край конца балки',
  dragAction: 'Доступное действие перетаскивания',
}

const TIMELINE_POINTER_AREA_DETAILS: Readonly<Record<TimelineTooltipArea, string>> = {
  'task': 'Балка задачи, в том числе неназначенной',
  'task-group': 'Сводная балка группы задач',
  'background': 'Фоновый интервал',
  'group': 'Ячейка в колонке групп',
  'group-header': 'Заголовок колонки групп',
  'time-scale': 'Шкала времени',
  'chart': 'Свободное место основной диаграммы',
  'ungrouped': 'Свободное место панели неназначенных задач',
  'point': 'Точка на диаграмме',
  'link': 'Связь на диаграмме',
  'scrollbar': 'Полоса прокрутки',
}

const RUNTIME_CONTEXT_DETAILS: Readonly<Record<string, string>> = {
  workspace: 'Идентификатор рабочего пространства',
  facets: 'Выбранные фасеты',
  user: 'Идентификатор пользователя',
  locale: 'Язык интерфейса',
  theme: 'Цветовая тема',
  timezone: 'Часовой пояс пользователя',
  config: 'Действующая конфигурация рабочего пространства',
  input: 'Текущее состояние ввода',
}

const STATIC_MEMBER_CANDIDATES: Readonly<Record<string, readonly ExpressionCompletionCandidate[]>> = {
  '$data': [
    {
      label: 'metaOf',
      kind: 'property',
      detail: 'Meta-plane для prop, строки или поля строки',
      documentation: '$data.metaOf(reference[, namespace]) реактивно читает метаданные DataPath, связанного с prop, текущей строкой или её полем.',
    },
  ],
  '$row': [
    { label: 'id', kind: 'property', detail: 'Identity строки' },
    { label: 'index', kind: 'property', detail: 'Индекс строки' },
    { label: 'data', kind: 'property', detail: 'Исходные данные строки' },
  ],
  '$cell': [
    { label: 'value', kind: 'property', detail: 'Значение ячейки' },
  ],
  '$column': [
    { label: 'key', kind: 'property', detail: 'Key колонки' },
    { label: 'index', kind: 'property', detail: 'Индекс колонки' },
    { label: 'title', kind: 'property', detail: 'Заголовок колонки' },
    { label: 'metadata', kind: 'property', detail: 'Metadata колонки' },
  ],
  '$table': [
    { label: 'id', kind: 'property', detail: 'Identity таблицы' },
    { label: 'runtimeId', kind: 'property', detail: 'Runtime identity таблицы' },
    { label: 'state', kind: 'property', detail: 'Runtime state таблицы' },
  ],
  '$table.state': [
    { label: 'selectedRowIds', kind: 'property', detail: 'Identity выбранных строк' },
  ],
}

// Возвращает renderer-neutral подсказки для SFC expression в точной lexical
// области. UI отвечает только за отображение и применение replacement range.
export function resolveComponentSFCExpressionCompletions(
  request: ComponentSFCExpressionCompletionRequest,
): ComponentSFCExpressionCompletion[] {
  const source = String(request.source ?? '')
  const cursor = Math.max(0, Math.min(source.length, Number(request.cursor) || 0))
  const quoted = findExpressionQuote(source, cursor)
  if (request.scope === 'timeline-tooltip') {
    const areas = completeTimelinePointerArea(source, cursor, quoted)
    if (areas) {
      return areas
    }
  }
  if (quoted) {
    return []
  }

  const before = source.slice(0, cursor)
  const token = before.match(/[$A-Z_][\w$]*(?:\??\.[\w$]*)*$/i)?.[0] ?? ''
  const timeline = request.scope.startsWith('timeline-')
  if (!token && (!timeline || /[\w$"'`\])}]\s*$/.test(before))) {
    return []
  }
  const replacementEnd = cursor + (source.slice(cursor).match(/^[\w$]*/)?.[0].length ?? 0)
  const roots = expressionRoots(request)
  const memberSeparator = token.lastIndexOf('.')
  if (memberSeparator < 0) {
    if (!timeline && !token.startsWith('$')) {
      return []
    }
    return filterExpressionCompletionCandidates(roots, token, cursor - token.length, replacementEnd)
  }

  const parentPath = token.slice(0, memberSeparator).replace(/\?(?=\.|$)/g, '')
  const root = parentPath.split('.')[0] ?? ''
  const prefix = token.slice(memberSeparator + 1)
  // Accept the familiar short names while inserting the actual SFC locals.
  const alias = timeline && !Object.hasOwn(request.bindings ?? {}, root)
    && (root === 'task' || root === 'group' || root === 'timeline')
    ? `$${parentPath}`
    : undefined
  const path = alias ?? parentPath
  if (!roots.some(candidate => candidate.label === path.split('.')[0])) {
    return []
  }

  const candidates = resolveMemberCompletionCandidates(path, request)
  const suggestions = filterExpressionCompletionCandidates(candidates, prefix, cursor - prefix.length, replacementEnd)
  return alias
    ? suggestions.map(suggestion => ({
        ...suggestion,
        insertText: `${path}.${suggestion.insertText}`,
        replace: { start: cursor - token.length, end: replacementEnd },
      }))
    : suggestions
}

function completeTimelinePointerArea(
  source: string,
  cursor: number,
  quoted: ExpressionQuote | undefined,
): ComponentSFCExpressionCompletion[] | undefined {
  const comparison = source.slice(0, quoted?.start ?? cursor)
  if (!/(?<![\w$.])\$timeline\??\.pointer\??\.area\s*(?:={2,3}|!={1,2})\s*$/.test(comparison)) {
    return undefined
  }

  const after = source.slice(cursor)
  if (quoted?.character === '`' || (!quoted && !/^\s*(?:[)\]},?:]|&&|\|\||$)/.test(after))) {
    return []
  }

  const start = quoted ? quoted.start + 1 : cursor
  const prefix = source.slice(start, cursor).toLowerCase()
  const end = cursor + (quoted ? (/^[a-z-]*/i.exec(after)?.[0].length ?? 0) : 0)
  const closingQuote = quoted?.character ?? '\''
  const replaceEnd = quoted && source[end] === closingQuote ? end + 1 : end
  return TIMELINE_TOOLTIP_AREAS
    .filter(area => area.startsWith(prefix))
    .map(area => ({
      label: area,
      insertText: `${quoted ? '' : closingQuote}${area}${closingQuote}`,
      kind: 'value',
      detail: TIMELINE_POINTER_AREA_DETAILS[area],
      replace: { start, end: replaceEnd },
    }))
}

function expressionRoots(request: ComponentSFCExpressionCompletionRequest): readonly ExpressionCompletionCandidate[] {
  if (request.scope === 'table-row-menu') {
    return TABLE_ROW_MENU_EXPRESSION_ROOTS
  }
  if (request.scope === 'table-column-menu') {
    return TABLE_COLUMN_MENU_EXPRESSION_ROOTS
  }
  const scopedRoots = TIMELINE_RECIPE_EXPRESSION_ROOTS.filter(candidate =>
    (candidate.label !== '$task' || request.scope === 'timeline-recipe' || request.scope === 'timeline-tooltip')
    && (candidate.label !== '$group' || request.scope === 'timeline-recipe' || request.scope === 'timeline-column' || request.scope === 'timeline-tooltip'))
  const reserved = new Set([...TIMELINE_RECIPE_EXPRESSION_ROOTS.map(candidate => candidate.label), '$timeline'])
  const bindings = Object.keys(request.bindings ?? {}).filter(key => isExpressionIdentifier(key) && !reserved.has(key))
  return [
    { label: '$timeline', kind: 'variable' as const, detail: 'Время и состояние этой диаграммы' },
    ...scopedRoots,
    ...bindings.map((label): ExpressionCompletionCandidate => ({ label, kind: 'variable', detail: 'Переменная компонента' })),
  ]
}

function resolveMemberCompletionCandidates(
  parentPath: string,
  request: ComponentSFCExpressionCompletionRequest,
): ExpressionCompletionCandidate[] {
  const staticCandidates = STATIC_MEMBER_CANDIDATES[parentPath]
  if (staticCandidates) {
    if (parentPath === '$table.state' && request.scope !== 'table-row-menu') {
      return []
    }
    return [...staticCandidates]
  }

  if (parentPath !== '$context' && !parentPath.startsWith('$context.')) {
    if (!request.scope.startsWith('timeline-')) {
      return []
    }
    const timeMembers = TIMELINE_TIME_MEMBER_DETAILS[parentPath]
    if (timeMembers) {
      return Object.entries(timeMembers).map(([label, detail]) => ({ label, detail, kind: 'property' }))
    }
    if (parentPath === '$timeline') {
      const marker = request.scope === 'timeline-marker'
      const tooltip = request.scope === 'timeline-tooltip'
      return Object.entries({
        time: 'Время и календарные границы диаграммы',
        ...(marker ? TIMELINE_MARKER_MEMBER_DETAILS[parentPath] : {}),
        ...(tooltip
          ? {
              selection: TIMELINE_MARKER_MEMBER_DETAILS[parentPath]?.selection ?? '',
              pointer: 'Положение курсора на этой диаграмме',
            }
          : {}),
      }).map(([label, detail]) => ({ label, detail, kind: 'property' }))
    }
    const value = readExpressionMember(request.bindings, parentPath.split('.'))
    if (Array.isArray(value) || typeof value === 'string') {
      return [{ label: 'length', kind: 'property', detail: Array.isArray(value) ? 'Количество элементов' : 'Длина строки' }]
    }
    const tooltip = request.scope === 'timeline-tooltip' || Object.hasOwn(request.bindings ?? {}, '$timeline')
    const markerMembers = request.scope === 'timeline-marker' || tooltip ? TIMELINE_MARKER_MEMBER_DETAILS[parentPath] : undefined
    if (tooltip && parentPath === '$timeline.pointer') {
      return Object.entries(TIMELINE_POINTER_MEMBER_DETAILS).map(([label, detail]) => ({ label, detail, kind: 'property' }))
    }
    if (tooltip && parentPath === '$timeline.selection.taskIds') {
      return [
        { label: 'length', kind: 'property', detail: 'Количество выделенных задач' },
        { label: 'includes', kind: 'property', detail: 'Проверяет, есть ли ID среди выделенных задач' },
      ]
    }
    if (markerMembers) {
      return Object.entries(markerMembers).map(([label, detail]) => ({ label, detail, kind: 'property' }))
    }
    const markerTask = parentPath === '$timeline.selection.task' || parentPath === '$timeline.drag.task'
    const detail = parentPath.startsWith('$task') || markerTask
      ? 'Поле текущей задачи'
      : parentPath.startsWith('$group') ? 'Поле группы задачи' : 'Поле входных данных'
    const members = objectMemberCompletionCandidates(value, detail)
    if (request.scope === 'timeline-marker' && markerTask) {
      for (const label of ['id', 'kind', 'title', 'groupId', 'startTime', 'endTime']) {
        if (!members.some(member => member.label === label)) {
          members.push({ label, kind: 'property', detail })
        }
      }
    }
    return members.map(candidate => ({
      ...candidate,
      detail: TIMELINE_RECIPE_MEMBER_DETAILS[`${markerTask ? '$task' : parentPath}.${candidate.label}`] ?? candidate.detail,
    }))
  }
  const value = readExpressionMember(request.context, parentPath.split('.').slice(1))
  const timeline = request.scope.startsWith('timeline-')
  const runtimeCandidates = objectMemberCompletionCandidates(value, timeline ? 'Поле контекста' : 'Context property')
    .map(candidate => timeline && parentPath === '$context'
      ? { ...candidate, detail: RUNTIME_CONTEXT_DETAILS[candidate.label] ?? candidate.detail }
      : candidate)
  if (!parentPath.startsWith('$context.config')) {
    return runtimeCandidates
  }

  const configurations = [...(request.configurations ?? [])].filter(entry => entry.document)
  if (parentPath === '$context.config') {
    const byIdentity = new Map(configurations.map(entry => [entry.identity, entry]))
    return runtimeCandidates.map((candidate) => {
      const configuration = byIdentity.get(candidate.label)
      return configuration
        ? {
            ...candidate,
            kind: 'configuration',
            detail: configuration.displayName,
            ...(configuration.description ? { documentation: configuration.description } : {}),
          }
        : { ...candidate, detail: 'System configuration' }
    })
  }

  const identity = parentPath.slice('$context.config.'.length).split('.')[0] ?? ''
  const configuration = configurations.find(entry => entry.identity === identity)
  if (parentPath !== `$context.config.${identity}` || !configuration?.document) {
    return runtimeCandidates
  }
  const byKey = new Map(configuration.document.values.map(field => [field.key, field]))
  return runtimeCandidates.map((candidate) => {
    const field = byKey.get(candidate.label)
    if (!field) {
      return candidate
    }
    const type = field.type.kind === 'reference' ? field.type.identity : field.type.kind
    return {
      ...candidate,
      detail: `${field.label} · ${type}`,
      ...(field.description ? { documentation: field.description } : {}),
    }
  })
}

function readExpressionMember(value: unknown, path: string[]): unknown {
  return path.reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object' || !isExpressionIdentifier(segment) || !Object.hasOwn(current, segment)) {
      return undefined
    }
    return (current as Record<string, unknown>)[segment]
  }, value)
}

function objectMemberCompletionCandidates(value: unknown, detail: string): ExpressionCompletionCandidate[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return []
  }
  return Object.keys(value)
    .filter(isExpressionIdentifier)
    .map(label => ({ label, kind: 'property', detail }))
}

function filterExpressionCompletionCandidates(
  candidates: readonly ExpressionCompletionCandidate[],
  prefix: string,
  start: number,
  end: number,
): ComponentSFCExpressionCompletion[] {
  const normalizedPrefix = prefix.toLocaleLowerCase()
  return candidates
    .filter(candidate => candidate.label.toLocaleLowerCase().startsWith(normalizedPrefix))
    .map(candidate => ({
      ...candidate,
      insertText: candidate.label,
      replace: { start, end },
    }))
}

function isExpressionIdentifier(value: string): boolean {
  return value !== '__proto__' && value !== 'constructor' && value !== 'prototype' && /^[A-Z_$][\w$]*$/i.test(value)
}

interface ExpressionQuote {
  character: '\'' | '"' | '`'
  start: number
}

function findExpressionQuote(source: string, cursor: number): ExpressionQuote | undefined {
  let quote: ExpressionQuote | undefined
  const interpolations: { depth: number, quote: ExpressionQuote }[] = []
  for (let index = 0; index < cursor; index += 1) {
    const character = source[index]
    if (character === '\\') {
      index += 1
      continue
    }
    if (quote) {
      if (quote.character === '`' && character === '$' && source[index + 1] === '{') {
        interpolations.push({ depth: 1, quote })
        quote = undefined
        index += 1
        continue
      }
      if (character === quote.character) {
        quote = undefined
      }
      continue
    }
    const interpolation = interpolations.at(-1)
    if (interpolation && character === '{') {
      interpolation.depth += 1
    }
    else if (interpolation && character === '}' && --interpolation.depth === 0) {
      interpolations.pop()
      quote = interpolation.quote
      continue
    }
    if (character === '\'' || character === '"' || character === '`') {
      quote = { character, start: index }
    }
  }
  return quote
}

// Возвращает статический fallback из `t(key, fallback)` без i18n/runtime-контекста.
export function readComponentSFCTranslationFallback(source: string): string | null {
  try {
    const expression = parseExpression(String(source ?? '').trim(), {
      sourceType: 'module',
      plugins: ['typescript'],
    })

    if (
      expression?.type !== 'CallExpression'
      || expression.callee?.type !== 'Identifier'
      || expression.callee.name !== 't'
    ) {
      return null
    }

    const fallback = expression.arguments?.[1]
    if (fallback?.type === 'StringLiteral') {
      return fallback.value
    }
    if (fallback?.type === 'TemplateLiteral' && fallback.expressions?.length === 0) {
      return fallback.quasis?.[0]?.value?.cooked ?? fallback.quasis?.[0]?.value?.raw ?? null
    }
  }
  catch {
    return null
  }

  return null
}

// Компилирует expression и извлекает reactive reads для runtime-подписок.
export function compileComponentSFCExpression(
  source: string,
  context: ComponentSFCExpressionContext = {},
): ComponentSFCExpressionCompileResult {
  const diagnostics: RComponentDiagnostic[] = []
  const expression = String(source ?? '').trim()

  if (!expression) {
    return {
      value: {
        kind: 'literal',
        value: '',
      },
      diagnostics,
    }
  }

  try {
    const ast = parseExpression(expression, {
      sourceType: 'module',
      plugins: ['typescript'],
    })
    return compileComponentSFCExpressionAST(ast, expression, context)
  }
  catch (error: any) {
    diagnostics.push({
      severity: 'error',
      code: 'sfc-expression-parse-error',
      message: `Не удалось разобрать выражение "${expression}": ${error?.message ?? error}`,
      sourcePath: context.sourcePath,
      start: typeof error?.pos === 'number' ? error.pos : undefined,
    })

    return {
      value: {
        kind: 'expression',
        source: expression,
        expression: { kind: 'unsupported' },
        reads: [],
      },
      diagnostics,
    }
  }
}

// Использует уже разобранный узел script/annotation без повторного parser pass.
export function compileComponentSFCExpressionAST(
  ast: Node,
  source: string,
  context: ComponentSFCExpressionContext = {},
): ComponentSFCExpressionCompileResult {
  const diagnostics: RComponentDiagnostic[] = []
  const vocabReads = collectVocabReads(ast, source, diagnostics, context)
  const dataMetaReads = collectDataMetaReads(ast, source, diagnostics, context)
  const offset = ast.start ?? 0
  return {
    value: {
      kind: 'expression',
      source,
      expression: lowerComponentSFCExpression(ast),
      reads: collectExpressionReads(ast, context),
      ...(vocabReads.length ? { vocabReads } : {}),
      ...(dataMetaReads.length ? { dataMetaReads } : {}),
    },
    diagnostics: diagnostics.map(item => ({
      ...item,
      start: item.start == null ? undefined : item.start - offset,
      end: item.end == null ? undefined : item.end - offset,
    })),
  }
}

function collectDataMetaReads(
  ast: unknown,
  source: string,
  diagnostics: RComponentDiagnostic[],
  context: ComponentSFCExpressionContext,
): RComponentSFC_IR_DataMetaRead[] {
  const result: RComponentSFC_IR_DataMetaRead[] = []
  const props = new Set(context.props ?? [])

  visitExpressionNode(ast, (node) => {
    if (
      node.type !== 'CallExpression'
      || node.callee?.type !== 'MemberExpression'
      || node.callee.computed
      || node.callee.object?.type !== 'Identifier'
      || node.callee.object.name !== '$data'
      || node.callee.property?.type !== 'Identifier'
      || node.callee.property.name !== 'metaOf'
    ) {
      return
    }

    const args = Array.isArray(node.arguments) ? node.arguments : []
    const path = args[0] ? readMemberPath(args[0]) : []
    const namespace = args[1]?.type === 'StringLiteral' ? String(args[1].value ?? '').trim() : null
    const reference = normalizeDataMetaReference(path, props)
    const validNamespace = args.length < 2 || Boolean(namespace)
    if (!reference || args.length < 1 || args.length > 2 || !validNamespace) {
      diagnostics.push({
        severity: 'error',
        code: 'sfc-data-meta-call-shape',
        message: '$data.metaOf() принимает ссылку prop, row или row.field и optional статический непустой namespace.',
        sourcePath: context.sourcePath,
        start: typeof node.start === 'number' ? node.start : undefined,
        end: typeof node.end === 'number' ? node.end : undefined,
      })
      return
    }

    result.push({ reference, namespace, raw: source })
  })

  return result
}

function normalizeDataMetaReference(
  path: string[],
  props: Set<string>,
): RComponentSFC_IR_DataMetaRead['reference'] | null {
  const normalized = [...path]
  if (normalized[0] === 'props') {
    normalized.shift()
  }
  const prop = normalized[0]
  if (prop && props.has(prop)) {
    return { kind: 'prop', prop, path: normalized.slice(1) }
  }
  if (normalized[0] === 'row') {
    return { kind: 'table-row', path: normalized.slice(1) }
  }
  if (normalized[0] === '$row' && normalized[1] === 'data') {
    return { kind: 'table-row', path: normalized.slice(2) }
  }
  return null
}

// Извлекает только статические `vocab(alias, mapping?)`, чтобы alias оставался
// compiler-visible, а runtime не пытался угадывать физическую identity.
function collectVocabReads(
  ast: unknown,
  source: string,
  diagnostics: RComponentDiagnostic[],
  context: ComponentSFCExpressionContext,
): RComponentSFC_IR_VocabRead[] {
  const result: RComponentSFC_IR_VocabRead[] = []

  visitExpressionNode(ast, (node) => {
    if (
      node.type !== 'CallExpression'
      || node.callee?.type !== 'Identifier'
      || node.callee.name !== 'vocab'
    ) {
      return
    }

    const args = Array.isArray(node.arguments) ? node.arguments : []
    const alias = args[0]?.type === 'StringLiteral'
      ? String(args[0].value ?? '').trim()
      : ''
    const mapping = readVocabMapping(args[1])

    if (!alias || args.length > 2 || (args[1] != null && !mapping)) {
      diagnostics.push({
        severity: 'error',
        code: 'sfc-vocab-call-shape',
        message: 'vocab() принимает статический alias и optional mapping { valuePath, labelPath } со строковыми значениями.',
        sourcePath: context.sourcePath,
        start: typeof node.start === 'number' ? node.start : undefined,
        end: typeof node.end === 'number' ? node.end : undefined,
      })
      return
    }

    result.push({
      alias,
      valuePath: mapping?.valuePath ?? 'value',
      labelPath: mapping?.labelPath ?? 'label',
      raw: source,
    })
  })

  return result
}

function readVocabMapping(node: any): { valuePath: string, labelPath: string } | null {
  if (!node || node.type !== 'ObjectExpression') {
    return null
  }

  const values = new Map<string, string>()
  for (const property of node.properties ?? []) {
    if (property?.type !== 'ObjectProperty' || property.computed) {
      return null
    }
    const key = property.key?.type === 'Identifier'
      ? property.key.name
      : property.key?.type === 'StringLiteral'
        ? property.key.value
        : null
    if ((key !== 'valuePath' && key !== 'labelPath') || property.value?.type !== 'StringLiteral') {
      return null
    }
    values.set(key, String(property.value.value ?? '').trim())
  }

  const valuePath = values.get('valuePath') ?? ''
  const labelPath = values.get('labelPath') ?? ''
  return valuePath && labelPath ? { valuePath, labelPath } : null
}

function collectExpressionReads(ast: unknown, context: ComponentSFCExpressionContext): RComponentSFC_IR_Read[] {
  const props = new Set(context.props ?? [])
  const locals = new Set(context.locals ?? [])
  const reads = new Map<string, RComponentSFC_IR_Read>()

  visitExpressionNode(ast, (node) => {
    const path = readMemberPath(node)
    if (!path.length) {
      return
    }

    const root = path[0]
    const source = resolveReadSource(root, props, locals)
    if (!source) {
      return
    }

    const raw = path.join('.')
    reads.set(`${source}:${raw}`, {
      source,
      path,
      raw,
    })
  })

  return [...reads.values()]
}

function resolveReadSource(
  root: string,
  props: Set<string>,
  locals: Set<string>,
): RComponentSFC_IR_Read['source'] | null {
  if (root === 'raph' || root === 'Raph') {
    return 'raph'
  }
  if (root === '$context') {
    return 'context'
  }
  if (SFC_PLATFORM_LOCALS.has(root)) {
    return 'local'
  }
  if (props.has(root) || root === 'props') {
    return 'props'
  }
  if (locals.has(root) || SFC_TABLE_LOCALS.has(root)) {
    return 'local'
  }
  return null
}

function visitExpressionNode(node: unknown, visitor: (node: Record<string, any>) => void): void {
  if (!node || typeof node !== 'object') {
    return
  }

  const record = node as Record<string, any>
  visitor(record)

  for (const value of Object.values(record)) {
    if (!value) {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visitExpressionNode(item, visitor)
      }
      continue
    }
    if (typeof value === 'object') {
      visitExpressionNode(value, visitor)
    }
  }
}

function readMemberPath(node: Record<string, any>): string[] {
  if (node.type === 'Identifier') {
    return [node.name].filter(Boolean)
  }

  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') {
    return []
  }

  const objectPath = readMemberPath(node.object)
  if (!objectPath.length) {
    return []
  }

  if (node.property?.type === 'Identifier' && !node.computed) {
    return [...objectPath, node.property.name]
  }

  if (node.property?.type === 'StringLiteral') {
    return [...objectPath, node.property.value]
  }

  return objectPath
}
