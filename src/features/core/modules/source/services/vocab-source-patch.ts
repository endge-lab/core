import type { SourcePatchResult } from '@/features/core/modules/source/domain/types/source-engine.types'
import type {
  VocabCacheConfig,
  VocabMockReference,
  VocabProvider,
  VocabProviderAuth,
  VocabProviderBaseUrl,
  VocabProviderFieldPatch,
  VocabSourceDocument,
  VocabSourcePatch,
  VocabSourcePatchOperation,
} from '@/features/core/modules/source/domain/types/vocab-source.types'

import { parse as parseTS } from '@babel/parser'
import * as t from '@babel/types'

import { compileVocabSource } from '@/features/core/modules/source/services/compilers/vocab-source-compile'

interface TextEdit {
  start: number
  end: number
  text: string
}

export function parseVocabSource(source: string) {
  const result = compileVocabSource(source)
  const ok = !result.diagnostics.some(diagnostic => diagnostic.severity === 'error')
  return { ok, ast: result.ast ?? undefined, document: result.document ?? undefined, diagnostics: result.diagnostics, message: ok ? undefined : 'Vocab source contains parsing errors.' }
}

/**
 * Меняет один узел Source: provider, поле provider, cache, Mock или путь outputs.items.
 * Комментарии, порядок и неизвестные конструкции вне узла сохраняются; результат повторно компилируется.
 */
export function patchVocabSource(source: string, patch: VocabSourcePatch): SourcePatchResult<VocabSourceDocument> {
  // Прежний `{ mock }` используется генератором Mock и не требует валидного остального Source.
  const legacy = !('type' in patch)
  const operation: VocabSourcePatchOperation = legacy ? { type: 'set-mock', mock: patch.mock } : patch
  try {
    const ast = parseTS(source, { sourceType: 'module', plugins: ['typescript'] })
    const definition = findDefinition(ast)
    if (!definition || definition.end == null) {
      return failed(source, 'Vocab source должен содержать defineVocab({...}).')
    }
    if (!legacy && !parseVocabSource(source).ok) {
      return failed(source, 'Vocab source содержит ошибки: исправьте их во вкладке Source, форма не перезаписывает невалидный документ.')
    }

    const edits = createEdits(source, definition, operation)
    if (typeof edits === 'string') {
      return failed(source, edits)
    }
    const nextSource = applyEdits(source, edits)
    const parsed = parseVocabSource(nextSource)
    return { ...parsed, source: nextSource, changed: nextSource !== source }
  }
  catch (error) {
    return failed(source, `Не удалось пропатчить Vocab source: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function createEdits(source: string, definition: t.ObjectExpression, operation: VocabSourcePatchOperation): TextEdit[] | string {
  switch (operation.type) {
    case 'set-mock':
      return setProperty(source, definition, 'mock', operation.mock ? printMock(operation.mock) : null, 'end')
    case 'set-provider':
      return setProperty(source, definition, 'provider', operation.provider ? printProvider(operation.provider) : null, 'start')
    case 'set-cache':
      return setCache(source, definition, operation.cache)
    case 'set-provider-field':
      return setProviderField(source, definition, operation)
    case 'set-items-path':
      return setItemsPath(definition, operation.path)
  }
  return 'Неизвестная операция Vocab source.'
}

function setCache(source: string, definition: t.ObjectExpression, cache: VocabCacheConfig | null): TextEdit[] {
  const expression = cache ? `{ storage: ${quote(cache.storage)} }` : null
  const existing = findProperty(definition, 'cache')
  const provider = findProperty(definition, 'provider')
  if (existing || !expression || !provider) {
    return setProperty(source, definition, 'cache', expression, 'start')
  }
  // Новый cache располагается сразу после provider, к которому он относится.
  return insertAfter(source, definition, provider, `cache: ${expression}`)
}

function setProviderField(
  source: string,
  definition: t.ObjectExpression,
  patch: VocabProviderFieldPatch,
): TextEdit[] | string {
  const provider = findProperty(definition, 'provider')
  const call = provider && t.isExpression(provider.value) ? unwrap(provider.value) : null
  const kind = t.isCallExpression(call) && t.isIdentifier(call.callee) ? call.callee.name : ''
  const argument = t.isCallExpression(call) ? call.arguments[0] : null
  const options = argument && t.isExpression(argument) ? unwrap(argument) : null
  if (!t.isObjectExpression(options) || (kind !== 'rest' && kind !== 'payload')) {
    return 'provider должен быть rest({...}) или payload({...}).'
  }
  const allowed = kind === 'rest' ? ['endpoint', 'path', 'method', 'auth'] : ['baseUrl', 'collection', 'auth']
  if (!allowed.includes(patch.field)) {
    return `Поле "${patch.field}" не относится к ${kind}({...}).`
  }
  const expression = printProviderField(patch)
  // Новое поле встаёт после ближайшего предшествующего поля канонического порядка.
  const anchor = expression != null && !findProperty(options, patch.field)
    ? allowed.slice(0, allowed.indexOf(patch.field)).reverse().map(name => findProperty(options, name)).find(Boolean)
    : null
  return anchor
    ? insertAfter(source, options, anchor, `${patch.field}: ${expression}`)
    : setProperty(source, options, patch.field, expression, allowed.indexOf(patch.field) === 0 ? 'start' : 'end')
}

// Пустой path удаляет необязательное поле; остальные поля печатаются литералами Source.
function printProviderField(patch: VocabProviderFieldPatch): string | null {
  switch (patch.field) {
    case 'endpoint':
    case 'baseUrl':
      return printUrl(patch.value)
    case 'auth':
      return printAuth(patch.value)
    case 'path':
      return patch.value.trim() ? quote(patch.value.trim()) : null
    default:
      return quote(patch.value)
  }
}

function setItemsPath(definition: t.ObjectExpression, path: string | null): TextEdit[] | string {
  const outputs = findProperty(definition, 'outputs')
  const outputsObject = outputs && t.isExpression(outputs.value) ? unwrap(outputs.value) : null
  const items = t.isObjectExpression(outputsObject) ? findProperty(outputsObject, 'items') : null
  const chain = items && t.isExpression(items.value) ? unwrap(items.value) : null
  const response = chain ? findResponseSource(chain) : null
  if (!response || response.start == null || response.end == null) {
    return 'outputs.items настроен сложным выражением: измените его во вкладке Source.'
  }
  const normalized = path?.trim() ?? ''
  return [{ start: response.start, end: response.end, text: normalized ? `response(${quote(normalized)})` : 'response()' }]
}

// Находит response(...) в `.from(...)` цепочки output(); другие источники не считаются простым полем.
function findResponseSource(node: t.Expression): t.CallExpression | null {
  let current: t.Expression = node
  while (t.isCallExpression(current) && t.isMemberExpression(current.callee) && !current.callee.computed && t.isIdentifier(current.callee.property)) {
    if (current.callee.property.name === 'from') {
      const argument = current.arguments[0]
      const value = argument && t.isExpression(argument) ? unwrap(argument) : null
      const simple = t.isCallExpression(value)
        && t.isIdentifier(value.callee, { name: 'response' })
        && (value.arguments.length === 0 || (value.arguments.length === 1 && t.isStringLiteral(value.arguments[0])))
      return simple ? value : null
    }
    if (!t.isExpression(current.callee.object)) {
      return null
    }
    current = unwrap(current.callee.object)
  }
  return null
}

/**
 * Заменяет значение свойства, удаляет его (expression=null) или добавляет новое свойство.
 */
function setProperty(
  source: string,
  object: t.ObjectExpression,
  name: string,
  expression: string | null,
  position: 'start' | 'end',
): TextEdit[] {
  const property = findProperty(object, name)
  if (property) {
    if (expression == null) {
      return [removalEdit(source, property)]
    }
    const value = property.value
    if (value.start == null || value.end == null) {
      return []
    }
    return [{ start: value.start, end: value.end, text: indentContinuation(expression, lineIndent(source, property.start ?? value.start)) }]
  }
  if (expression == null) {
    return []
  }
  return insertProperty(source, object, `${name}: ${expression}`, position)
}

function insertProperty(source: string, object: t.ObjectExpression, text: string, position: 'start' | 'end'): TextEdit[] {
  const properties = object.properties
  if (object.start == null || object.end == null) {
    return []
  }
  if (!properties.length) {
    const indent = lineIndent(source, object.start)
    const inner = `\n${indent}  ${indentContinuation(text, `${indent}  `)},\n${indent}`
    return [{ start: object.start + 1, end: object.end - 1, text: inner }]
  }
  if (position === 'start') {
    const first = properties[0]!
    const singleLine = isSingleLine(source, object)
    const indent = lineIndent(source, first.start ?? object.start)
    return [{
      start: first.start ?? object.start + 1,
      end: first.start ?? object.start + 1,
      text: singleLine ? `${text}, ` : `${indentContinuation(text, indent)},\n${indent}`,
    }]
  }
  return insertAfter(source, object, properties[properties.length - 1]!, text)
}

function insertAfter(source: string, object: t.ObjectExpression, anchor: t.Node, text: string): TextEdit[] {
  if (anchor.end == null) {
    return []
  }
  const singleLine = isSingleLine(source, object)
  const indent = lineIndent(source, anchor.start ?? anchor.end)
  let cursor = anchor.end
  while (cursor < source.length && /[ \t]/.test(source[cursor] ?? '')) {
    cursor += 1
  }
  const hasComma = source[cursor] === ','
  if (singleLine) {
    return hasComma
      ? [{ start: cursor + 1, end: cursor + 1, text: ` ${text},` }]
      : [{ start: anchor.end, end: anchor.end, text: `, ${text}` }]
  }
  const insertion = `\n${indent}${indentContinuation(text, indent)},`
  return hasComma
    ? [{ start: cursor + 1, end: cursor + 1, text: insertion }]
    : [{ start: anchor.end, end: anchor.end, text: `,${insertion}` }]
}

// Удаляет свойство вместе с запятой и собственной строкой, не затрагивая соседей.
function removalEdit(source: string, property: t.Node): TextEdit {
  let start = property.start ?? 0
  let end = property.end ?? start
  while (end < source.length && /[ \t]/.test(source[end] ?? '')) {
    end += 1
  }
  if (source[end] === ',') {
    end += 1
  }
  let lineStart = start
  while (lineStart > 0 && /[ \t]/.test(source[lineStart - 1] ?? '')) {
    lineStart -= 1
  }
  const ownLine = lineStart === 0 || source[lineStart - 1] === '\n'
  let lineEnd = end
  while (lineEnd < source.length && /[ \t]/.test(source[lineEnd] ?? '')) {
    lineEnd += 1
  }
  if (ownLine && source[lineEnd] === '\n') {
    start = lineStart
    end = lineEnd + 1
  }
  else if (!ownLine) {
    while (start > 0 && /[ \t]/.test(source[start - 1] ?? '')) {
      start -= 1
    }
  }
  return { start, end, text: '' }
}

function findDefinition(ast: t.File): t.ObjectExpression | null {
  for (const statement of ast.program.body) {
    if (!t.isExpressionStatement(statement)) {
      continue
    }
    const expression = unwrap(statement.expression)
    if (!t.isCallExpression(expression) || !t.isIdentifier(expression.callee, { name: 'defineVocab' })) {
      continue
    }
    const argument = expression.arguments[0]
    return argument && t.isExpression(argument) && t.isObjectExpression(unwrap(argument)) ? unwrap(argument) as t.ObjectExpression : null
  }
  return null
}

function findProperty(object: t.ObjectExpression, name: string): t.ObjectProperty | null {
  const property = object.properties.find(item => t.isObjectProperty(item) && !item.computed && propertyName(item.key) === name)
  return property && t.isObjectProperty(property) ? property : null
}

function printMock(mock: VocabMockReference): string {
  const base = `mock(${quote(mock.identity)})`
  return mock.path ? `${base}.path(${quote(mock.path)})` : base
}

function printProvider(provider: VocabProvider): string {
  const lines = provider.kind === 'rest'
    ? [
        `  endpoint: ${printUrl(provider.endpoint)},`,
        ...(provider.path ? [`  path: ${quote(provider.path)},`] : []),
        `  method: 'GET',`,
        `  auth: ${printAuth(provider.auth as VocabProviderAuth)},`,
      ]
    : [
        `  baseUrl: ${printUrl(provider.baseUrl)},`,
        `  collection: ${quote(provider.collection)},`,
        `  auth: ${printAuth(provider.auth as VocabProviderAuth)},`,
      ]
  return `${provider.kind}({\n${lines.join('\n')}\n})`
}

function printUrl(value: VocabProviderBaseUrl): string {
  return typeof value === 'string' ? quote(value) : `env(${quote(value.name)})`
}

function printAuth(auth: VocabProviderAuth): string {
  return auth.mode === 'profile'
    ? `{ mode: 'profile', profile: ${quote(auth.profile)} }`
    : `{ mode: ${quote(auth.mode)} }`
}

// Добавляет отступ свойства к продолжению многострочного выражения.
function indentContinuation(text: string, indent: string): string {
  return text.split('\n').map((line, index) => index === 0 || !line ? line : `${indent}${line}`).join('\n')
}

function lineIndent(source: string, offset: number): string {
  const before = source.slice(0, offset)
  const line = before.slice(before.lastIndexOf('\n') + 1)
  return line.match(/^\s*/)?.[0] ?? ''
}

function isSingleLine(source: string, node: t.Node): boolean {
  return !source.slice(node.start ?? 0, node.end ?? 0).includes('\n')
}

function applyEdits(source: string, edits: TextEdit[]): string {
  return [...edits]
    .sort((left, right) => right.start - left.start)
    .reduce((current, edit) => `${current.slice(0, edit.start)}${edit.text}${current.slice(edit.end)}`, source)
}

function propertyName(node: t.Node): string | null {
  if (t.isIdentifier(node)) {
    return node.name
  }
  if (t.isStringLiteral(node)) {
    return node.value
  }
  return null
}

function unwrap<T extends t.Expression>(node: T): t.Expression {
  let value: t.Expression = node
  while (t.isTSAsExpression(value) || t.isTSTypeAssertion(value) || t.isTSNonNullExpression(value) || t.isParenthesizedExpression(value)) {
    value = value.expression
  }
  return value
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`
}

function failed(source: string, message: string): SourcePatchResult<VocabSourceDocument> {
  return { ok: false, source, changed: false, message, diagnostics: [] }
}
