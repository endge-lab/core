import type { ProgramDiagnostic, QueryProgramOutput } from '@/features/core/modules/program/domain/types/program.types'
import type { DataViewRef } from '@/features/core/modules/source/domain/types/data-view-source.types'
import type { ResponseOutputTransform } from '@/features/core/modules/source/domain/types/response-output.types'
import type {
  VocabCacheConfig,
  VocabItemsOutputForm,
  VocabMockReference,
  VocabPayloadProvider,
  VocabProvider,
  VocabProviderBaseUrl,
  VocabRestProvider,
  VocabSourceCompileResult,
  VocabSourceDocument,
} from '@/features/core/modules/source/domain/types/vocab-source.types'

import { parse as parseTS } from '@babel/parser'
import * as t from '@babel/types'

import { isContextSwitchCall, validateSourcePath } from '@/features/core/modules/source/services/compilers/source-expression-compile'
import { compileProgramMetadataProperty } from '@/features/core/modules/source/services/compilers/source-metadata-compile'
import { readSourceModelReference, toDataViewRef } from '@/features/core/modules/source/services/compilers/source-model-reference-compile'

type Diagnostic = Omit<ProgramDiagnostic, 'entityRef'>

// Поля REST provider первой версии: те же имена и смысл, что у request REST Query.
const REST_PROVIDER_FIELDS = new Set(['endpoint', 'path', 'method', 'auth'])
// Поля REST Query, которые Vocab REST v1 намеренно не принимает: снимок читается одним GET без тела.
const REST_QUERY_ONLY_FIELDS = new Set(['headers', 'body', 'timeoutMs', 'formUrlencoded', 'bodyType', 'acceptStatuses', 'document', 'variables', 'operationName'])
const PAYLOAD_PROVIDER_FIELDS = new Set(['baseUrl', 'collection', 'auth'])
const AUTH_FIELDS = new Set(['mode', 'profile'])
const CACHE_FIELDS = new Set(['storage'])

export function compileVocabSource(source: string): VocabSourceCompileResult {
  const diagnostics: Diagnostic[] = []
  try {
    const ast = parseTS(source, { sourceType: 'module', plugins: ['typescript'] })
    const call = findDefineCall(ast)
    const raw = call?.arguments[0]
    const definition = raw && t.isExpression(raw) ? unwrap(raw) : null
    if (!call || !t.isObjectExpression(definition)) {
      diagnostics.push(diagnostic('error', 'vocab-source-define-missing', 'Vocab source должен содержать defineVocab({...}).'))
      return { ast, document: null, artifact: null, metadata: {}, diagnostics }
    }

    const providerNode = propertyValue(definition, 'provider')
    const mockNode = propertyValue(definition, 'mock')
    const cacheNode = propertyValue(definition, 'cache')
    const outputsNode = propertyValue(definition, 'outputs')
    const provider = providerNode ? readProvider(providerNode, diagnostics) : null
    const cache = cacheNode ? readCache(cacheNode, provider, diagnostics) : null
    const mock = mockNode ? readMock(mockNode, diagnostics) : null
    const outputs = outputsNode && t.isObjectExpression(unwrap(outputsNode))
      ? readOutputs(unwrap(outputsNode) as t.ObjectExpression, source, diagnostics)
      : []
    if (!outputsNode || !t.isObjectExpression(unwrap(outputsNode))) {
      diagnostics.push(diagnostic('error', 'vocab-source-outputs-required', 'defineVocab.outputs должен быть объектом.', 'outputs', outputsNode ?? undefined))
    }
    if (!outputs.some(output => output.key === 'items')) {
      diagnostics.push(diagnostic('error', 'vocab-source-items-required', 'Vocab должен объявлять outputs.items.', 'outputs.items', outputsNode ?? undefined))
    }

    const document: VocabSourceDocument = { sourceVersion: 1, provider, cache, mock, outputs }
    const hasErrors = diagnostics.some(item => item.severity === 'error')
    return {
      ast,
      document: hasErrors ? null : document,
      artifact: hasErrors ? null : { ...document, ast, sourceDocument: document },
      metadata: compileProgramMetadataProperty(definition, diagnostics),
      diagnostics,
    }
  }
  catch (error) {
    diagnostics.push(diagnostic('error', 'vocab-source-parse-error', `Не удалось распарсить Vocab source: ${error instanceof Error ? error.message : String(error)}`))
    return { ast: null, document: null, artifact: null, metadata: {}, diagnostics }
  }
}

/**
 * Проецирует outputs.items в простое поле формы, если оно читает response(path?) напрямую.
 */
export function readVocabItemsOutputForm(document: Pick<VocabSourceDocument, 'outputs'> | null | undefined): VocabItemsOutputForm {
  const items = document?.outputs.find(output => output.key === 'items')
  if (!items) {
    return { kind: 'missing' }
  }
  if (items.source.type !== 'response' || items.source.expression) {
    return { kind: 'complex' }
  }
  return { kind: 'simple', path: items.source.path ?? null, transforms: items.transforms?.length ?? 0 }
}

function findDefineCall(ast: t.File): t.CallExpression | null {
  for (const statement of ast.program.body) {
    if (!t.isExpressionStatement(statement)) {
      continue
    }
    const value = unwrap(statement.expression)
    if (t.isCallExpression(value) && t.isIdentifier(value.callee, { name: 'defineVocab' })) {
      return value
    }
  }
  return null
}

function readProvider(node: t.Expression, diagnostics: Diagnostic[]): VocabProvider | null {
  const value = unwrap(node)
  const kind = t.isCallExpression(value) && t.isIdentifier(value.callee) ? value.callee.name : ''
  if (!t.isCallExpression(value) || (kind !== 'payload' && kind !== 'rest')) {
    diagnostics.push(diagnostic('error', 'vocab-source-provider-unsupported', 'provider поддерживает payload({...}) или rest({...}).', 'provider', value))
    return null
  }
  const raw = value.arguments[0]
  const definition = raw && t.isExpression(raw) ? unwrap(raw) : null
  if (!t.isObjectExpression(definition)) {
    diagnostics.push(diagnostic('error', 'vocab-source-provider-shape', `${kind}(...) требует объект настроек.`, 'provider', value))
    return null
  }
  return kind === 'rest'
    ? readRestProvider(definition, diagnostics)
    : readPayloadProvider(definition, diagnostics)
}

function readPayloadProvider(definition: t.ObjectExpression, diagnostics: Diagnostic[]): VocabPayloadProvider {
  // Для существующих Payload-документов неизвестное поле остаётся предупреждением.
  rejectUnknownFields(definition, PAYLOAD_PROVIDER_FIELDS, diagnostics, 'provider', 'payload', 'warning')
  const baseUrlNode = propertyValue(definition, 'baseUrl')
  const collectionNode = propertyValue(definition, 'collection')
  const baseUrl = readProviderUrl(baseUrlNode, diagnostics, 'payload.baseUrl', 'provider.baseUrl', 'vocab-source-provider-base-url')
  const collection = staticString(collectionNode)
  if (!collection) {
    diagnostics.push(diagnostic('error', 'vocab-source-provider-collection', 'payload.collection должен быть непустой строкой.', 'provider.collection', collectionNode ?? definition))
  }
  const auth = readAuth(propertyValue(definition, 'auth'), diagnostics, 'payload', false)
  return { kind: 'payload', baseUrl, collection, auth }
}

function readRestProvider(definition: t.ObjectExpression, diagnostics: Diagnostic[]): VocabRestProvider {
  rejectUnknownFields(definition, REST_PROVIDER_FIELDS, diagnostics, 'provider', 'rest', 'error')
  const endpoint = readProviderUrl(propertyValue(definition, 'endpoint'), diagnostics, 'rest.endpoint', 'provider.endpoint', 'vocab-source-provider-endpoint')
  const pathNode = propertyValue(definition, 'path')
  let path = ''
  if (pathNode) {
    const value = unwrap(pathNode)
    if (t.isStringLiteral(value)) {
      path = value.value.trim()
    }
    else {
      diagnostics.push(diagnostic('error', 'vocab-source-provider-path', 'rest.path должен быть строкой.', 'provider.path', value))
    }
  }
  const methodNode = propertyValue(definition, 'method')
  if (methodNode) {
    const value = unwrap(methodNode)
    if (!t.isStringLiteral(value)) {
      diagnostics.push(diagnostic('error', 'vocab-source-provider-method', 'rest.method должен быть строкой "GET".', 'provider.method', value))
    }
    else if (value.value.trim().toUpperCase() !== 'GET') {
      diagnostics.push(diagnostic('error', 'vocab-source-provider-method', `rest.method "${value.value}" не поддерживается: Vocab читает полный снимок только через GET.`, 'provider.method', value))
    }
  }
  const auth = readAuth(propertyValue(definition, 'auth'), diagnostics, 'rest', true)
  return { kind: 'rest', endpoint, path, method: 'GET', auth }
}

function readProviderUrl(
  node: t.Expression | null,
  diagnostics: Diagnostic[],
  label: string,
  sourcePath: string,
  code: string,
): VocabProviderBaseUrl {
  const direct = staticString(node)
  if (direct !== '') {
    return direct
  }
  const value = node ? unwrap(node) : null
  if (t.isCallExpression(value) && t.isIdentifier(value.callee, { name: 'env' })) {
    const name = staticString(value.arguments[0] && t.isExpression(value.arguments[0]) ? value.arguments[0] : null)
    if (name) {
      return { kind: 'env', name }
    }
  }
  diagnostics.push(diagnostic('error', code, `${label} должен быть непустой строкой или env("NAME").`, sourcePath, node ?? undefined))
  return ''
}

function readCache(node: t.Expression, provider: VocabProvider | null, diagnostics: Diagnostic[]): VocabCacheConfig | null {
  const value = unwrap(node)
  if (!t.isObjectExpression(value)) {
    diagnostics.push(diagnostic('error', 'vocab-source-cache-shape', 'cache должен быть объектом { storage: \'indexeddb\' }.', 'cache', value))
    return null
  }
  rejectUnknownFields(value, CACHE_FIELDS, diagnostics, 'cache', 'cache', 'error')
  const storageNode = propertyValue(value, 'storage')
  const storage = staticString(storageNode)
  if (storage !== 'indexeddb') {
    diagnostics.push(diagnostic('error', 'vocab-source-cache-storage', `cache.storage "${storage}" не поддерживается; доступно значение "indexeddb".`, 'cache.storage', storageNode ?? value))
    return null
  }
  if (provider?.kind !== 'rest') {
    diagnostics.push(diagnostic('error', 'vocab-source-cache-provider', 'cache.storage поддерживается только для rest({...}): Payload загружается постранично без общего снимка.', 'cache', value))
    return null
  }
  return { storage }
}

// Неизвестное поле не игнорируется молча: опечатка в REST provider меняет запрос.
function rejectUnknownFields(
  node: t.ObjectExpression,
  allowed: ReadonlySet<string>,
  diagnostics: Diagnostic[],
  sourcePath: string,
  label: string,
  severity: ProgramDiagnostic['severity'],
): void {
  for (const property of node.properties) {
    const name = t.isObjectProperty(property) && !property.computed ? propertyName(property.key) : null
    if (name && allowed.has(name)) {
      continue
    }
    const message = name && label === 'rest' && REST_QUERY_ONLY_FIELDS.has(name)
      ? `rest.${name} не поддерживается Vocab REST provider: снимок читается одним GET.`
      : `${label}: неизвестное поле "${name ?? '?'}".`
    diagnostics.push(diagnostic(severity, `vocab-source-${label === 'cache' ? 'cache' : 'provider'}-unknown-field`, message, name ? `${sourcePath}.${name}` : sourcePath, property))
  }
}

function readAuth(node: t.Expression | null, diagnostics: Diagnostic[], label: string, strict: boolean): VocabProvider['auth'] {
  if (!node) {
    return { mode: 'inherit' }
  }
  const value = unwrap(node)
  if (!t.isObjectExpression(value)) {
    diagnostics.push(diagnostic('error', 'vocab-source-provider-auth', `${label}.auth должен быть объектом.`, 'provider.auth', value))
    return { mode: 'inherit' }
  }
  if (strict) {
    rejectUnknownFields(value, AUTH_FIELDS, diagnostics, 'provider.auth', 'auth', 'error')
  }
  const mode = staticString(propertyValue(value, 'mode')) || 'inherit'
  if (mode === 'none' || mode === 'inherit') {
    return { mode }
  }
  if (mode === 'profile') {
    const profile = staticString(propertyValue(value, 'profile'))
    if (!profile) {
      diagnostics.push(diagnostic('error', 'vocab-source-provider-auth-profile', 'auth.profile обязателен для mode="profile".', 'provider.auth.profile', value))
    }
    return { mode: 'profile', profile }
  }
  diagnostics.push(diagnostic('error', 'vocab-source-provider-auth-mode', `Auth mode "${mode}" не поддерживается.`, 'provider.auth.mode', value))
  return { mode: 'inherit' }
}

function readMock(node: t.Expression, diagnostics: Diagnostic[]): VocabMockReference | null {
  let value = unwrap(node)
  let path: string | null = null
  if (t.isCallExpression(value) && t.isMemberExpression(value.callee) && !value.callee.computed && t.isIdentifier(value.callee.property, { name: 'path' })) {
    path = staticString(value.arguments[0] && t.isExpression(value.arguments[0]) ? value.arguments[0] : null)
    value = t.isExpression(value.callee.object) ? unwrap(value.callee.object) : value
    if (!path || !isDotPath(path)) {
      diagnostics.push(diagnostic('error', 'vocab-source-mock-path', 'mock.path должен использовать dot-нотацию, например "lookups.airlines".', 'mock.path', node))
    }
  }
  if (!t.isCallExpression(value) || !t.isIdentifier(value.callee, { name: 'mock' })) {
    diagnostics.push(diagnostic('error', 'vocab-source-mock-shape', 'mock должен быть mock("identity") с необязательным .path("a.b").', 'mock', node))
    return null
  }
  const identity = staticString(value.arguments[0] && t.isExpression(value.arguments[0]) ? value.arguments[0] : null)
  if (!identity) {
    diagnostics.push(diagnostic('error', 'vocab-source-mock-identity', 'mock identity должен быть непустой строкой.', 'mock', node))
    return null
  }
  return { identity, path }
}

function readOutputs(node: t.ObjectExpression, source: string, diagnostics: Diagnostic[]): QueryProgramOutput[] {
  const outputs: QueryProgramOutput[] = []
  const declared = new Set<string>()
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'vocab-source-output-property', 'outputs поддерживает обычные object properties.', 'outputs', property))
      continue
    }
    const key = propertyName(property.key)
    if (!key || declared.has(key)) {
      diagnostics.push(diagnostic('error', 'vocab-source-output-duplicate', `Output "${key}" объявлен повторно.`, `outputs.${key}`, property))
      continue
    }
    const output = readOutput(key, unwrap(property.value), source, diagnostics)
    if (!output) {
      continue
    }
    if (output.source.type === 'output' && !declared.has(output.source.key)) {
      diagnostics.push(diagnostic('error', 'vocab-source-output-forward-reference', `Output "${output.source.key}" должен быть объявлен выше.`, `outputs.${key}.from`, property))
    }
    outputs.push(output)
    declared.add(key)
  }
  return outputs
}

function readOutput(key: string, node: t.Expression, source: string, diagnostics: Diagnostic[]): QueryProgramOutput | null {
  const calls = memberChain(node)
  if (!calls) {
    diagnostics.push(diagnostic('error', 'vocab-source-output-shape', `Output "${key}" должен использовать output().from(...).`, `outputs.${key}`, node))
    return null
  }
  let outputSource: QueryProgramOutput['source'] | null = null
  const dataViews: DataViewRef[] = []
  const transforms: ResponseOutputTransform[] = []
  for (const call of calls) {
    if (call.name === 'from') {
      const raw = call.args[0]
      if (t.isStringLiteral(raw)) {
        outputSource = { type: 'output', key: raw.value }
      }
      else if (t.isCallExpression(raw) && t.isIdentifier(raw.callee, { name: 'response' }) && raw.arguments.length === 0) {
        outputSource = { type: 'response', path: null }
      }
      else if (t.isCallExpression(raw) && t.isIdentifier(raw.callee, { name: 'response' }) && raw.arguments.length === 1 && t.isStringLiteral(raw.arguments[0])) {
        const path = raw.arguments[0].value.trim()
        if (!path || validateSourcePath(path, diagnostics, `outputs.${key}.from`, raw.arguments[0])) {
          outputSource = { type: 'response', path: path || null }
        }
      }
      else { diagnostics.push(diagnostic('error', 'vocab-source-output-from', '.from(...) поддерживает response(path?) со строковым путём или ключ предыдущего output.', `outputs.${key}.from`, raw && t.isNode(raw) ? raw : node)) }
      continue
    }
    if (call.name === 'dataView') {
      const ref = readDataView(call.args[0], source, diagnostics, `outputs.${key}.dataView`)
      if (ref) {
        dataViews.push(ref)
        transforms.push({ kind: 'data-view', ref })
      }
      continue
    }
    if (call.name === 'convert') {
      const transform = readConverter(call.args, diagnostics, `outputs.${key}.convert`)
      if (transform) {
        transforms.push(transform)
      }
      continue
    }
    diagnostics.push(diagnostic('error', 'vocab-source-output-method', `output().${call.name}(...) не поддерживается.`, `outputs.${key}`, node))
  }
  if (!outputSource) {
    diagnostics.push(diagnostic('error', 'vocab-source-output-from-required', `Output "${key}" должен содержать .from(...).`, `outputs.${key}`, node))
    return null
  }
  return {
    key,
    source: outputSource,
    transforms,
    dataViews,
    contract: null,
    materialization: outputSource.type === 'response' && transforms.length === 0
      ? { kind: 'source' }
      : { kind: 'derived', strategy: { kind: 'full' } },
  }
}

function readDataView(node: t.CallExpression['arguments'][number] | undefined, source: string, diagnostics: Diagnostic[], sourcePath: string): DataViewRef | null {
  if (!node || !t.isExpression(node)) {
    diagnostics.push(diagnostic('error', 'vocab-source-output-dataview', '.dataView(...) требует DataView.', sourcePath))
    return null
  }
  const ref = readSourceModelReference(node, source, { referenceCall: 'dataView', defineCall: 'defineDataView', diagnostics, sourcePath })
  if (ref) {
    return toDataViewRef(ref)
  }
  if (isContextSwitchCall(node)) {
    return null
  }
  diagnostics.push(diagnostic('error', 'vocab-source-output-dataview', '.dataView(...) поддерживает identity или defineDataView({...}).', sourcePath, node))
  return null
}

function readConverter(args: t.CallExpression['arguments'], diagnostics: Diagnostic[], sourcePath: string): Extract<ResponseOutputTransform, { kind: 'converter' }> | null {
  const raw = args[0]
  const identity = t.isStringLiteral(raw)
    ? raw.value.trim()
    : t.isCallExpression(raw) && t.isIdentifier(raw.callee, { name: 'converter' }) && t.isStringLiteral(raw.arguments[0])
      ? raw.arguments[0].value.trim()
      : ''
  if (!identity) {
    diagnostics.push(diagnostic('error', 'vocab-source-output-converter', '.convert(...) требует identity Converter.', sourcePath, raw && t.isNode(raw) ? raw : undefined))
    return null
  }
  const optionsNode = args[1]
  if (!optionsNode) {
    return { kind: 'converter', identity }
  }
  if (!t.isExpression(optionsNode)) {
    diagnostics.push(diagnostic('error', 'vocab-source-output-converter-options', 'Converter options должны быть объектом.', sourcePath))
    return null
  }
  const options = staticValue(optionsNode)
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    diagnostics.push(diagnostic('error', 'vocab-source-output-converter-options', 'Converter options должны быть статическим объектом.', sourcePath, optionsNode))
    return null
  }
  return { kind: 'converter', identity, options: options as Record<string, unknown> }
}

function memberChain(node: t.Expression): Array<{ name: string, args: t.CallExpression['arguments'] }> | null {
  let current = unwrap(node)
  const result: Array<{ name: string, args: t.CallExpression['arguments'] }> = []
  while (t.isCallExpression(current) && t.isMemberExpression(current.callee) && !current.callee.computed && t.isIdentifier(current.callee.property)) {
    result.unshift({ name: current.callee.property.name, args: current.arguments })
    if (!t.isExpression(current.callee.object)) {
      return null
    }
    current = unwrap(current.callee.object)
  }
  return t.isCallExpression(current) && t.isIdentifier(current.callee, { name: 'output' }) ? result : null
}

function staticValue(node: t.Expression): unknown {
  const value = unwrap(node)
  if (t.isStringLiteral(value) || t.isNumericLiteral(value) || t.isBooleanLiteral(value)) {
    return value.value
  }
  if (t.isNullLiteral(value)) {
    return null
  }
  if (t.isArrayExpression(value)) {
    return value.elements.map(item => item && t.isExpression(item) ? staticValue(item) : null)
  }
  if (t.isObjectExpression(value)) {
    const result: Record<string, unknown> = {}
    for (const property of value.properties) {
      if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
        return undefined
      }
      const key = propertyName(property.key)
      if (!key) {
        return undefined
      }
      result[key] = staticValue(property.value)
    }
    return result
  }
  return undefined
}

function staticString(node: t.Expression | null | undefined): string {
  const value = node ? unwrap(node) : null
  return t.isStringLiteral(value) ? value.value.trim() : ''
}

function propertyValue(node: t.ObjectExpression, name: string): t.Expression | null {
  const property = node.properties.find(item => t.isObjectProperty(item) && !item.computed && propertyName(item.key) === name)
  return property && t.isObjectProperty(property) && t.isExpression(property.value) ? property.value : null
}

function propertyName(node: t.Expression | t.PrivateName): string | null {
  if (t.isIdentifier(node)) {
    return node.name
  }
  if (t.isStringLiteral(node) || t.isNumericLiteral(node)) {
    return String(node.value)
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

function isDotPath(value: string): boolean {
  return value.split('.').every(segment => /^(?:[A-Z_$][\w$]*|\d+)$/i.test(segment))
}

function diagnostic(severity: ProgramDiagnostic['severity'], code: string, message: string, sourcePath?: string, node?: t.Node): Diagnostic {
  return {
    severity,
    code,
    message,
    ...(sourcePath ? { sourcePath } : {}),
    ...(node?.start != null ? { start: node.start } : {}),
    ...(node?.end != null ? { end: node.end } : {}),
  }
}
