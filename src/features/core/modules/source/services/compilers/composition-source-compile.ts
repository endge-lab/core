import type { ComponentSFCEventInputValue } from '@/features/core/modules/domain/types/component/sfc/ports.types'
import type { ProgramDiagnostic } from '@/features/core/modules/program/domain/types/program.types'
import type { VocabLoadPolicy } from '@/features/core/modules/runtime/domain/vocab-cache.types'
import type {
  CompositionActivationDescriptor,
  CompositionBindingValue,
  CompositionDataDescriptor,
  CompositionHook,
  CompositionOutputDescriptor,
  CompositionPreviewLiteral,
  CompositionPreviewProps,
  CompositionResourceDescriptor,
  CompositionRuntimeDescriptor,
  CompositionRuntimeGraph,
  CompositionRuntimeKind,
  CompositionScopeDescriptor,
  CompositionSourceCompileResult,
  CompositionSourceDocument,
  OperationHistoryShortcutDescriptor,
} from '@/features/core/modules/source/domain/types/composition-source.types'
import type {
  FilterViewControlDefinition,
  FilterViewControlType,
} from '@/features/core/modules/source/domain/types/filter-view.type'
import type { SourceFieldDefinition } from '@/features/core/modules/source/domain/types/source-expression.types'
import type { UpdateMutationStrategy } from '@/features/core/modules/source/domain/types/update-source.types'
import type { EndgeDataMode } from '@/features/core/modules/workspace/domain/workspace.types'
import { parse as parseTS } from '@babel/parser'

import * as t from '@babel/types'
import { normalizeComponentSFCInteractionTriggers } from '@/features/core/modules/domain/component/component-sfc-edit-trigger'

import { isEndgeSFCRendererTag } from '@/features/core/modules/domain/types/component/sfc/renderer-tags'
import { normalizePageCacheOptions } from '@/features/core/modules/runtime/domain/controllers/page-cache.types'
import { normalizeQueryCachePolicy, QueryCachePolicyError } from '@/features/core/modules/runtime/domain/query-cache.types'
import { DEFAULT_VOCAB_LOAD_POLICY } from '@/features/core/modules/runtime/domain/vocab-cache.types'
import { ADAPTER_RENDERER_SELECTION, isModuleReference, MODULE_RESOURCE_SELECTION_PREFIX, parseModuleRendererSelection, parseModuleResourceReference } from '@/features/core/modules/runtime/module/module-reference'
import {
  compileSourceExpression,
  diagnostic,
  propertyName,
  readContextPatternNode,
  readStringArgument,
  unwrapExpression,
} from '@/features/core/modules/source/services/compilers/source-expression-compile'
import { compileSourceField } from '@/features/core/modules/source/services/compilers/source-field-compile'
import { compileProgramMetadataProperty } from '@/features/core/modules/source/services/compilers/source-metadata-compile'
import { findAmbiguousContextCases, getSourceContext, matchesContextPattern, selectContextCase } from '@/features/core/modules/source/services/source-context'

type DiagnosticDraft = Omit<ProgramDiagnostic, 'entityRef'>

// Компилирует Composition source v1 в runtime graph artifact.
export function compileCompositionSource(
  source: string,
  sourceVersion = 1,
  executionContext: Readonly<Record<string, string>> = {},
): CompositionSourceCompileResult {
  const diagnostics: DiagnosticDraft[] = []
  if (!String(source ?? '').trim()) {
    diagnostics.push(diagnostic('error', 'composition-source-empty', 'Composition source пуст.'))
    return { ast: null, document: null, artifact: null, metadata: {}, diagnostics }
  }

  try {
    const ast = parseTS(source, { sourceType: 'module', plugins: ['typescript'] })
    const call = findDefineComposition(ast)
    const definition = call?.arguments[0]
    if (!call) {
      diagnostics.push(diagnostic('error', 'composition-source-define-missing', 'Composition source должен содержать defineComposition({...}).'))
      return { ast, document: null, artifact: null, metadata: {}, diagnostics }
    }
    if (!definition || !t.isObjectExpression(definition)) {
      diagnostics.push(diagnostic('error', 'composition-source-definition', 'defineComposition принимает объектный литерал.', 'defineComposition', call))
      return { ast, document: null, artifact: null, metadata: {}, diagnostics }
    }

    validateRootProperties(definition, diagnostics)
    const metadata = compileProgramMetadataProperty(definition, diagnostics)
    const dataModeValue = propertyValue(definition, 'dataMode')
    const includeMocksValue = propertyValue(definition, 'includeMocks')
    const activationValue = propertyValue(definition, 'activateOn')
    const propsValue = propertyValue(definition, 'props')
    const previewPropsValue = propertyValue(definition, 'previewProps')
    const dataValue = propertyValue(definition, 'data')
    const resourcesValue = propertyValue(definition, 'resources')
    const runtimesValue = propertyValue(definition, 'runtimes')
    const hooksValue = propertyValue(definition, 'hooks')
    const outputsValue = propertyValue(definition, 'outputs')
    const dataMode = dataModeValue ? readDataMode(dataModeValue, diagnostics) : null
    const includeMocks = includeMocksValue ? readIncludeMocks(includeMocksValue, diagnostics) : false
    const activation = activationValue ? readActivation(activationValue, diagnostics, 'activateOn') : null
    const dataNode = dataValue && t.isObjectExpression(dataValue) ? dataValue : null
    const resourcesNode = resourcesValue && t.isObjectExpression(resourcesValue) ? resourcesValue : null
    const runtimesNode = runtimesValue && t.isObjectExpression(runtimesValue) ? runtimesValue : null
    const hooksNode = hooksValue && t.isArrayExpression(hooksValue) ? hooksValue : null
    const outputsNode = outputsValue && t.isObjectExpression(outputsValue) ? outputsValue : null
    if (dataValue && !dataNode) {
      diagnostics.push(diagnostic('error', 'composition-source-data-shape', 'data должен быть object literal.', 'data', dataValue))
    }
    if (resourcesValue && !resourcesNode) {
      diagnostics.push(diagnostic('error', 'composition-source-resources-shape', 'resources должен быть object literal.', 'resources', resourcesValue))
    }
    if (runtimesValue && !runtimesNode) {
      diagnostics.push(diagnostic('error', 'composition-source-runtimes-shape', 'runtimes должен быть object literal.', 'runtimes', runtimesValue))
    }
    if (hooksValue && !hooksNode) {
      diagnostics.push(diagnostic('error', 'composition-source-hooks-shape', 'hooks должен быть array literal.', 'hooks', hooksValue))
    }
    if (outputsValue && !outputsNode) {
      diagnostics.push(diagnostic('error', 'composition-source-outputs-shape', 'outputs должен быть object literal.', 'outputs', outputsValue))
    }
    const props = propsValue ? readProps(propsValue, source, diagnostics) : []
    const previewProps = previewPropsValue
      ? readPreviewProps(previewPropsValue, new Set(props.map(prop => prop.key)), diagnostics)
      : null
    const data = dataNode ? readData(dataNode, 'scope_default', '', diagnostics, true) : []
    const visibleData = new Map(data.map(item => [item.name, item.path ?? item.name]))
    const defaultActivation = activation ?? { mode: 'startup' as const }
    const resources = resourcesNode
      ? readResources(resourcesNode, 'scope_default', '', diagnostics, { value: 0 }, executionContext)
      : []
    const scopes: CompositionScopeDescriptor[] = [{
      name: 'scope_default',
      path: 'scope_default',
      parentPath: null,
      activationOverride: activation,
      effectiveActivation: defaultActivation,
      data: data.map(item => item.path ?? item.name),
      resources: resources.map(item => item.path),
      runtimes: [],
      children: [],
      sourceOrder: 0,
    }]
    const runtimes: CompositionRuntimeDescriptor[] = []
    const order = { value: resources.length + 1 }
    const conditions = createConditionState(executionContext)
    if (runtimesNode) {
      readRuntimes(
        runtimesNode,
        visibleData,
        diagnostics,
        data,
        runtimes,
        scopes,
        resources,
        '',
        'scope_default',
        defaultActivation,
        order,
        executionContext,
        conditions,
        {},
      )
    }
    scopes[0].runtimes = runtimes.filter(item => item.scopePath === 'scope_default').map(item => item.path)
    scopes[0].children = scopes.filter(item => item.parentPath === 'scope_default').map(item => item.path)
    // Исключённые enabledWhen элементы проверяются как обычные, чтобы ошибки не зависели от фасетов сборки.
    const allRuntimes = [...runtimes, ...conditions.excludedRuntimes]
    const runtimeNames = new Set(allRuntimes.map(item => item.name))
    const allHooks = hooksNode
      ? readHooks(hooksNode, runtimeNames, new Set(props.map(prop => prop.key)), allRuntimes, data, diagnostics)
      : []
    const scopeNames = new Set([
      ...scopes.filter(item => item.path !== 'scope_default').map(item => item.path),
      ...conditions.excludedScopes.keys(),
    ])
    const outputs = outputsNode ? readOutputs(outputsNode, runtimeNames, scopeNames, diagnostics) : []
    validateRuntimeConditions(allRuntimes, scopes, conditions, allHooks, outputs, diagnostics)
    // Hooks исключённых runtime удаляются вместе с ними.
    const excludedNames = new Set(conditions.excludedRuntimes.map(item => item.name))
    const hooks = allHooks.filter(hook => !hookRuntimeNames(hook).some(name => excludedNames.has(name)))

    if (!runtimesNode) {
      diagnostics.push(diagnostic('error', 'composition-source-runtimes-missing', 'defineComposition требует runtimes.', 'runtimes', definition))
    }
    validatePersistKeys(runtimes, diagnostics)
    validateBindingReferences(props, data, allRuntimes, diagnostics)
    validateRuntimeCycles(allRuntimes, allHooks, diagnostics)

    const document: CompositionSourceDocument = { dataMode, ...(includeMocks ? { includeMocks } : {}), activation, props, previewProps, data, resources, scopes, runtimes, hooks, outputs }
    const hasErrors = diagnostics.some(item => item.severity === 'error')
    return {
      ast,
      document: hasErrors ? null : document,
      artifact: hasErrors
        ? null
        : {
            type: 'composition',
            sourceVersion,
            ...document,
            i18nResources: [],
            graph: buildRuntimeGraph(document),
          },
      metadata,
      diagnostics,
    }
  }
  catch (error: any) {
    diagnostics.push(diagnostic('error', 'composition-source-parse-error', `Не удалось распарсить Composition source: ${error?.message ?? error}`))
    return { ast: null, document: null, artifact: null, metadata: {}, diagnostics }
  }
}

// Строит normalized graph отдельно от source AST, чтобы runtime не интерпретировал DSL.
export function buildRuntimeGraph(document: CompositionSourceDocument): CompositionRuntimeGraph {
  const inputs = document.runtimes.flatMap(runtime => Object.entries(runtime.props).map(([targetProp, source]) => ({
    targetRuntime: runtime.name,
    targetProp,
    source,
  })))
  const dataInputs = document.runtimes.flatMap(runtime => Object.entries(runtime.dataBindings ?? {}).map(([targetData, sourceData]) => ({
    targetRuntime: runtime.name,
    targetData,
    sourceData,
  })))
  const updates = document.hooks.flatMap((hook, index) => hook.kind === 'change'
    ? [{
        id: `hook:${index}:${formatChangeSource(hook.source)}->${hook.target}`,
        source: hook.source,
        targetRuntime: hook.target,
        updateKind: 'run' as const,
        debounceMs: hook.debounceMs,
      }]
    : [])
  const successes = document.hooks.flatMap((hook, index) => hook.kind === 'success'
    ? [{
        id: `hook:${index}:${hook.runtime}:success->${hook.target}`,
        sourceRuntime: hook.runtime,
        targetRuntime: hook.target,
        updateKind: 'run' as const,
      }]
    : [])
  const mounts = document.hooks.flatMap(hook => hook.kind === 'mount'
    ? [{ targetRuntime: hook.target, updateKind: 'run' as const }]
    : [])
  const publications = document.runtimes.flatMap(runtime => runtime.storeTo.flatMap((publication, publicationIndex) => (
    Object.entries(publication.fields).map(([targetPath, sourceOutput]) => ({
      id: `store:${runtime.name}:${publicationIndex}:${sourceOutput}->${publication.data}.${targetPath}`,
      sourceRuntime: runtime.name,
      sourceOutput,
      targetData: publication.data,
      targetPath,
    }))
  )))
  const events = document.hooks.flatMap((hook, index) => hook.kind === 'event'
    ? [{ ...hook, id: `hook:${index}:${hook.runtime}:${hook.event}:${hook.effect.kind}` }]
    : [])
  return { inputs, dataInputs, updates, successes, publications, mounts, events }
}

function findDefineComposition(ast: t.File): t.CallExpression | null {
  for (const statement of ast.program.body) {
    if (!t.isExpressionStatement(statement)) {
      continue
    }
    const expression = unwrapExpression(statement.expression)
    if (t.isCallExpression(expression) && t.isIdentifier(expression.callee, { name: 'defineComposition' })) {
      return expression
    }
  }
  return null
}

function validateRootProperties(node: t.ObjectExpression, diagnostics: DiagnosticDraft[]): void {
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed) {
      diagnostics.push(diagnostic('error', 'composition-source-property', 'defineComposition допускает только обычные properties.', 'defineComposition', property))
      continue
    }
    const name = propertyName(property.key)
    if (name !== 'metadata' && name !== 'dataMode' && name !== 'includeMocks' && name !== 'activateOn' && name !== 'props' && name !== 'previewProps' && name !== 'data' && name !== 'resources' && name !== 'runtimes' && name !== 'hooks' && name !== 'outputs') {
      diagnostics.push(diagnostic('error', 'composition-source-property-unsupported', `Свойство "${name ?? ''}" не поддерживается Composition v1.`, name ?? 'defineComposition', property))
    }
  }
}

// Читает статический Composition data mode override.
function readDataMode(
  raw: t.Expression,
  diagnostics: DiagnosticDraft[],
): EndgeDataMode | null {
  const value = unwrapExpression(raw)
  if (!t.isStringLiteral(value) || (value.value !== 'mock' && value.value !== 'live')) {
    diagnostics.push(diagnostic(
      'error',
      'composition-source-data-mode',
      'dataMode должен быть строкой "mock" или "live".',
      'dataMode',
      value,
    ))
    return null
  }
  return value.value
}

// Читает статический признак обязательной поставки Mock-данных.
function readIncludeMocks(raw: t.Expression, diagnostics: DiagnosticDraft[]): boolean {
  const value = unwrapExpression(raw)
  if (!t.isBooleanLiteral(value)) {
    diagnostics.push(diagnostic(
      'error',
      'composition-source-include-mocks',
      'includeMocks должен быть true или false.',
      'includeMocks',
      value,
    ))
    return false
  }
  return value.value
}

function readProps(
  raw: t.Expression,
  source: string,
  diagnostics: DiagnosticDraft[],
): SourceFieldDefinition[] {
  const expression = unwrapExpression(raw)
  if (!t.isCallExpression(expression) || !t.isIdentifier(expression.callee, { name: 'defineProps' })) {
    diagnostics.push(diagnostic('error', 'composition-source-props-shape', 'props должен иметь вид defineProps({...}).', 'props', expression))
    return []
  }
  const definition = expression.arguments[0]
  if (!definition || !t.isObjectExpression(definition) || expression.arguments.length !== 1) {
    diagnostics.push(diagnostic('error', 'composition-source-props-definition', 'defineProps(...) принимает один object literal.', 'props', expression))
    return []
  }

  const props: SourceFieldDefinition[] = []
  const declared = new Set<string>()
  for (const property of definition.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-prop-property', 'defineProps допускает только обычные properties.', 'props', property))
      continue
    }
    const key = propertyName(property.key)
    if (!key || declared.has(key)) {
      diagnostics.push(diagnostic('error', 'composition-prop-duplicate', `Prop "${key ?? ''}" объявлен повторно.`, `props.${key ?? ''}`, property))
      continue
    }
    declared.add(key)
    const compiled = compileSourceField(key, property.value, source, diagnostics, `props.${key}`)
    if (!compiled) {
      continue
    }
    if (compiled.defaultSource) {
      diagnostics.push(diagnostic(
        'error',
        'composition-prop-default-source-unsupported',
        'Composition prop не поддерживает field().from(...); используйте static .default(...).',
        `props.${key}.from`,
        property.value,
      ))
    }
    props.push(compiled.field)
  }
  return props
}

function readPreviewProps(
  raw: t.Expression,
  propNames: ReadonlySet<string>,
  diagnostics: DiagnosticDraft[],
): CompositionPreviewProps | null {
  const expression = unwrapExpression(raw)
  if (!t.isCallExpression(expression) || !t.isIdentifier(expression.callee, { name: 'definePreviewProps' })) {
    diagnostics.push(diagnostic('warning', 'composition-preview-props-shape', 'previewProps должен иметь вид definePreviewProps({...}).', 'previewProps', expression))
    return null
  }
  const definition = expression.arguments[0]
  if (!definition || !t.isObjectExpression(definition) || expression.arguments.length !== 1) {
    diagnostics.push(diagnostic('warning', 'composition-preview-props-definition', 'definePreviewProps(...) принимает один object literal с preview-значениями props.', 'previewProps', expression))
    return null
  }

  const previewProps: CompositionPreviewProps = {}
  const declared = new Set<string>()
  for (const property of definition.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('warning', 'composition-preview-prop-property', 'definePreviewProps допускает только обычные properties.', 'previewProps', property))
      continue
    }
    const key = propertyName(property.key)
    if (!key || declared.has(key)) {
      diagnostics.push(diagnostic('warning', 'composition-preview-prop-duplicate', `Preview prop "${key ?? ''}" объявлен повторно.`, `previewProps.${key ?? ''}`, property))
      continue
    }
    declared.add(key)
    if (!propNames.has(key)) {
      diagnostics.push(diagnostic('warning', 'composition-preview-prop-unknown', `Composition не объявляет prop "${key}". Preview-значение проигнорировано.`, `previewProps.${key}`, property))
      continue
    }

    const value = unwrapExpression(property.value)
    if (t.isCallExpression(value) && t.isIdentifier(value.callee, { name: 'mock' })) {
      const identity = readStringArgument(value, 0)
      if (!identity || value.arguments.length !== 1) {
        diagnostics.push(diagnostic('warning', 'composition-preview-prop-mock', 'mock(identity) требует одну непустую строку.', `previewProps.${key}`, value))
        continue
      }
      previewProps[key] = { kind: 'mock', identity }
      continue
    }

    const literal = staticValue(value)
    if (!literal.ok) {
      diagnostics.push(diagnostic('warning', 'composition-preview-prop-value', 'Preview prop принимает только static JSON value или mock(identity).', `previewProps.${key}`, value))
      continue
    }
    previewProps[key] = { kind: 'literal', value: literal.value as CompositionPreviewLiteral }
  }
  return previewProps
}

function readActivation(
  raw: t.Node | null | undefined,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): CompositionActivationDescriptor | null {
  const expression = raw && t.isExpression(raw) ? unwrapExpression(raw) : null
  if (!expression || !t.isCallExpression(expression) || !t.isIdentifier(expression.callee)) {
    diagnostics.push(diagnostic('error', 'composition-activation-shape', 'Activation должен иметь вид startup() или manual().', sourcePath, raw ?? undefined))
    return null
  }
  const mode = expression.callee.name
  if ((mode !== 'startup' && mode !== 'manual') || expression.arguments.length) {
    diagnostics.push(diagnostic('error', 'composition-activation-kind', 'Activation поддерживает только startup() или manual() без аргументов.', sourcePath, expression))
    return null
  }
  return { mode }
}

function validateScopeProperties(node: t.ObjectExpression, diagnostics: DiagnosticDraft[], path: string): void {
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed) {
      diagnostics.push(diagnostic('error', 'composition-scope-property', `Scope "${path}" допускает только обычные properties.`, `runtimes.${path}`, property))
      continue
    }
    const name = propertyName(property.key)
    if (name !== 'data' && name !== 'resources' && name !== 'runtimes') {
      diagnostics.push(diagnostic('error', 'composition-scope-property-unsupported', `Свойство "${name ?? ''}" не поддерживается внутри scope.`, `runtimes.${path}.${name ?? ''}`, property))
    }
  }
}

function readResources(
  node: t.ObjectExpression,
  scopePath: string,
  publicPrefix: string,
  diagnostics: DiagnosticDraft[],
  order: { value: number },
  executionContext: Readonly<Record<string, string>>,
): CompositionResourceDescriptor[] {
  const resources: CompositionResourceDescriptor[] = []
  const declared = new Set<string>()
  let hasOperationHistory = false
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-resource-property', 'resources допускает только обычные properties.', 'resources', property))
      continue
    }
    const name = propertyName(property.key)
    const expression = unwrapExpression(property.value)
    const path = publicPrefix ? `${publicPrefix}.${name ?? ''}` : String(name ?? '')
    if (!name || declared.has(name)) {
      diagnostics.push(diagnostic('error', 'composition-resource-duplicate', `Resource "${name ?? ''}" объявлен повторно.`, `resources.${path}`, property))
      continue
    }
    declared.add(name)
    if (t.isCallExpression(expression) && isSharedResourceExpression(expression)) {
      const shared = readSharedResource(expression, diagnostics, `resources.${path}`, executionContext)
      if (shared) {
        resources.push({ name, path, scopePath, kind: 'module-resource', ...shared, sourceOrder: order.value++ })
      }
      continue
    }
    if (t.isCallExpression(expression) && t.isIdentifier(expression.callee)
      && ['module', 'contextSwitch'].includes(expression.callee.name)) {
      const reference = readModuleResource(expression, diagnostics, `resources.${path}`, executionContext)
      if (reference) {
        resources.push({ name, path, scopePath, kind: 'module', ...reference, sourceOrder: order.value++ })
      }
      continue
    }
    if (
      !t.isCallExpression(expression)
      || !t.isIdentifier(expression.callee)
      || (expression.callee.name !== 'style' && expression.callee.name !== 'i18n' && expression.callee.name !== 'operationHistory')
    ) {
      diagnostics.push(diagnostic('error', 'composition-resource-kind', `Resource "${path}" должен иметь вид style(identity), i18n(identity), operationHistory(options), resource('module:export') или module(identity, version).`, `resources.${path}`, expression))
      continue
    }
    const kind = expression.callee.name
    if (kind === 'operationHistory') {
      if (hasOperationHistory) {
        diagnostics.push(diagnostic('error', 'composition-operation-history-conflict', `В scope "${scopePath}" разрешена только одна operationHistory.`, `resources.${path}`, expression))
        continue
      }
      hasOperationHistory = true
      const options = expression.arguments[0]
      let limit = 20
      let limitConfigurationPath: string | null = null
      let shortcuts: OperationHistoryShortcutDescriptor[] | null = null
      if (options != null) {
        if (!t.isObjectExpression(options)) {
          diagnostics.push(diagnostic('error', 'composition-operation-history-options', 'operationHistory принимает options object.', `resources.${path}`, expression))
        }
        else {
          const limitNode = propertyValue(options, 'limit')
          if (limitNode) {
            const value = unwrapExpression(limitNode)
            if (t.isNumericLiteral(value) && Number.isFinite(value.value) && value.value > 0) {
              limit = Math.floor(value.value)
            }
            else if (readConfigurationValuePath(value)) {
              limitConfigurationPath = readConfigurationValuePath(value)
            }
            else { diagnostics.push(diagnostic('error', 'composition-operation-history-limit', 'operationHistory.limit должен быть положительным числом.', `resources.${path}.limit`, value)) }
          }
          const shortcutsNode = propertyValue(options, 'shortcuts')
          if (shortcutsNode) {
            shortcuts = readOperationHistoryShortcuts(shortcutsNode, `resources.${path}.shortcuts`, diagnostics)
          }
        }
      }
      resources.push({
        name,
        path,
        scopePath,
        kind: 'operation-history',
        operationHistory: { limit, limitConfigurationPath, shortcuts },
        sourceOrder: order.value++,
      })
      continue
    }
    const identity = readStringArgument(expression, 0)
    if (!identity || expression.arguments.length !== 1) {
      diagnostics.push(diagnostic('error', `composition-resource-${kind}-identity`, `${kind === 'style' ? 'Style' : 'I18n'} resource "${path}" требует один identity.`, `resources.${path}`, expression))
      continue
    }
    resources.push({
      name,
      path,
      scopePath,
      kind,
      identity,
      sourceOrder: order.value++,
    })
  }
  return resources
}

function readModuleResource(
  expression: t.CallExpression,
  diagnostics: DiagnosticDraft[],
  path: string,
  executionContext: Readonly<Record<string, string>>,
) {
  if (!t.isIdentifier(expression.callee, { name: 'contextSwitch' })) {
    return readModuleReference(expression, diagnostics, path)
  }
  const definition = readContextSwitchDefinition(expression, diagnostics, path)
  if (!definition) {
    return null
  }
  const { defaultExpression, branches } = definition
  const fallback = readModuleReference(defaultExpression, diagnostics, `${path}.default`)
  const alternatives = branches.map((branch, index) => readModuleReference(branch.use, diagnostics, `${path}.cases.${index}.use`))
  const selectedIndex = selectContextCase(branches, executionContext)
  const selected = selectedIndex == null ? fallback : alternatives[selectedIndex]
  return selected
    ? { ...selected, contextSwitch: { default: fallback, cases: branches.map((branch, index) => ({ when: branch.when, reference: alternatives[index] ?? null })) } }
    : null
}

// resource('module:export') or contextSwitch whose default is such a call.
function isSharedResourceExpression(expression: t.CallExpression): boolean {
  if (t.isIdentifier(expression.callee, { name: 'resource' })) {
    return true
  }
  if (!t.isIdentifier(expression.callee, { name: 'contextSwitch' })) {
    return false
  }
  const definition = expression.arguments[0]
  const fallback = definition && t.isObjectExpression(definition) ? propertyValue(definition, 'default') : null
  const node = fallback ? unwrapExpression(fallback) : null
  return !!node && t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'resource' })
}

function readSharedResource(
  expression: t.CallExpression,
  diagnostics: DiagnosticDraft[],
  path: string,
  executionContext: Readonly<Record<string, string>>,
): { reference: string, contextSwitch?: { default: string | null, cases: Array<{ when: Readonly<Record<string, string>>, reference: string | null }> } } | null {
  if (!t.isIdentifier(expression.callee, { name: 'contextSwitch' })) {
    const reference = readSharedResourceReference(expression, diagnostics, path)
    return reference ? { reference } : null
  }
  const definition = readContextSwitchDefinition(expression, diagnostics, path)
  if (!definition) {
    return null
  }
  const fallback = readSharedResourceReference(definition.defaultExpression, diagnostics, `${path}.default`)
  const alternatives = definition.branches.map((branch, index) => readSharedResourceReference(branch.use, diagnostics, `${path}.cases.${index}.use`))
  const selectedIndex = selectContextCase(definition.branches, executionContext)
  const selected = selectedIndex == null ? fallback : alternatives[selectedIndex]
  return selected
    ? { reference: selected, contextSwitch: { default: fallback, cases: definition.branches.map((branch, index) => ({ when: branch.when, reference: alternatives[index] ?? null })) } }
    : null
}

// Reads resource('module:export'). The module identity is the first segment.
function readSharedResourceReference(raw: t.Expression, diagnostics: DiagnosticDraft[], path: string): string | null {
  const call = unwrapExpression(raw)
  if (t.isCallExpression(call) && t.isIdentifier(call.callee, { name: 'resource' }) && call.arguments.length === 1) {
    const reference = readStringArgument(call, 0)
    if (reference && parseModuleResourceReference(reference)) {
      return reference
    }
  }
  diagnostics.push(diagnostic('error', 'composition-resource-reference', 'Используйте resource(\'module:export\') с идентификатором модуля и экспорта.', path, call))
  return null
}

function readModuleReference(raw: t.Expression, diagnostics: DiagnosticDraft[], path: string) {
  const call = unwrapExpression(raw)
  if (t.isCallExpression(call) && t.isIdentifier(call.callee, { name: 'module' }) && call.arguments.length === 2) {
    const identity = readStringArgument(call, 0)
    const version = readStringArgument(call, 1)
    if (identity && version && isModuleReference(identity, version)) {
      return { identity, version }
    }
  }
  diagnostics.push(diagnostic('error', 'composition-resource-module', 'Используйте module(identity, version) с точной версией SemVer.', path, call))
  return null
}

function readOperationHistoryShortcuts(
  node: t.Expression,
  path: string,
  diagnostics: DiagnosticDraft[],
): OperationHistoryShortcutDescriptor[] | null {
  const expression = unwrapExpression(node)
  if (!t.isArrayExpression(expression)) {
    diagnostics.push(diagnostic('error', 'composition-operation-history-shortcuts', 'operationHistory.shortcuts должен быть массивом onShortcut(...).undo()/redo().', path, expression))
    return null
  }
  const result: OperationHistoryShortcutDescriptor[] = []
  for (let index = 0; index < expression.elements.length; index += 1) {
    const item = expression.elements[index]
    const itemPath = `${path}.${index}`
    if (!item || t.isSpreadElement(item)) {
      diagnostics.push(diagnostic('error', 'composition-operation-history-shortcut', 'Shortcut должен иметь вид onShortcut(triggerSet).undo() или .redo().', itemPath, item ?? expression))
      continue
    }
    const call = unwrapExpression(item)
    const commandMember = t.isCallExpression(call) ? unwrapExpression(call.callee as t.Expression) : null
    const command = commandMember && t.isMemberExpression(commandMember) && !commandMember.computed && t.isIdentifier(commandMember.property)
      ? commandMember.property.name
      : null
    const onShortcutCall = commandMember && t.isMemberExpression(commandMember)
      ? unwrapExpression(commandMember.object as t.Expression)
      : null
    if (
      (command !== 'undo' && command !== 'redo')
      || !t.isCallExpression(onShortcutCall)
      || !t.isIdentifier(onShortcutCall.callee, { name: 'onShortcut' })
      || onShortcutCall.arguments.length !== 1
      || !t.isExpression(onShortcutCall.arguments[0])
    ) {
      diagnostics.push(diagnostic('error', 'composition-operation-history-shortcut', 'Shortcut должен иметь вид onShortcut(triggerSet).undo() или .redo().', itemPath, call))
      continue
    }
    const triggerSetNode = unwrapExpression(onShortcutCall.arguments[0])
    const configurationPath = readConfigurationValuePath(triggerSetNode)
    if (configurationPath) {
      result.push({ command, triggerSet: { kind: 'configuration', path: configurationPath } })
      continue
    }
    const literal = readStaticJSON(triggerSetNode)
    const normalized = normalizeComponentSFCInteractionTriggers(literal)
    if (!Array.isArray(literal) || normalized.length !== literal.length) {
      diagnostics.push(diagnostic('error', 'composition-operation-history-trigger-set', 'onShortcut принимает ссылку $configuration.path или статический TriggerSet.', itemPath, triggerSetNode))
      continue
    }
    result.push({ command, triggerSet: { kind: 'literal', value: normalized } })
  }
  return result
}

function readConfigurationValuePath(node: t.Expression): string | null {
  const segments: string[] = []
  let current: t.Expression = node
  while (t.isMemberExpression(current) && !current.computed && t.isIdentifier(current.property)) {
    segments.unshift(current.property.name)
    current = unwrapExpression(current.object as t.Expression)
  }
  if (!t.isIdentifier(current) || !current.name.startsWith('$') || current.name.length < 2) {
    return null
  }
  segments.unshift(current.name.slice(1))
  return segments.join('.')
}

function readStaticJSON(node: t.Expression): unknown {
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) {
    return node.value
  }
  if (t.isNullLiteral(node)) {
    return null
  }
  if (t.isArrayExpression(node)) {
    const result: unknown[] = []
    for (const element of node.elements) {
      if (!element || t.isSpreadElement(element)) {
        return undefined
      }
      const value = readStaticJSON(unwrapExpression(element))
      if (value === undefined) {
        return undefined
      }
      result.push(value)
    }
    return result
  }
  if (t.isObjectExpression(node)) {
    const result: Record<string, unknown> = {}
    for (const property of node.properties) {
      if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
        return undefined
      }
      const key = propertyName(property.key)
      if (!key) {
        return undefined
      }
      const value = readStaticJSON(unwrapExpression(property.value))
      if (value === undefined) {
        return undefined
      }
      result[key] = value
    }
    return result
  }
  return undefined
}

function readData(
  node: t.ObjectExpression,
  scopePath: string,
  publicPrefix: string,
  diagnostics: DiagnosticDraft[],
  allowStore: boolean,
): CompositionDataDescriptor[] {
  const data: CompositionDataDescriptor[] = []
  const declared = new Set<string>()
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      continue
    }
    const name = propertyName(property.key)
    const path = publicPrefix ? `${publicPrefix}.${name ?? ''}` : String(name ?? '')
    const chain = memberChain(property.value)
    if (!name || !chain || !t.isIdentifier(chain.base.callee)) {
      diagnostics.push(diagnostic('error', 'composition-data-shape', 'data entry должен быть store(identity) или vocab(identity).', `data.${path}`, property))
      continue
    }
    if (declared.has(name)) {
      diagnostics.push(diagnostic('error', 'composition-data-duplicate', `Data alias "${name}" объявлен повторно.`, `data.${path}`, property))
      continue
    }
    const kind = chain.base.callee.name
    if (kind !== 'store' && kind !== 'vocab') {
      diagnostics.push(diagnostic('error', 'composition-data-kind', `Data kind "${kind}" не поддерживается.`, `data.${path}`, chain.base))
      continue
    }
    if (kind === 'store' && !allowStore) {
      diagnostics.push(diagnostic('error', 'composition-scope-store-unsupported', `Store data "${path}" пока поддерживается только в корневом data Composition.`, `data.${path}`, chain.base))
      continue
    }
    const identity = readStringArgument(chain.base, 0)
    if (!identity) {
      diagnostics.push(diagnostic('error', 'composition-data-identity', `Data "${path}" требует identity.`, `data.${path}`, chain.base))
      continue
    }

    let resolution: CompositionDataDescriptor['resolution'] = kind === 'store' ? 'contextual' : undefined
    let slot: string | null = null
    let policy: VocabLoadPolicy | undefined = kind === 'vocab'
      ? { ...DEFAULT_VOCAB_LOAD_POLICY }
      : undefined
    const resolutionModifiers = chain.modifiers.filter(item => ['contextual', 'isolated', 'injected'].includes(item.name))
    if (resolutionModifiers.length > 1) {
      diagnostics.push(diagnostic(
        'error',
        'composition-data-resolution-conflict',
        `Store data "${name}" имеет несколько resolution modifiers.`,
        `data.${path}`,
        resolutionModifiers[1]?.call,
      ))
    }
    for (const modifier of chain.modifiers) {
      if (kind === 'vocab') {
        if (modifier.name !== 'policy') {
          diagnostics.push(diagnostic('error', 'composition-vocab-method', `.${modifier.name}(...) не поддерживается Vocab data descriptor.`, `data.${path}`, modifier.call))
          continue
        }
        if (chain.modifiers.filter(item => item.name === 'policy').length > 1) {
          diagnostics.push(diagnostic('error', 'composition-vocab-policy-duplicate', '.policy(...) объявлен повторно.', `data.${path}.policy`, modifier.call))
          continue
        }
        policy = readVocabPolicy(modifier.call, diagnostics, `data.${path}.policy`)
        continue
      }
      if (modifier.name === 'contextual' || modifier.name === 'isolated' || modifier.name === 'injected') {
        if (modifier.call.arguments.length) {
          diagnostics.push(diagnostic('error', 'composition-data-resolution-arguments', `.${modifier.name}() не принимает аргументы.`, `data.${path}.${modifier.name}`, modifier.call))
          continue
        }
        if (resolutionModifiers.length === 1) {
          resolution = modifier.name
        }
        continue
      }
      if (modifier.name === 'slot') {
        const value = readStringArgument(modifier.call, 0)
        if (!value || modifier.call.arguments.length !== 1) {
          diagnostics.push(diagnostic('error', 'composition-data-slot', '.slot(name) требует одну непустую строку.', `data.${path}.slot`, modifier.call))
        }
        else if (slot) {
          diagnostics.push(diagnostic('error', 'composition-data-slot-duplicate', '.slot(name) объявлен повторно.', `data.${path}.slot`, modifier.call))
        }
        else { slot = value }
        continue
      }
      diagnostics.push(diagnostic('error', 'composition-data-method', `.${modifier.name}(...) не поддерживается Store data descriptor.`, `data.${path}`, modifier.call))
    }

    data.push({
      name,
      path,
      scopePath,
      kind,
      identity,
      ...(resolution ? { resolution } : {}),
      ...(slot ? { slot } : {}),
      ...(policy ? { policy } : {}),
    })
    declared.add(name)
  }
  return data
}

function readVocabPolicy(
  call: t.CallExpression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): VocabLoadPolicy {
  const argument = call.arguments[0]
  if (call.arguments.length !== 1 || !argument || !t.isObjectExpression(argument)) {
    diagnostics.push(diagnostic('error', 'composition-vocab-policy-shape', '.policy(...) принимает один object literal.', sourcePath, call))
    return { ...DEFAULT_VOCAB_LOAD_POLICY }
  }
  const value = staticValue(argument)
  if (!value.ok || !value.value || typeof value.value !== 'object' || Array.isArray(value.value)) {
    diagnostics.push(diagnostic('error', 'composition-vocab-policy-static', 'Vocab policy должна содержать только static values.', sourcePath, argument))
    return { ...DEFAULT_VOCAB_LOAD_POLICY }
  }
  const raw = value.value as Record<string, unknown>
  const allowed = new Set(['strategy', 'maxAgeMs', 'onError'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      diagnostics.push(diagnostic('error', 'composition-vocab-policy-property', `Vocab policy property "${key}" не поддерживается.`, `${sourcePath}.${key}`, argument))
    }
  }
  const strategy = raw.strategy ?? DEFAULT_VOCAB_LOAD_POLICY.strategy
  const maxAgeMs = raw.maxAgeMs === undefined ? DEFAULT_VOCAB_LOAD_POLICY.maxAgeMs : raw.maxAgeMs
  const onError = raw.onError ?? DEFAULT_VOCAB_LOAD_POLICY.onError
  if (strategy !== 'cache-first' && strategy !== 'network-first' && strategy !== 'stale-while-revalidate') {
    diagnostics.push(diagnostic('error', 'composition-vocab-policy-strategy', `Vocab strategy "${String(strategy)}" не поддерживается.`, `${sourcePath}.strategy`, argument))
  }
  if (maxAgeMs !== null && (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs) || maxAgeMs < 0)) {
    diagnostics.push(diagnostic('error', 'composition-vocab-policy-max-age', 'maxAgeMs должен быть неотрицательным числом или null.', `${sourcePath}.maxAgeMs`, argument))
  }
  if (onError !== 'fail' && onError !== 'use-cache') {
    diagnostics.push(diagnostic('error', 'composition-vocab-policy-on-error', `Vocab onError "${String(onError)}" не поддерживается.`, `${sourcePath}.onError`, argument))
  }
  return {
    strategy: strategy === 'network-first' || strategy === 'stale-while-revalidate' ? strategy : 'cache-first',
    maxAgeMs: typeof maxAgeMs === 'number' && Number.isFinite(maxAgeMs) && maxAgeMs >= 0 ? maxAgeMs : maxAgeMs === null ? null : null,
    onError: onError === 'use-cache' ? 'use-cache' : 'fail',
  }
}

function readRuntimes(
  node: t.ObjectExpression,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  data: CompositionDataDescriptor[],
  runtimes: CompositionRuntimeDescriptor[],
  scopes: CompositionScopeDescriptor[],
  resources: CompositionResourceDescriptor[],
  publicPrefix: string,
  ownerScopePath: string,
  ownerActivation: CompositionActivationDescriptor,
  order: { value: number },
  executionContext: Readonly<Record<string, string>>,
  conditions: CompositionConditionState,
  ownerCondition: Readonly<Record<string, string>> | null,
): void {
  const declared = new Set<string>()
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-runtime-property', 'runtimes допускает только обычные object properties.', 'runtimes', property))
      continue
    }
    const name = propertyName(property.key)
    if (!name) {
      continue
    }
    if (declared.has(name)) {
      diagnostics.push(diagnostic('error', 'composition-runtime-duplicate', `Runtime или scope "${name}" объявлен повторно.`, `runtimes.${name}`, property))
      continue
    }
    declared.add(name)
    const chain = memberChain(property.value)
    if (chain && t.isIdentifier(chain.base.callee, { name: 'scope' })) {
      const path = publicPrefix ? `${publicPrefix}.${name}` : name
      const definition = chain.base.arguments[0]
      if (!definition || !t.isObjectExpression(definition)) {
        diagnostics.push(diagnostic('error', 'composition-scope-shape', `Scope "${path}" должен иметь вид scope({ data, resources, runtimes }).`, `runtimes.${path}`, property.value))
        continue
      }
      let activationOverride: CompositionActivationDescriptor | null = null
      let enabledWhen: Record<string, string> | undefined
      let activateWhen: CompositionBindingValue | undefined
      let activateOnCall: t.CallExpression | null = null
      for (const modifier of chain.modifiers) {
        if (modifier.name === 'enabledWhen') {
          enabledWhen = readEnabledWhen(modifier.call, enabledWhen, diagnostics, `runtimes.${path}.enabledWhen`)
          continue
        }
        if (modifier.name === 'activateWhen') {
          activateWhen = readActivateWhen(modifier.call, activateWhen, visibleData, diagnostics, `runtimes.${path}`)
          continue
        }
        if (modifier.name !== 'activateOn') {
          diagnostics.push(diagnostic('error', 'composition-scope-method', `Scope method ".${modifier.name}" не поддерживается.`, `runtimes.${path}`, modifier.call))
          continue
        }
        activateOnCall = modifier.call
        activationOverride = readActivation(modifier.call.arguments[0], diagnostics, `runtimes.${path}.activateOn`)
      }
      validateScopeProperties(definition, diagnostics, path)
      reportActivationConflict(activateOnCall, activateWhen, diagnostics, `runtimes.${path}`)
      const condition = mergeConditions(ownerCondition, enabledWhen, diagnostics, `runtimes.${path}.enabledWhen`)
      const enabled = isConditionEnabled(condition, conditions, diagnostics, `runtimes.${path}.enabledWhen`, property.value)
      // Исключённый scope разбирается в отдельные массивы: ошибки видны, но в программу он не попадает.
      const sink = enabled
        ? { data, runtimes, scopes, resources }
        : { data: [] as CompositionDataDescriptor[], runtimes: [] as CompositionRuntimeDescriptor[], scopes: [] as CompositionScopeDescriptor[], resources: [] as CompositionResourceDescriptor[] }
      // activateWhen делает scope manual для owner; содержимое стартует вместе с ним.
      const effectiveActivation: CompositionActivationDescriptor = activateWhen ? { mode: 'manual' } : activationOverride ?? ownerActivation
      const innerActivation: CompositionActivationDescriptor = activateWhen ? { mode: 'startup' } : effectiveActivation
      const scopeDataNode = propertyValue(definition, 'data')
      const scopeResourcesNode = propertyValue(definition, 'resources')
      const scopeRuntimesNode = propertyValue(definition, 'runtimes')
      if (scopeDataNode && !t.isObjectExpression(scopeDataNode)) {
        diagnostics.push(diagnostic('error', 'composition-scope-data-shape', `data scope "${path}" должен быть object literal.`, `runtimes.${path}.data`, scopeDataNode))
      }
      if (scopeResourcesNode && !t.isObjectExpression(scopeResourcesNode)) {
        diagnostics.push(diagnostic('error', 'composition-scope-resources-shape', `resources scope "${path}" должен быть object literal.`, `runtimes.${path}.resources`, scopeResourcesNode))
      }
      if (scopeRuntimesNode && !t.isObjectExpression(scopeRuntimesNode)) {
        diagnostics.push(diagnostic('error', 'composition-scope-runtimes-shape', `runtimes scope "${path}" должен быть object literal.`, `runtimes.${path}.runtimes`, scopeRuntimesNode))
      }
      const ownedResources = t.isObjectExpression(scopeResourcesNode)
        ? readResources(scopeResourcesNode, path, path, diagnostics, order, executionContext)
        : []
      const ownedData = t.isObjectExpression(scopeDataNode)
        ? readData(scopeDataNode, path, path, diagnostics, false)
        : []
      const acceptedData: CompositionDataDescriptor[] = []
      const scopeVisibleData = new Map(visibleData)
      for (const descriptor of ownedData) {
        if (scopeVisibleData.has(descriptor.name)) {
          diagnostics.push(diagnostic(
            'error',
            'composition-scope-data-shadow',
            `Data alias "${descriptor.name}" уже объявлен в родительском scope и не может быть переопределен.`,
            `runtimes.${path}.data.${descriptor.name}`,
            scopeDataNode ?? definition,
          ))
          continue
        }
        scopeVisibleData.set(descriptor.name, descriptor.path ?? descriptor.name)
        sink.data.push(descriptor)
        acceptedData.push(descriptor)
      }
      sink.resources.push(...ownedResources)
      const scope: CompositionScopeDescriptor = {
        name,
        path,
        parentPath: ownerScopePath,
        activationOverride,
        effectiveActivation,
        ...(condition && Object.keys(condition).length ? { enabledWhen: condition } : {}),
        ...(activateWhen ? { activateWhen } : {}),
        data: acceptedData.map(item => item.path ?? item.name),
        resources: ownedResources.map(item => item.path),
        runtimes: [],
        children: [],
        sourceOrder: order.value++,
      }
      sink.scopes.push(scope)
      if (t.isObjectExpression(scopeRuntimesNode)) {
        readRuntimes(
          scopeRuntimesNode,
          scopeVisibleData,
          diagnostics,
          sink.data,
          sink.runtimes,
          sink.scopes,
          sink.resources,
          path,
          path,
          innerActivation,
          order,
          executionContext,
          conditions,
          condition,
        )
      }
      scope.runtimes = sink.runtimes.filter(item => item.scopePath === path).map(item => item.path)
      scope.children = sink.scopes.filter(item => item.parentPath === path).map(item => item.path)
      if (!enabled) {
        conditions.excludedRuntimes.push(...sink.runtimes)
        for (const excluded of sink.scopes) {
          conditions.excludedScopes.set(excluded.path, excluded)
        }
      }
      continue
    }
    const path = publicPrefix ? `${publicPrefix}.${name}` : name
    const runtime = readRuntime(path, property.value, visibleData, diagnostics, ownerScopePath, ownerActivation, executionContext)
    if (runtime) {
      const condition = mergeConditions(ownerCondition, runtime.enabledWhen, diagnostics, `runtimes.${path}.enabledWhen`)
      if (condition && Object.keys(condition).length) {
        runtime.enabledWhen = condition
      }
      else {
        delete runtime.enabledWhen
      }
      if (isConditionEnabled(condition, conditions, diagnostics, `runtimes.${path}.enabledWhen`, property.value)) {
        runtimes.push(runtime)
      }
      else {
        conditions.excludedRuntimes.push(runtime)
      }
    }
  }
}

function readRuntime(
  name: string,
  raw: t.Expression,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  scopePath: string,
  ownerActivation: CompositionActivationDescriptor,
  executionContext: Readonly<Record<string, string>>,
): CompositionRuntimeDescriptor | null {
  const contextual = readContextSwitchRuntime(name, raw, visibleData, diagnostics, scopePath, ownerActivation, executionContext)
  if (contextual.handled) {
    return contextual.descriptor
  }
  const chain = memberChain(raw)
  if (!chain || !t.isIdentifier(chain.base.callee)) {
    diagnostics.push(diagnostic('error', 'composition-runtime-shape', `Runtime "${name}" должен начинаться с filter/query/component/composition/stream/filterView/controller(identity).`, `runtimes.${name}`, raw))
    return null
  }

  const rawKind = chain.base.callee.name
  const kind = (rawKind === 'filterView' ? 'filter-view' : rawKind) as CompositionRuntimeKind
  if (kind !== 'controller' && kind !== 'filter' && kind !== 'query' && kind !== 'component' && kind !== 'composition' && kind !== 'stream' && kind !== 'filter-view') {
    diagnostics.push(diagnostic('error', 'composition-runtime-kind', `Runtime kind "${rawKind}" не поддерживается.`, `runtimes.${name}`, chain.base))
    return null
  }
  const identity = readStringArgument(chain.base, 0)
  if (!identity) {
    diagnostics.push(diagnostic('error', 'composition-runtime-identity', `Runtime "${name}" требует identity/source runtime.`, `runtimes.${name}`, chain.base))
    return null
  }

  const descriptor: CompositionRuntimeDescriptor = {
    name,
    path: name,
    scopePath,
    sourceLocations: {
      runtime: sourceRange(raw),
      call: sourceRange(chain.base),
      withProps: null,
    },
    kind,
    identity,
    activationOverride: null,
    effectiveActivation: ownerActivation,
    props: {},
    dataBindings: {},
    storeTo: [],
  }

  let activateOnCall: t.CallExpression | null = null
  for (const modifier of chain.modifiers) {
    if (modifier.name === 'activateOn') {
      activateOnCall = modifier.call
      descriptor.activationOverride = readActivation(modifier.call.arguments[0], diagnostics, `runtimes.${name}.activateOn`)
      descriptor.effectiveActivation = descriptor.activationOverride ?? ownerActivation
      continue
    }
    if (modifier.name === 'isolateStartupErrors') {
      if (kind !== 'composition' || modifier.call.arguments.length || descriptor.isolateStartupErrors) {
        diagnostics.push(diagnostic('error', 'composition-isolate-startup-errors', '.isolateStartupErrors() допускается один раз без аргументов на вложенной Composition.', `runtimes.${name}`, modifier.call))
      }
      else {
        descriptor.isolateStartupErrors = true
      }
      continue
    }
    if (modifier.name === 'enabledWhen') {
      const condition = readEnabledWhen(modifier.call, descriptor.enabledWhen, diagnostics, `runtimes.${name}.enabledWhen`)
      if (condition) {
        descriptor.enabledWhen = condition
      }
      continue
    }
    if (modifier.name === 'activateWhen') {
      const condition = readActivateWhen(modifier.call, descriptor.activateWhen, visibleData, diagnostics, `runtimes.${name}`)
      if (condition) {
        descriptor.activateWhen = condition
      }
      continue
    }
    if (modifier.name === 'fields') {
      if (kind !== 'filter-view') {
        diagnostics.push(diagnostic('error', 'composition-fields-runtime-kind', '.fields(...) в v1 поддерживается только filterView(...).', `runtimes.${name}.fields`, modifier.call))
        continue
      }
      const fields = readStringArrayArgument(modifier.call, 0)
      if (!fields?.length) {
        diagnostics.push(diagnostic('error', 'composition-filter-fields-empty', '.fields([...]) требует непустой массив field keys.', `runtimes.${name}.fields`, modifier.call))
      }
      else { descriptor.fields = [...new Set(fields)] }
      continue
    }
    if (modifier.name === 'controls') {
      if (kind !== 'filter-view') {
        diagnostics.push(diagnostic('error', 'composition-controls-runtime-kind', '.controls(...) поддерживается только filterView(...).', `runtimes.${name}.controls`, modifier.call))
        continue
      }
      const config = modifier.call.arguments[0]
      if (!config || !t.isObjectExpression(config)) {
        diagnostics.push(diagnostic('error', 'composition-filter-view-controls-object', '.controls(...) принимает object literal.', `runtimes.${name}.controls`, modifier.call))
        continue
      }
      descriptor.controls = readFilterViewControls(config, diagnostics, `runtimes.${name}.controls`)
      continue
    }
    if (modifier.name === 'component') {
      if (kind !== 'filter-view') {
        diagnostics.push(diagnostic('error', 'composition-component-runtime-kind', '.component(...) поддерживается только filterView(...).', `runtimes.${name}.component`, modifier.call))
        continue
      }
      const identity = readStringArgument(modifier.call, 0)
      if (!identity) {
        diagnostics.push(diagnostic('error', 'composition-filter-view-component-identity', '.component(identity) требует identity.', `runtimes.${name}.component`, modifier.call))
      }
      else { descriptor.componentIdentity = identity }
      continue
    }
    if (modifier.name === 'persist') {
      if (kind !== 'filter' && kind !== 'component') {
        diagnostics.push(diagnostic('error', 'composition-persist-runtime-kind', '.persist(...) в v1 поддерживается только Filter и Component runtime.', `runtimes.${name}.persist`, modifier.call))
        continue
      }
      const config = modifier.call.arguments[0]
      const key = config && t.isObjectExpression(config) ? stringProperty(config, 'key') : null
      if (!key) {
        diagnostics.push(diagnostic('error', 'composition-persist-key', '.persist({ key }) требует непустой key.', `runtimes.${name}.persist`, modifier.call))
      }
      else { descriptor.persistKey = key }
      continue
    }
    if (modifier.name === 'withRenderers') {
      const config = modifier.call.arguments[0]
      const path = `runtimes.${name}.withRenderers`
      if (kind !== 'component' || modifier.call.arguments.length !== 1 || !t.isObjectExpression(config)) {
        diagnostics.push(diagnostic('error', 'composition-renderers-shape', '.withRenderers({...}) поддерживается только Component runtime.', path, modifier.call))
        continue
      }
      const renderers: NonNullable<CompositionRuntimeDescriptor['renderers']> = {}
      const rendererVariants: NonNullable<CompositionRuntimeDescriptor['rendererVariants']> = {}
      for (const property of config.properties) {
        const tag = t.isObjectProperty(property) && !property.computed ? propertyName(property.key) : undefined
        if (!isEndgeSFCRendererTag(tag) || !t.isObjectProperty(property) || !t.isExpression(property.value)) {
          diagnostics.push(diagnostic('error', 'composition-renderers-primitive', '.withRenderers(...) принимает заменяемые SFC-теги.', path, property))
          continue
        }
        const { selected, variants } = readRendererSelection(property.value, executionContext, diagnostics, `${path}.${tag}`)
        if (selected) {
          renderers[tag] = selected
        }
        if (variants.some(value => value.startsWith(MODULE_RESOURCE_SELECTION_PREFIX))) {
          rendererVariants[tag] = variants
        }
      }
      descriptor.renderers = renderers
      if (Object.keys(rendererVariants).length) {
        descriptor.rendererVariants = rendererVariants
      }
      continue
    }
    if (modifier.name === 'withProps') {
      if (kind === 'filter') {
        diagnostics.push(diagnostic(
          'error',
          'composition-filter-props-unsupported',
          'Filter runtime v1 не принимает .withProps(...).',
          `runtimes.${name}.withProps`,
          modifier.call,
        ))
        continue
      }
      const config = modifier.call.arguments[0]
      if (!config || !t.isObjectExpression(config)) {
        diagnostics.push(diagnostic('error', 'composition-props-object', '.withProps(...) принимает object literal.', `runtimes.${name}.withProps`, modifier.call))
        continue
      }
      descriptor.sourceLocations!.withProps = sourceRange(config)
      descriptor.props = resolveVisibleDataBindings(
        readBindings(config, diagnostics, `runtimes.${name}.withProps`),
        visibleData,
        diagnostics,
        `runtimes.${name}.withProps`,
      )
      continue
    }
    if (modifier.name === 'withDependencies') {
      const config = modifier.call.arguments[0]
      if (kind !== 'controller' || !config || !t.isObjectExpression(config)) {
        diagnostics.push(diagnostic('error', 'composition-controller-dependencies', '.withDependencies({...}) requires a controller runtime.', `runtimes.${name}`, modifier.call))
        continue
      }
      descriptor.controllerDependencies = {}
      for (
        const property of config.properties) {
        if (!t.isObjectProperty(property) || property.computed || !t.isObjectExpression(property.value)) {
          diagnostics.push(diagnostic('error', 'composition-controller-dependency-shape', 'Dependency must be a literal object.', `runtimes.${name}`, property))
          continue
        }
        const key = propertyName(property.key)
        const node = property.value
        const store = readDataTarget(propertyValue(node, 'store') ?? undefined)
        const path = stringProperty(node, 'path')
        const update = stringProperty(node, 'update')
        const query = stringProperty(node, 'query')
        const output = stringProperty(node, 'output')
        if (key && store && visibleData.has(store) && path && update && !query) {
          descriptor.controllerDependencies[key] = { store: visibleData.get(store)!, path, update }
        }
        else
          if (key && query && output && !store) {
            const fields = node.properties.map(property => t.isObjectProperty(property) ? propertyName(property.key) : null)
            if (fields.some(field => !field || !['query', 'output', 'cache'].includes(field))) {
              diagnostics.push(diagnostic('error', 'composition-controller-cache', 'Unknown Query dependency field.', `runtimes.${name}.${key}`, node))
              continue
            }
            const cacheNode = propertyValue(node, 'cache')
            try {
              const cacheValue = cacheNode && t.isExpression(cacheNode) ? staticValue(unwrapExpression(cacheNode)) : null
              const cache = cacheNode ? normalizePageCacheOptions(cacheValue?.ok ? cacheValue.value : undefined) : undefined
              descriptor.controllerDependencies[key] = { query, output, ...(cache ? { cache } : {}) }
            }
            catch (error) {
              diagnostics.push(diagnostic('error', 'composition-controller-cache', error instanceof Error ? error.message : 'Invalid page cache.', `runtimes.${name}.${key}.cache`, node))
            }
          }
          else {
            diagnostics.push(diagnostic('error', 'composition-controller-dependency-shape', 'Expected {store:data(alias),path,update} or {query,output}.', `runtimes.${name}`, node))
          }
      }
      continue
    }
    if (modifier.name === 'withData') {
      if (kind !== 'composition') {
        diagnostics.push(diagnostic('error', 'composition-with-data-runtime-kind', '.withData(...) поддерживается только для вложенной Composition.', `runtimes.${name}.withData`, modifier.call))
        continue
      }
      const config = modifier.call.arguments[0]
      if (!config || !t.isObjectExpression(config)) {
        diagnostics.push(diagnostic('error', 'composition-with-data-object', '.withData(...) принимает object literal.', `runtimes.${name}.withData`, modifier.call))
        continue
      }
      descriptor.dataBindings = readDataBindings(config, visibleData, diagnostics, `runtimes.${name}.withData`)
      continue
    }
    if (modifier.name === 'storeTo') {
      if (kind !== 'query' && kind !== 'composition') {
        diagnostics.push(diagnostic('error', 'composition-store-to-runtime-kind', '.storeTo(...) поддерживается только Query и Composition runtime.', `runtimes.${name}.storeTo`, modifier.call))
        continue
      }
      const target = modifier.call.arguments[0]
      const mapping = modifier.call.arguments[1]
      const dataName = readDataTarget(target)
      const resolvedDataName = dataName ? visibleData.get(dataName) : undefined
      if (!dataName || !resolvedDataName) {
        diagnostics.push(diagnostic('error', 'composition-store-to-data', '.storeTo(...) должен ссылаться на объявленный data alias.', `runtimes.${name}.storeTo`, modifier.call))
        continue
      }
      if (!mapping || !t.isObjectExpression(mapping)) {
        diagnostics.push(diagnostic('error', 'composition-store-to-map', '.storeTo(data(...), mapping) требует object mapping.', `runtimes.${name}.storeTo`, modifier.call))
        continue
      }
      const fields: Record<string, string> = {}
      for (const property of mapping.properties) {
        if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
          continue
        }
        const field = propertyName(property.key)
        const output = readOutputReference(property.value)
        if (!field || !output) {
          diagnostics.push(diagnostic('error', 'composition-store-to-field', 'storeTo mapping имеет вид { storeField: output(runtimeOutput) }.', `runtimes.${name}.storeTo`, property))
          continue
        }
        fields[field] = output
      }
      if (!Object.keys(fields).length) {
        diagnostics.push(diagnostic('error', 'composition-store-to-empty', 'storeTo mapping должен содержать хотя бы одно поле.', `runtimes.${name}.storeTo`, mapping))
        continue
      }
      descriptor.storeTo.push({ data: resolvedDataName, fields })
      continue
    }
    if (modifier.name === 'cache') {
      const cache = readQueryCachePolicy(modifier.call, kind, descriptor.cache, diagnostics, `runtimes.${name}.cache`)
      if (cache) {
        descriptor.cache = cache
      }
      continue
    }
    if (modifier.name === 'dispatchTo') {
      if (kind !== 'stream' && kind !== 'component') {
        diagnostics.push(diagnostic('error', 'composition-dispatch-to-runtime-kind', '.dispatchTo(...) поддерживается Stream и Component runtime.', `runtimes.${name}.dispatchTo`, modifier.call))
        continue
      }
      const resolvedTargets = modifier.call.arguments.flatMap((argument) => {
        const dataName = readDataTarget(argument)
        const resolvedDataName = dataName ? visibleData.get(dataName) : undefined
        if (!dataName || !resolvedDataName) {
          diagnostics.push(diagnostic('error', 'composition-dispatch-to-data', '.dispatchTo(data(...), ...) должен ссылаться на объявленные Store data aliases.', `runtimes.${name}.dispatchTo`, argument))
          return []
        }
        return [resolvedDataName]
      })
      if (!resolvedTargets.length) {
        diagnostics.push(diagnostic('error', 'composition-dispatch-to-empty', '.dispatchTo(...) требует хотя бы один Store data alias.', `runtimes.${name}.dispatchTo`, modifier.call))
      }
      else { descriptor.dispatchTo = [...new Set(resolvedTargets)] }
      continue
    }
    if (modifier.name === 'batch') {
      if (kind !== 'stream') {
        diagnostics.push(diagnostic('error', 'composition-batch-runtime-kind', '.batch(...) поддерживается только Stream runtime.', `runtimes.${name}.batch`, modifier.call))
        continue
      }
      const config = modifier.call.arguments[0]
      if (!config || !t.isObjectExpression(config)) {
        diagnostics.push(diagnostic('error', 'composition-batch-object', '.batch(...) принимает { maxItems, maxWaitMs }.', `runtimes.${name}.batch`, modifier.call))
        continue
      }
      const maxItems = numberProperty(config, 'maxItems') ?? 1
      const maxWaitMs = numberProperty(config, 'maxWaitMs') ?? 0
      if (maxItems < 1 || maxWaitMs < 0) {
        diagnostics.push(diagnostic('error', 'composition-batch-values', 'maxItems должен быть >= 1, maxWaitMs >= 0.', `runtimes.${name}.batch`, config))
        continue
      }
      descriptor.batch = { maxItems: Math.floor(maxItems), maxWaitMs: Math.floor(maxWaitMs) }
      continue
    }

    diagnostics.push(diagnostic('error', 'composition-runtime-method', `.${modifier.name}(...) не поддерживается runtime descriptor.`, `runtimes.${name}`, modifier.call))
  }
  reportActivationConflict(activateOnCall, descriptor.activateWhen, diagnostics, `runtimes.${name}`)
  if (descriptor.activateWhen) {
    // Runtime с activateWhen не стартует вместе с scope: его включает и выключает условие.
    descriptor.effectiveActivation = { mode: 'manual' }
  }
  if (kind === 'filter-view' && descriptor.componentIdentity && Object.keys(descriptor.controls ?? {}).length) {
    diagnostics.push(diagnostic(
      'error',
      'composition-filter-view-controls-component-conflict',
      'Явные .controls(...) относятся только ко встроенному генератору и не используются вместе с .component(...).',
      `runtimes.${name}`,
      raw,
    ))
  }
  return descriptor
}

// .cache({ storage, strategy }) — opt-in политика кэша HTTP-ответа для этой Query-ноды.
// Совместимость с видом Query (REST GET) проверяется при линковке с artifact Query.
function readQueryCachePolicy(
  call: t.CallExpression,
  kind: CompositionRuntimeKind,
  previous: CompositionRuntimeDescriptor['cache'],
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): CompositionRuntimeDescriptor['cache'] {
  if (kind !== 'query') {
    diagnostics.push(diagnostic('error', 'composition-cache-runtime-kind', '.cache(...) поддерживается только Query runtime.', sourcePath, call))
    return undefined
  }
  if (previous) {
    diagnostics.push(diagnostic('error', 'composition-cache-repeated', '.cache(...) указан повторно; оставьте одну политику кэша.', sourcePath, call))
    return undefined
  }
  const argument = call.arguments[0]
  const node = argument && t.isExpression(argument) ? unwrapExpression(argument) : null
  if (call.arguments.length !== 1 || !node || !t.isObjectExpression(node)) {
    diagnostics.push(diagnostic('error', 'composition-cache-shape', '.cache(...) принимает один object literal { storage, strategy }.', sourcePath, call))
    return undefined
  }
  const value = staticValue(node)
  if (!value.ok) {
    diagnostics.push(diagnostic('error', 'composition-cache-static', 'Политика .cache(...) должна содержать только статические значения.', sourcePath, node))
    return undefined
  }
  try {
    return normalizeQueryCachePolicy(value.value)
  }
  catch (error) {
    const code = error instanceof QueryCachePolicyError ? error.code : 'shape'
    const field = error instanceof QueryCachePolicyError ? error.field : undefined
    const target = field ? node.properties.find(property => t.isObjectProperty(property) && propertyName(property.key) === field) ?? node : node
    diagnostics.push(diagnostic(
      'error',
      `composition-cache-${code}`,
      error instanceof Error ? error.message : 'Некорректная политика .cache(...).',
      field ? `${sourcePath}.${field}` : sourcePath,
      target,
    ))
    return undefined
  }
}

// Состояние условий сборки enabledWhen одной компиляции Composition.
interface CompositionConditionState {
  facets: Readonly<Record<string, string>>
  // false — Source компилируется вне сборки (редактор): элементы не исключаются.
  bound: boolean
  excludedRuntimes: CompositionRuntimeDescriptor[]
  excludedScopes: Map<string, CompositionScopeDescriptor>
}

function createConditionState(executionContext: Readonly<Record<string, string>>): CompositionConditionState {
  const sourceContext = getSourceContext()
  const hasExecution = Object.keys(executionContext).length > 0
  return {
    facets: hasExecution ? executionContext : sourceContext?.facets ?? executionContext,
    bound: hasExecution || Boolean(sourceContext),
    excludedRuntimes: [],
    excludedScopes: new Map(),
  }
}

// .enabledWhen(context({ фасет: 'документ' })) — условие сборки по выбранным фасетам.
function readEnabledWhen(
  call: t.CallExpression,
  previous: Record<string, string> | undefined,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Record<string, string> | undefined {
  if (previous) {
    diagnostics.push(diagnostic('error', 'composition-enabled-when-repeated', '.enabledWhen(...) указан повторно; объедините условия в один context({...}).', sourcePath, call))
    return previous
  }
  const argument = call.arguments[0] && t.isExpression(call.arguments[0]) ? unwrapExpression(call.arguments[0]) : null
  const patternNode = argument && t.isCallExpression(argument) && t.isIdentifier(argument.callee, { name: 'context' }) && argument.arguments.length === 1 && t.isExpression(argument.arguments[0])
    ? unwrapExpression(argument.arguments[0])
    : null
  if (call.arguments.length !== 1 || !patternNode || !t.isObjectExpression(patternNode)) {
    diagnostics.push(diagnostic('error', 'composition-enabled-when-shape', '.enabledWhen(...) принимает context({ фасет: \'документ\' }).', sourcePath, call))
    return undefined
  }
  const pattern = readContextPatternNode(patternNode, diagnostics, sourcePath, {
    entry: 'composition-enabled-when-entry',
    duplicate: 'composition-enabled-when-duplicate',
  })
  if (!Object.keys(pattern).length) {
    diagnostics.push(diagnostic('error', 'composition-enabled-when-empty', 'context({}) в .enabledWhen(...) требует хотя бы одно условие фасета.', sourcePath, patternNode))
    return undefined
  }
  return { ...pattern }
}

// .activateWhen(выражение) — runtime-условие по fromData/fromStore/fromOutput/prop.
function readActivateWhen(
  call: t.CallExpression,
  previous: CompositionBindingValue | undefined,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  ownerPath: string,
): CompositionBindingValue | undefined {
  const sourcePath = `${ownerPath}.activateWhen`
  if (previous) {
    diagnostics.push(diagnostic('error', 'composition-activate-when-repeated', '.activateWhen(...) указан повторно; объедините условия в одно выражение.', sourcePath, call))
    return previous
  }
  const argument = call.arguments[0]
  if (call.arguments.length !== 1 || !argument || !t.isExpression(argument)) {
    diagnostics.push(diagnostic('error', 'composition-activate-when-shape', '.activateWhen(...) принимает одно выражение.', sourcePath, call))
    return undefined
  }
  const wrapper = t.objectExpression([t.objectProperty(t.identifier('activateWhen'), argument)])
  const binding = resolveVisibleDataBindings(readBindings(wrapper, diagnostics, ownerPath), visibleData, diagnostics, ownerPath).activateWhen
  if (!binding) {
    return undefined
  }
  if (binding.kind === 'literal') {
    diagnostics.push(diagnostic('warning', 'composition-activate-when-static', '.activateWhen(...) с константой не меняется во время работы; используйте .activateOn(startup()/manual()) или .enabledWhen(context(...)).', sourcePath, call))
  }
  if (binding.kind === 'data-view' || binding.kind === 'filter-fields' || binding.kind === 'runtime-metadata') {
    diagnostics.push(diagnostic('error', 'composition-activate-when-binding', '.activateWhen(...) читает fromData, fromStore, fromOutput, prop или выражение над ними.', sourcePath, call))
    return undefined
  }
  return binding
}

// activateOn и activateWhen взаимоисключающие: оба задают, когда элемент активируется.
function reportActivationConflict(
  activateOnCall: t.CallExpression | null,
  activateWhen: CompositionBindingValue | undefined,
  diagnostics: DiagnosticDraft[],
  ownerPath: string,
): void {
  if (activateOnCall && activateWhen) {
    diagnostics.push(diagnostic('error', 'composition-activate-when-conflict', '.activateOn(...) и .activateWhen(...) нельзя сочетать: activateWhen сам активирует и деактивирует элемент.', `${ownerPath}.activateWhen`, activateOnCall))
  }
}

// Условие элемента = условия scope-предков + собственное; противоречие — элемент не включится никогда.
function mergeConditions(
  owner: Readonly<Record<string, string>> | null,
  own: Readonly<Record<string, string>> | undefined,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Record<string, string> | null {
  const merged: Record<string, string> = { ...owner }
  for (const [key, value] of Object.entries(own ?? {})) {
    if (merged[key] != null && merged[key] !== value) {
      diagnostics.push(diagnostic('warning', 'composition-enabled-when-never', `Условие ${key}: '${value}' противоречит условию scope (${key}: '${merged[key]}'); элемент никогда не попадёт в программу.`, sourcePath))
      return null
    }
    merged[key] = value
  }
  return merged
}

function isConditionEnabled(
  condition: Readonly<Record<string, string>> | null,
  conditions: CompositionConditionState,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
  node: t.Node,
): boolean {
  if (!condition) {
    return false
  }
  if (!Object.keys(condition).length) {
    return true
  }
  if (!conditions.bound) {
    if (!diagnostics.some(item => item.code === 'composition-enabled-when-unbound')) {
      diagnostics.push(diagnostic('info', 'composition-enabled-when-unbound', '.enabledWhen(...) применяется при сборке программы по выбранным фасетам; вне сборки все элементы остаются в документе.', sourcePath, node))
    }
    return true
  }
  return matchesContextPattern(condition, conditions.facets)
}

// Runtime-имена, на которые ссылается hook (источник и цель).
function hookRuntimeNames(hook: CompositionHook): string[] {
  if (hook.kind === 'mount') {
    return [hook.target]
  }
  if (hook.kind === 'change') {
    return hook.source.kind === 'runtime-output' ? [hook.target, hook.source.runtime] : [hook.target]
  }
  if (hook.kind === 'success') {
    return [hook.runtime, hook.target]
  }
  if (hook.effect.kind === 'controller-command') {
    return [hook.runtime, hook.effect.runtime]
  }
  if (hook.effect.kind === 'execute-action' && hook.effect.target) {
    return [hook.runtime, hook.effect.target.runtime]
  }
  return [hook.runtime]
}

// Runtime-имена, которые читает binding (fromOutput, filter fields, metadataOf, выражения над ними).
function bindingRuntimeNames(binding: CompositionBindingValue): string[] {
  return flattenCompositionBindings(binding).flatMap((item) => {
    if (item.kind === 'output' || item.kind === 'outputs' || item.kind === 'filter-fields' || item.kind === 'runtime-metadata') {
      return [item.runtime]
    }
    if (item.kind === 'expression') {
      return collectExpressionReads(item.expression)
        .filter(read => read.source === 'composition-output' || read.source === 'composition-outputs' || read.source === 'composition-filter-fields' || read.source === 'composition-runtime-metadata')
        .map(read => read.parameters?.[0])
        .filter((value): value is string => Boolean(value))
    }
    return []
  })
}

/**
 * Проверки enabledWhen/activateWhen, не зависящие от выбранных фасетов:
 * - элемент может читать runtime с enabledWhen, только если сам включается не шире (его условие включает условие источника);
 * - public outputs не могут ссылаться на элемент с enabledWhen (контракт Composition не зависит от фасетов);
 * - onMount не может запускать runtime внутри scope с activateWhen.
 */
function validateRuntimeConditions(
  runtimes: CompositionRuntimeDescriptor[],
  scopes: CompositionScopeDescriptor[],
  conditions: CompositionConditionState,
  hooks: CompositionHook[],
  outputs: CompositionOutputDescriptor[],
  diagnostics: DiagnosticDraft[],
): void {
  const byName = new Map(runtimes.map(runtime => [runtime.name, runtime]))
  const covers = (reader: Readonly<Record<string, string>> | undefined, source: Readonly<Record<string, string>> | undefined) =>
    Object.entries(source ?? {}).every(([key, value]) => reader?.[key] === value)
  for (const runtime of runtimes) {
    const bindings = [...Object.values(runtime.props), ...(runtime.activateWhen ? [runtime.activateWhen] : [])]
    const sources = new Set([...bindings.flatMap(bindingRuntimeNames), ...(runtime.kind === 'filter-view' ? [runtime.identity] : [])])
    for (const name of sources) {
      const source = byName.get(name)
      if (source?.enabledWhen && !covers(runtime.enabledWhen, source.enabledWhen)) {
        diagnostics.push(diagnostic(
          'error',
          'composition-enabled-when-reference',
          `Runtime "${runtime.name}" читает "${name}", который есть в программе только при ${JSON.stringify(source.enabledWhen)}; добавьте "${runtime.name}" то же условие .enabledWhen(...).`,
          `runtimes.${runtime.name}`,
        ))
      }
    }
  }

  const allScopes = new Map([...scopes, ...conditions.excludedScopes.values()].map(scope => [scope.path, scope]))
  for (const output of outputs) {
    const guarded = output.kind === 'runtime' ? byName.get(output.runtime)?.enabledWhen : allScopes.get(output.scope)?.enabledWhen
    if (guarded) {
      const target = output.kind === 'runtime' ? output.runtime : output.scope
      diagnostics.push(diagnostic(
        'error',
        'composition-enabled-when-output',
        `Output "${output.key}" ссылается на "${target}" с .enabledWhen(...): public outputs не зависят от фасетов. Используйте contextSwitch(...) для выбора runtime.`,
        `outputs.${output.key}`,
      ))
    }
  }

  const conditionalScope = (path: string): boolean => {
    for (let scope = allScopes.get(path); scope; scope = scope.parentPath ? allScopes.get(scope.parentPath) : undefined) {
      if (scope.activateWhen) {
        return true
      }
    }
    return false
  }
  for (const [index, hook] of hooks.entries()) {
    if (hook.kind !== 'mount') {
      continue
    }
    const target = byName.get(hook.target)
    if (target && !target.activateWhen && conditionalScope(target.scopePath)) {
      diagnostics.push(diagnostic('error', 'composition-activate-when-mount-hook', `onMount не может запускать "${hook.target}": его scope активируется условием .activateWhen(...).`, `hooks.${index}`))
    }
  }
}

function readRendererSelection(
  expression: t.Expression,
  executionContext: Readonly<Record<string, string>>,
  diagnostics: DiagnosticDraft[],
  path: string,
): { selected: string | undefined, variants: string[] } {
  const read = (raw: t.Expression, sourcePath: string): string | undefined => {
    const node = unwrapExpression(raw)
    if (t.isStringLiteral(node) && (node.value === ADAPTER_RENDERER_SELECTION || parseModuleRendererSelection(node.value))) {
      return node.value
    }
    // resource('module:export') assigns an exported renderer to this instance.
    if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'resource' })) {
      const reference = readSharedResourceReference(node, diagnostics, sourcePath)
      return reference ? `${MODULE_RESOURCE_SELECTION_PREFIX}${reference}` : undefined
    }
    diagnostics.push(diagnostic('error', 'composition-renderer-reference', 'Укажите resource(\'module:export\'), adapter:default или ссылку подключение:рендерер.', sourcePath, node))
    return undefined
  }
  const node = unwrapExpression(expression)
  if (!t.isCallExpression(node) || !t.isIdentifier(node.callee, { name: 'contextSwitch' })) {
    const selected = read(node, path)
    return { selected, variants: selected ? [selected] : [] }
  }
  const definition = readContextSwitchDefinition(node, diagnostics, path)
  if (!definition) {
    return { selected: undefined, variants: [] }
  }
  const fallback = read(definition.defaultExpression, `${path}.default`)
  const alternatives = definition.branches.map((branch, index) => read(branch.use, `${path}.cases.${index}.use`))
  const selected = selectContextCase(definition.branches, executionContext)
  const variants = [...new Set([fallback, ...alternatives].filter((value): value is string => !!value))]
  return { selected: selected == null ? fallback : alternatives[selected], variants }
}

// Коды диагностик условия when у contextSwitch ссылок Composition.
const COMPOSITION_CONTEXT_PATTERN_CODES = {
  entry: 'composition-context-switch-when-entry',
  duplicate: 'composition-context-switch-when-duplicate',
} as const

function readContextSwitchRuntime(
  name: string,
  raw: t.Expression,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  scopePath: string,
  ownerActivation: CompositionActivationDescriptor,
  executionContext: Readonly<Record<string, string>>,
): { handled: false } | { handled: true, descriptor: CompositionRuntimeDescriptor | null } {
  const chain = memberChain(raw)
  if (!chain || !t.isIdentifier(chain.base.callee, { name: 'contextSwitch' })) {
    return { handled: false }
  }
  const sourcePath = `runtimes.${name}.contextSwitch`
  const definition = readContextSwitchDefinition(chain.base, diagnostics, sourcePath)
  if (!definition) {
    return { handled: true, descriptor: null }
  }
  const { defaultExpression, branches } = definition
  const expressions = [defaultExpression, ...branches.map(branch => branch.use)]
  for (const [index, expression] of expressions.entries()) {
    const branchChain = memberChain(expression)
    if (branchChain?.modifiers.length) {
      const branchPath = index === 0
        ? `${sourcePath}.default`
        : `${sourcePath}.cases.${index - 1}.use`
      diagnostics.push(diagnostic(
        'error',
        'composition-context-switch-branch-modifier',
        'Ветки contextSwitch содержат только runtime reference; общие modifiers указываются после contextSwitch(...).',
        branchPath,
        expression,
      ))
    }
  }
  const descriptors = expressions.map(expression => readRuntime(
    name,
    appendRuntimeModifiers(expression, chain.modifiers),
    visibleData,
    diagnostics,
    scopePath,
    ownerActivation,
    executionContext,
  ))
  const defaultDescriptor = descriptors[0]
  if (!defaultDescriptor) {
    return { handled: true, descriptor: null }
  }
  for (let index = 1; index < descriptors.length; index++) {
    const descriptor = descriptors[index]
    if (descriptor && descriptor.kind !== defaultDescriptor.kind) {
      diagnostics.push(diagnostic(
        'error',
        'composition-context-switch-kind-mismatch',
        `contextSwitch ожидает ${defaultDescriptor.kind}, но case ${index - 1} возвращает ${descriptor.kind}.`,
        `${sourcePath}.cases.${index - 1}.use`,
        branches[index - 1]?.node,
      ))
    }
  }

  const selectedIndex = selectContextCase(branches, executionContext) ?? undefined
  const selected = selectedIndex == null ? defaultDescriptor : descriptors[selectedIndex + 1] ?? defaultDescriptor
  selected.sourceLocations = {
    runtime: sourceRange(raw),
    call: selected.sourceLocations?.call ?? sourceRange(raw),
    withProps: selected.sourceLocations?.withProps ?? null,
  }
  selected.contextSwitch = {
    selected: selectedIndex ?? 'default',
    default: { kind: defaultDescriptor.kind, identity: defaultDescriptor.identity },
    cases: branches.flatMap((branch, index) => {
      const descriptor = descriptors[index + 1]
      return descriptor ? [{ when: branch.when, kind: descriptor.kind, identity: descriptor.identity }] : []
    }),
  }
  return { handled: true, descriptor: selected }
}

function readContextSwitchDefinition(call: t.CallExpression, diagnostics: DiagnosticDraft[], sourcePath: string) {
  const definition = call.arguments[0]
  if (call.arguments.length !== 1 || !definition || !t.isObjectExpression(definition)) {
    diagnostics.push(diagnostic('error', 'composition-context-switch-shape', 'contextSwitch принимает один object literal с default и cases.', sourcePath, call))
    return null
  }

  const allowed = new Set(['default', 'cases'])
  const seen = new Set<string>()
  for (const property of definition.properties) {
    if (!t.isObjectProperty(property) || property.computed || property.shorthand || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-property', 'contextSwitch допускает только явные object properties.', sourcePath, property))
      continue
    }
    const key = propertyName(property.key)
    if (!key || !allowed.has(key)) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-property-unsupported', `Свойство "${key ?? ''}" не поддерживается contextSwitch.`, sourcePath, property))
      continue
    }
    if (seen.has(key)) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-property-duplicate', `Свойство "${key}" указано повторно.`, `${sourcePath}.${key}`, property))
    }
    seen.add(key)
  }

  const defaultExpression = propertyValue(definition, 'default')
  const casesNode = propertyValue(definition, 'cases')
  if (!defaultExpression) {
    diagnostics.push(diagnostic('error', 'composition-context-switch-default-required', 'contextSwitch требует default.', `${sourcePath}.default`, definition))
  }
  if (!casesNode || !t.isArrayExpression(casesNode)) {
    diagnostics.push(diagnostic('error', 'composition-context-switch-cases-shape', 'contextSwitch.cases должен быть массивом { when, use }.', `${sourcePath}.cases`, casesNode ?? definition))
  }
  if (!defaultExpression || !casesNode || !t.isArrayExpression(casesNode)) {
    return null
  }

  const branches: Array<{ when: Readonly<Record<string, string>>, use: t.Expression, node: t.Node }> = []
  for (const [index, element] of casesNode.elements.entries()) {
    const branchPath = `${sourcePath}.cases.${index}`
    if (!element || !t.isObjectExpression(element)) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-case-shape', 'Каждый case должен иметь вид { when: {...}, use: reference(...) }.', branchPath, element ?? casesNode))
      continue
    }
    const whenNode = propertyValue(element, 'when')
    const use = propertyValue(element, 'use')
    const extra = element.properties.filter(property => !t.isObjectProperty(property) || property.computed || !['when', 'use'].includes(propertyName(property.key) ?? ''))
    for (const property of extra) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-case-property', 'Case contextSwitch допускает только when и use.', branchPath, property))
    }
    if (!whenNode || !t.isObjectExpression(whenNode)) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-when-shape', 'case.when должен быть непустым object literal строковых context identities.', `${branchPath}.when`, whenNode ?? element))
      continue
    }
    const when = readContextPatternNode(whenNode, diagnostics, `${branchPath}.when`, COMPOSITION_CONTEXT_PATTERN_CODES)
    if (!Object.keys(when).length) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-when-empty', 'Пустой when недопустим: используйте default.', `${branchPath}.when`, whenNode))
      continue
    }
    if (!use) {
      diagnostics.push(diagnostic('error', 'composition-context-switch-use-required', 'case.use должен содержать ссылку.', `${branchPath}.use`, element))
      continue
    }
    branches.push({ when, use, node: element })
  }

  for (const [left, right] of findAmbiguousContextCases(branches)) {
    diagnostics.push(diagnostic(
      'error',
      'composition-context-switch-ambiguous',
      `Cases ${left} и ${right} пересекаются с одинаковой специфичностью; порядок строк не задаёт приоритет.`,
      `${sourcePath}.cases.${right}`,
      branches[right]!.node,
    ))
  }

  return { defaultExpression, branches }
}

function appendRuntimeModifiers(
  raw: t.Expression,
  modifiers: Array<{ name: string, call: t.CallExpression }>,
): t.Expression {
  let expression = raw
  for (const modifier of modifiers) {
    expression = t.callExpression(
      t.memberExpression(expression, t.identifier(modifier.name)),
      modifier.call.arguments,
    )
  }
  return expression
}

function readDataBindings(
  node: t.ObjectExpression,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Record<string, string> {
  const bindings: Record<string, string> = {}
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-with-data-property', 'withData допускает только обычные properties.', sourcePath, property))
      continue
    }
    const targetData = propertyName(property.key)
    const sourceData = readDataTarget(property.value)
    if (!targetData || !sourceData) {
      diagnostics.push(diagnostic('error', 'composition-with-data-binding', 'withData mapping имеет вид { childAlias: data(parentAlias) }.', `${sourcePath}.${targetData ?? ''}`, property))
      continue
    }
    const resolvedSourceData = visibleData.get(sourceData)
    if (!resolvedSourceData) {
      diagnostics.push(diagnostic('error', 'composition-with-data-source-missing', `withData ссылается на отсутствующий data alias "${sourceData}".`, `${sourcePath}.${targetData}`, property))
      continue
    }
    bindings[targetData] = resolvedSourceData
  }
  return bindings
}

function readFilterViewControls(
  node: t.ObjectExpression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Record<string, FilterViewControlDefinition> {
  const controls: Record<string, FilterViewControlDefinition> = {}
  const supported = new Set<FilterViewControlType>(['Input', 'Textarea', 'Checkbox', 'Select'])

  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-filter-view-control-property', 'controls допускает обычные properties.', sourcePath, property))
      continue
    }
    const key = propertyName(property.key)
    const expression = unwrapExpression(property.value)
    if (!key || !t.isCallExpression(expression) || !t.isIdentifier(expression.callee, { name: 'control' })) {
      diagnostics.push(diagnostic('error', 'composition-filter-view-control-shape', 'Control должен иметь вид control(type).', `${sourcePath}.${key ?? ''}`, property))
      continue
    }
    const type = readStringArgument(expression, 0) as FilterViewControlType | null
    if (!type || !supported.has(type)) {
      diagnostics.push(diagnostic('error', 'composition-filter-view-control-type', `Control type "${type ?? ''}" не поддерживается.`, `${sourcePath}.${key}`, expression))
      continue
    }
    controls[key] = { type }
  }

  return controls
}

function readBindings(
  node: t.ObjectExpression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Record<string, CompositionBindingValue> {
  const bindings: Record<string, CompositionBindingValue> = {}
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      diagnostics.push(diagnostic('error', 'composition-binding-property', 'withProps допускает обычные properties.', sourcePath, property))
      continue
    }
    const key = propertyName(property.key)
    if (!key) {
      continue
    }
    const expression = unwrapExpression(property.value)
    const metaDecorator = readCompositionMetaSourceDecorator(expression, diagnostics, `${sourcePath}.${key}`)
    const bindingExpression = metaDecorator?.expression ?? expression
    const dataViewBinding = readCompositionDataViewBinding(bindingExpression, diagnostics, `${sourcePath}.${key}`)
    if (dataViewBinding) {
      bindings[key] = metaDecorator ? { ...dataViewBinding, metaSource: metaDecorator.metaSource } : dataViewBinding
      continue
    }
    if (t.isCallExpression(bindingExpression) && t.isIdentifier(bindingExpression.callee, { name: 'fromOutput' })) {
      const runtime = readStringArgument(bindingExpression, 0)
      const output = readStringArgument(bindingExpression, 1)
      if (!runtime || bindingExpression.arguments.length < 1 || bindingExpression.arguments.length > 2 || (bindingExpression.arguments.length === 2 && !output)) {
        diagnostics.push(diagnostic('error', 'composition-binding-output', 'fromOutput(runtime[, output]) требует одну или две непустые строки.', `${sourcePath}.${key}`, bindingExpression))
      }
      else {
        bindings[key] = output
          ? { kind: 'output', runtime, output }
          : { kind: 'outputs', runtime }
      }
      continue
    }
    if (t.isCallExpression(bindingExpression) && t.isIdentifier(bindingExpression.callee, { name: 'fromStore' })) {
      const storeKey = readStringArgument(bindingExpression, 0)
      if (!storeKey) {
        diagnostics.push(diagnostic('error', 'composition-binding-store', 'fromStore(key) требует непустую строку.', `${sourcePath}.${key}`, expression))
      }
      else { bindings[key] = { kind: 'store', key: storeKey } }
      continue
    }
    if (t.isCallExpression(bindingExpression) && t.isIdentifier(bindingExpression.callee, { name: 'fromData' })) {
      const ref = readStringArgument(bindingExpression, 0) ?? ''
      const dot = ref.indexOf('.')
      const data = dot > 0 ? ref.slice(0, dot) : ref
      const path = dot > 0 ? ref.slice(dot + 1) : ''
      if (!data) {
        diagnostics.push(diagnostic('error', 'composition-binding-data', 'fromData(path) требует data alias.', `${sourcePath}.${key}`, expression))
      }
      else { bindings[key] = { kind: 'data', data, path, ...(metaDecorator ? { metaSource: metaDecorator.metaSource } : {}) } }
      continue
    }
    if (metaDecorator) {
      diagnostics.push(diagnostic('error', 'composition-binding-meta-source-owner', '.metaFrom(...) поддерживается только после fromData(...) или fromData(...).dataView(...).', `${sourcePath}.${key}`, expression))
      continue
    }
    if (t.isCallExpression(expression) && t.isIdentifier(expression.callee, { name: 'metadataOf' })) {
      const runtime = readStringArgument(expression, 0)
      const namespace = readStringArgument(expression, 1)
      if (!runtime || expression.arguments.length < 1 || expression.arguments.length > 2 || (expression.arguments.length === 2 && !namespace)) {
        diagnostics.push(diagnostic('error', 'composition-binding-runtime-metadata', 'metadataOf(runtime[, namespace]) требует одну или две непустые строки.', `${sourcePath}.${key}`, expression))
      }
      else {
        bindings[key] = namespace
          ? { kind: 'runtime-metadata', runtime, namespace }
          : { kind: 'runtime-metadata', runtime }
      }
      continue
    }
    const filterBinding = readFilterFieldsBinding(expression, diagnostics, `${sourcePath}.${key}`)
    if (filterBinding) {
      bindings[key] = filterBinding
      continue
    }

    const value = staticValue(expression)
    if (value.ok) {
      bindings[key] = { kind: 'literal', value: value.value }
    }
    else {
      const compiled = compileSourceExpression(expression, diagnostics, `${sourcePath}.${key}`)
      if (compiled) {
        bindings[key] = { kind: 'expression', expression: compiled }
      }
    }
  }
  return bindings
}

function readCompositionMetaSourceDecorator(
  expression: t.Expression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): { expression: t.Expression, metaSource: import('@/features/core/modules/source/domain/types/composition-source.types').CompositionMetaSourceBinding } | null {
  if (
    !t.isCallExpression(expression)
    || !t.isMemberExpression(expression.callee)
    || propertyName(expression.callee.property) !== 'metaFrom'
    || !t.isExpression(expression.callee.object)
  ) {
    return null
  }
  const ref = readStringArgument(expression, 0) ?? ''
  const dot = ref.indexOf('.')
  const data = dot > 0 ? ref.slice(0, dot) : ref
  const path = dot > 0 ? ref.slice(dot + 1) : ''
  const options = expression.arguments[1]
  if (!data || expression.arguments.length < 1 || expression.arguments.length > 2 || (options && !t.isObjectExpression(options))) {
    diagnostics.push(diagnostic('error', 'composition-binding-meta-source-shape', '.metaFrom(dataPath[, { key, fields }]) требует data alias и статические options.', sourcePath, expression))
    return null
  }
  const key = options && t.isObjectExpression(options) ? readStringObjectProperty(options, 'key') ?? undefined : undefined
  const fieldsNode = options && t.isObjectExpression(options) ? propertyValue(options, 'fields') : null
  const fields = fieldsNode ? readStaticStringRecord(fieldsNode) : undefined
  if (fieldsNode && !fields) {
    diagnostics.push(diagnostic('error', 'composition-binding-meta-source-fields', '.metaFrom fields должен быть object literal со строковыми значениями.', sourcePath, fieldsNode))
    return null
  }
  return {
    expression: unwrapExpression(expression.callee.object),
    metaSource: { data, path, ...(key ? { key } : {}), ...(fields ? { fields } : {}) },
  }
}

function readStaticStringRecord(node: t.Expression): Record<string, string> | null {
  if (!t.isObjectExpression(node)) {
    return null
  }
  const result: Record<string, string> = {}
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isStringLiteral(property.value)) {
      return null
    }
    const key = propertyName(property.key)
    const value = property.value.value.trim()
    if (!key || !value) {
      return null
    }
    result[key] = value
  }
  return result
}

function resolveVisibleDataBindings(
  bindings: Record<string, CompositionBindingValue>,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Record<string, CompositionBindingValue> {
  return Object.fromEntries(Object.entries(bindings).map(([key, binding]) => {
    if (binding.kind === 'data') {
      const resolved = visibleData.get(binding.data)
      if (!resolved) {
        diagnostics.push(diagnostic('error', 'composition-binding-data-missing', `fromData(...) ссылается на недоступный data alias "${binding.data}".`, `${sourcePath}.${key}`))
        return [key, binding]
      }
      const metaSource = resolveMetaSourceBinding(binding.metaSource, visibleData, diagnostics, `${sourcePath}.${key}`)
      return [key, { ...binding, data: resolved, ...(metaSource ? { metaSource } : {}) }]
    }
    if (binding.kind === 'data-view') {
      const resolved = visibleData.get(binding.data)
      if (!resolved) {
        diagnostics.push(diagnostic('error', 'composition-binding-data-missing', `fromData(...) ссылается на недоступный data alias "${binding.data}".`, `${sourcePath}.${key}`))
        return [key, binding]
      }
      const metaSource = resolveMetaSourceBinding(binding.metaSource, visibleData, diagnostics, `${sourcePath}.${key}`)
      return [key, {
        ...binding,
        data: resolved,
        ...(metaSource ? { metaSource } : {}),
        props: resolveVisibleDataBindings(binding.props, visibleData, diagnostics, `${sourcePath}.${key}.dataView`),
      }]
    }
    if (binding.kind === 'expression') {
      return [key, {
        ...binding,
        expression: mapExpression(binding.expression, (read) => {
          if (read.source !== 'composition-data') {
            return read
          }
          const ref = read.parameters?.[0] ?? ''
          const dot = ref.indexOf('.')
          const alias = dot > 0 ? ref.slice(0, dot) : ref
          const suffix = dot > 0 ? ref.slice(dot + 1) : ''
          const resolved = visibleData.get(alias)
          if (!resolved) {
            diagnostics.push(diagnostic('error', 'composition-binding-data-missing', `Expression ссылается на недоступный data alias "${alias}".`, `${sourcePath}.${key}`))
            return read
          }
          return {
            ...read,
            parameters: [`${resolved}${suffix ? `.${suffix}` : ''}`],
          }
        }),
      }]
    }
    return [key, binding]
  }))
}

function resolveMetaSourceBinding(
  metaSource: import('@/features/core/modules/source/domain/types/composition-source.types').CompositionMetaSourceBinding | undefined,
  visibleData: ReadonlyMap<string, string>,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
) {
  if (!metaSource) {
    return undefined
  }
  const resolved = visibleData.get(metaSource.data)
  if (!resolved) {
    diagnostics.push(diagnostic('error', 'composition-binding-meta-source-missing', `.metaFrom(...) ссылается на недоступный data alias "${metaSource.data}".`, sourcePath))
    return metaSource
  }
  return { ...metaSource, data: resolved }
}

function mapExpression(
  expression: import('@/features/core/modules/source/domain/types/source-expression.types').SourceExpressionIR,
  mapRead: (
    read: Extract<import('@/features/core/modules/source/domain/types/source-expression.types').SourceExpressionIR, { type: 'read' }>,
  ) => import('@/features/core/modules/source/domain/types/source-expression.types').SourceExpressionIR,
): import('@/features/core/modules/source/domain/types/source-expression.types').SourceExpressionIR {
  if (expression.type === 'read') {
    return mapRead(expression)
  }
  if (expression.type === 'operation') {
    return { ...expression, arguments: expression.arguments.map(item => mapExpression(item, mapRead)) }
  }
  if (expression.type === 'array') {
    return { ...expression, items: expression.items.map(item => mapExpression(item, mapRead)) }
  }
  if (expression.type === 'object') {
    return {
      ...expression,
      properties: Object.fromEntries(Object.entries(expression.properties).map(([key, value]) => [key, mapExpression(value, mapRead)])),
    }
  }
  return expression
}

function readHooks(
  node: t.ArrayExpression,
  runtimeNames: Set<string>,
  propNames: Set<string>,
  runtimes: CompositionRuntimeDescriptor[],
  data: CompositionDataDescriptor[],
  diagnostics: DiagnosticDraft[],
): CompositionHook[] {
  const hooks: CompositionHook[] = []
  node.elements.forEach((element, index) => {
    if (!element || !t.isExpression(element)) {
      return
    }
    const chain = memberChain(element)
    if (!chain || !t.isIdentifier(chain.base.callee)) {
      diagnostics.push(diagnostic('error', 'composition-hook-shape', 'Hook должен начинаться с onMount(), onChange(path), onSuccess(runtime) или onEvent(runtime, event).', `hooks.${index}`, element))
      return
    }
    const root = chain.base.callee.name
    if (root !== 'onMount' && root !== 'onChange' && root !== 'onSuccess' && root !== 'onEvent') {
      diagnostics.push(diagnostic('error', 'composition-hook-kind', `Hook "${root}" не поддерживается.`, `hooks.${index}`, chain.base))
      return
    }
    if (root === 'onEvent') {
      const hook = readComponentEventHook(chain, runtimes, data, diagnostics, `hooks.${index}`)
      if (hook) {
        hooks.push(hook)
      }
      return
    }
    let target = ''
    let debounceMs = 200
    for (const modifier of chain.modifiers) {
      if (modifier.name === 'run') {
        target = readStringArgument(modifier.call, 0) ?? ''
      }
      else if (modifier.name === 'debounce') {
        if (root !== 'onChange') {
          diagnostics.push(diagnostic('error', 'composition-hook-debounce-kind', '.debounce(...) поддерживается только для onChange.', `hooks.${index}`, modifier.call))
          continue
        }
        const value = modifier.call.arguments[0]
        debounceMs = value && t.isNumericLiteral(value) ? value.value : Number.NaN
      }
      else {
        diagnostics.push(diagnostic('error', 'composition-hook-method', `Hook method ".${modifier.name}" не поддерживается.`, `hooks.${index}`, modifier.call))
      }
    }
    if (!target || !runtimeNames.has(target)) {
      diagnostics.push(diagnostic('error', 'composition-hook-target', `Hook target "${target}" не найден.`, `hooks.${index}`, element))
      return
    }
    if (runtimes.find(item => item.name === target)?.kind !== 'query') {
      diagnostics.push(diagnostic('error', 'composition-hook-target-kind', 'Hook v1 может запускать только Query runtime.', `hooks.${index}`, element))
      return
    }
    if (root === 'onMount') {
      const mountTarget = runtimes.find(item => item.name === target)
      if (mountTarget?.effectiveActivation.mode === 'manual') {
        const advice = mountTarget.activateWhen
          ? 'Runtime активируется условием .activateWhen(...): уберите hook или условие.'
          : 'Добавьте .activateOn(startup()) или активируйте runtime через API.'
        diagnostics.push(diagnostic('error', 'composition-hook-manual-target', `onMount не может запускать manual runtime "${target}". ${advice}`, `hooks.${index}`, element))
        return
      }
      hooks.push({ kind: 'mount', target })
      return
    }
    if (root === 'onSuccess') {
      const runtime = readStringArgument(chain.base, 0) ?? ''
      const source = runtimes.find(item => item.name === runtime)
      if (!source) {
        diagnostics.push(diagnostic('error', 'composition-hook-success-source', `onSuccess source "${runtime}" не найден.`, `hooks.${index}`, chain.base))
        return
      }
      if (source.kind !== 'query') {
        diagnostics.push(diagnostic('error', 'composition-hook-success-source-kind', 'onSuccess может наблюдать только Query runtime.', `hooks.${index}`, chain.base))
        return
      }
      hooks.push({ kind: 'success', runtime, target })
      return
    }
    if (!Number.isInteger(debounceMs) || debounceMs < 0 || debounceMs > 60000) {
      diagnostics.push(diagnostic('error', 'composition-hook-debounce', 'debounce должен быть целым числом от 0 до 60000.', `hooks.${index}`, element))
      return
    }
    const source = readChangeSource(chain.base, runtimeNames, propNames, data, diagnostics, `hooks.${index}`)
    if (source) {
      hooks.push({ kind: 'change', source, target, debounceMs })
    }
  })
  return hooks
}

function readComponentEventHook(
  chain: ReturnType<typeof memberChain> & {},
  runtimes: CompositionRuntimeDescriptor[],
  data: CompositionDataDescriptor[],
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Extract<CompositionHook, { kind: 'event' }> | null {
  const runtime = readStringArgument(chain.base, 0) ?? ''
  const event = readStringArgument(chain.base, 1) ?? ''
  const runtimeDescriptor = runtimes.find(item => item.name === runtime)
  if (chain.base.arguments.length !== 2 || !runtime || !event) {
    diagnostics.push(diagnostic('error', 'composition-event-source', 'onEvent требует static runtime alias и Event name.', sourcePath, chain.base))
    return null
  }
  if (runtimeDescriptor?.kind !== 'component') {
    diagnostics.push(diagnostic('error', 'composition-event-runtime-kind', `onEvent source "${runtime}" должен быть Component runtime.`, sourcePath, chain.base))
    return null
  }
  if (chain.modifiers.length !== 1) {
    diagnostics.push(diagnostic('error', 'composition-event-effect-count', 'onEvent требует ровно один terminal effect.', sourcePath, chain.base))
    return null
  }
  const terminal = chain.modifiers[0]!
  const storeData = new Map(data.filter(item => item.kind === 'store').map(item => [item.name, item.path ?? item.name]))
  if (terminal.name === 'applyUpdate') {
    const dataAlias = readDataTarget(terminal.call.arguments[0])
    const resolvedData = dataAlias ? storeData.get(dataAlias) : undefined
    const update = readIdentityCall(terminal.call.arguments[1], 'update')
    const inputNode = terminal.call.arguments[2]
    const input = inputNode && t.isExpression(inputNode) ? readCompositionEventInput(inputNode, diagnostics, sourcePath) : undefined
    if (!resolvedData || !update || terminal.call.arguments.length > 3 || (inputNode && !input)) {
      diagnostics.push(diagnostic('error', 'composition-event-apply-update', 'applyUpdate требует data(store), update(identity) и optional Event input mapping.', sourcePath, terminal.call))
      return null
    }
    return { kind: 'event', runtime, event, effect: { kind: 'apply-update', data: resolvedData, update, ...(input ? { input } : {}) } }
  }
  if (terminal.name === 'command') {
    const target = readStringArgument(terminal.call, 0)
    const command = readStringArgument(terminal.call, 1)
    const node = terminal.call.arguments[2]
    const input = node && t.isExpression(node) ? readCompositionEventInput(node, diagnostics, sourcePath) : undefined
    if (!target || !command || terminal.call.arguments.length > 3 || (node && !input) || !runtimes.some(item => item.name === target && item.kind === 'controller')) {
      diagnostics.push(diagnostic('error', 'composition-controller-command', '.command(controllerAlias, command, input?) requires a controller target.', sourcePath, terminal.call))
      return null
    }
    return { kind: 'event', runtime, event, effect: { kind: 'controller-command', runtime: target, command, ...(input ? { input } : {}) } }
  }
  if (terminal.name === 'executeAction') {
    const action = readIdentityCall(terminal.call.arguments[0], 'action')
    const inputNode = terminal.call.arguments[1]
    const input = inputNode && t.isExpression(inputNode) ? readCompositionEventInput(inputNode, diagnostics, sourcePath) : undefined
    if (!action || terminal.call.arguments.length > 3 || (inputNode && !input)) {
      diagnostics.push(diagnostic('error', 'composition-event-execute-action', 'executeAction требует action(identity), optional Event input mapping и optional target(runtime, ref).', sourcePath, terminal.call))
      return null
    }
    const targetNode = terminal.call.arguments[2]
    let target: { runtime: string, ref: string } | undefined
    if (targetNode) {
      const call = t.isCallExpression(targetNode) && t.isIdentifier(targetNode.callee, { name: 'target' })
        && targetNode.arguments.length === 2
        ? targetNode
        : null
      const alias = call ? readStringArgument(call, 0) : null
      const ref = call ? readStringArgument(call, 1) : null
      if (!alias || !ref || !runtimes.some(item => item.name === alias && item.kind === 'component')) {
        diagnostics.push(diagnostic('error', 'composition-event-action-target', 'target(runtime, ref) требует alias Component runtime и статический ref.', sourcePath, targetNode))
        return null
      }
      target = { runtime: alias, ref }
    }
    return { kind: 'event', runtime, event, effect: { kind: 'execute-action', action, ...(input ? { input } : {}), ...(target ? { target } : {}) } }
  }
  if (terminal.name === 'mutate') {
    const dataAlias = readDataTarget(terminal.call.arguments[0])
    const resolvedData = dataAlias ? storeData.get(dataAlias) : undefined
    const definition = terminal.call.arguments[1]
    if (!resolvedData || terminal.call.arguments.length !== 2 || !definition || !t.isObjectExpression(definition)) {
      diagnostics.push(diagnostic('error', 'composition-event-mutate', 'mutate требует data(store) и mutation object.', sourcePath, terminal.call))
      return null
    }
    const strategy = readStringObjectProperty(definition, 'strategy') as UpdateMutationStrategy
    const path = readStringObjectProperty(definition, 'path') ?? ''
    if (!['set', 'merge', 'replace', 'append', 'remove'].includes(strategy) || !path) {
      diagnostics.push(diagnostic('error', 'composition-event-mutate-shape', 'mutation требует valid strategy и static path.', sourcePath, definition))
      return null
    }
    const valueNode = propertyValue(definition, 'value')
    const value = valueNode ? readCompositionEventInput(valueNode, diagnostics, sourcePath) : undefined
    const varsNode = propertyValue(definition, 'vars')
    const vars: Record<string, ComponentSFCEventInputValue> = {}
    if (varsNode) {
      if (!t.isObjectExpression(varsNode)) {
        diagnostics.push(diagnostic('error', 'composition-event-mutate-vars', 'mutation.vars должен быть object literal Event mappings.', sourcePath, varsNode))
        return null
      }
      for (const property of varsNode.properties) {
        const key = t.isObjectProperty(property) && !property.computed ? propertyName(property.key) : null
        const mapped = t.isObjectProperty(property) && t.isExpression(property.value)
          ? readCompositionEventInput(property.value, diagnostics, sourcePath)
          : null
        if (!key || !mapped) {
          return null
        }
        vars[key] = mapped
      }
    }
    if (valueNode && !value) {
      return null
    }
    return {
      kind: 'event',
      runtime,
      event,
      effect: {
        kind: 'mutate-store',
        data: resolvedData,
        mutation: { strategy, path, ...(value ? { value } : {}), ...(Object.keys(vars).length ? { vars } : {}) },
      },
    }
  }
  diagnostics.push(diagnostic('error', 'composition-event-effect', `onEvent effect ".${terminal.name}" не поддерживается.`, sourcePath, terminal.call))
  return null
}

function readCompositionEventInput(
  node: t.Expression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): ComponentSFCEventInputValue | null {
  if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'event' })) {
    if (node.arguments.length === 0) {
      return { kind: 'event', path: null }
    }
    const path = readStringArgument(node, 0)
    if (node.arguments.length === 1 && path) {
      return { kind: 'event', path }
    }
  }
  if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'now' }) && node.arguments.length === 0) {
    return { kind: 'now' }
  }
  if (t.isLogicalExpression(node, { operator: '??' })) {
    const left = readCompositionEventInput(node.left, diagnostics, sourcePath)
    const right = readCompositionEventInput(node.right, diagnostics, sourcePath)
    return left && right ? { kind: 'coalesce', left, right } : null
  }
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) {
    return { kind: 'literal', value: node.value }
  }
  if (t.isNullLiteral(node)) {
    return { kind: 'literal', value: null }
  }
  if (t.isUnaryExpression(node, { operator: '-' }) && t.isNumericLiteral(node.argument)) {
    return { kind: 'literal', value: -node.argument.value }
  }
  if (t.isArrayExpression(node)) {
    const items: ComponentSFCEventInputValue[] = []
    for (const item of node.elements) {
      if (!item || !t.isExpression(item)) {
        return null
      }
      const value = readCompositionEventInput(item, diagnostics, sourcePath)
      if (!value) {
        return null
      }
      items.push(value)
    }
    return { kind: 'array', items }
  }
  if (t.isObjectExpression(node)) {
    const entries: Array<{ key: string, value: ComponentSFCEventInputValue }> = []
    for (const property of node.properties) {
      const key = t.isObjectProperty(property) && !property.computed ? propertyName(property.key) : null
      const value = t.isObjectProperty(property) && t.isExpression(property.value)
        ? readCompositionEventInput(property.value, diagnostics, sourcePath)
        : null
      if (!key || !value) {
        return null
      }
      entries.push({ key, value })
    }
    return { kind: 'object', entries }
  }
  diagnostics.push(diagnostic('error', 'composition-event-input', 'Event input поддерживает event(path), now(), nullish coalescing, literals, arrays и objects.', sourcePath, node))
  return null
}

function readIdentityCall(node: any, name: string): string | null {
  return node && t.isCallExpression(node) && t.isIdentifier(node.callee, { name })
    ? readStringArgument(node, 0)
    : null
}

function readStringObjectProperty(node: t.ObjectExpression, name: string): string | null {
  const value = propertyValue(node, name)
  return value && t.isStringLiteral(value) ? value.value.trim() : null
}

// Разбирает поддерживаемый источник onChange без расширения hooks до произвольных выражений.
function readChangeSource(
  call: t.CallExpression,
  runtimeNames: Set<string>,
  propNames: Set<string>,
  data: CompositionDataDescriptor[],
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Extract<CompositionHook, { kind: 'change' }>['source'] | null {
  const argument = call.arguments[0]
  if (call.arguments.length !== 1 || !argument || !t.isExpression(argument)) {
    diagnostics.push(diagnostic('error', 'composition-hook-change-source', 'onChange принимает runtime.output, prop(path) или fromData(alias.path).', sourcePath, call))
    return null
  }

  const expression = unwrapExpression(argument)
  if (t.isStringLiteral(expression)) {
    const dot = expression.value.indexOf('.')
    const runtime = dot > 0 ? expression.value.slice(0, dot) : ''
    const output = dot > 0 ? expression.value.slice(dot + 1) : ''
    if (!runtimeNames.has(runtime) || !output) {
      diagnostics.push(diagnostic('error', 'composition-hook-path', `onChange path "${expression.value}" должен иметь вид runtime.output.`, sourcePath, call))
      return null
    }
    return { kind: 'runtime-output', runtime, output }
  }

  if (t.isCallExpression(expression) && t.isIdentifier(expression.callee, { name: 'prop' })) {
    const path = readStringArgument(expression, 0) ?? ''
    const root = path.split('.')[0]
    if (expression.arguments.length !== 1 || !path) {
      diagnostics.push(diagnostic('error', 'composition-hook-prop-path', 'onChange(prop(path)) требует один непустой строковый path.', sourcePath, expression))
      return null
    }
    if (!propNames.has(root)) {
      diagnostics.push(diagnostic('error', 'composition-hook-prop-missing', `onChange(prop(...)) ссылается на необъявленный Composition prop "${root}".`, sourcePath, expression))
      return null
    }
    return { kind: 'prop', path }
  }

  if (t.isCallExpression(expression) && t.isIdentifier(expression.callee, { name: 'fromData' })) {
    const reference = readStringArgument(expression, 0) ?? ''
    const [alias, ...segments] = reference.split('.')
    if (expression.arguments.length !== 1 || !alias || !segments.length || segments.some(segment => !segment.trim())) {
      diagnostics.push(diagnostic('error', 'composition-hook-data-path', 'onChange(fromData(...)) требует путь к полю Store в формате alias.path.', sourcePath, expression))
      return null
    }
    if (!data.some(item => item.kind === 'store' && (item.path ?? item.name) === alias)) {
      diagnostics.push(diagnostic('error', 'composition-hook-data-store', `onChange(fromData(...)) требует объявленный Store alias "${alias}".`, sourcePath, expression))
      return null
    }
    return { kind: 'data', data: alias, path: segments.join('.') }
  }

  diagnostics.push(diagnostic('error', 'composition-hook-change-source', 'onChange принимает runtime.output, prop(path) или fromData(alias.path).', sourcePath, argument))
  return null
}

function formatChangeSource(source: Extract<CompositionHook, { kind: 'change' }>['source']): string {
  switch (source.kind) {
    case 'runtime-output': return `${source.runtime}.${source.output}`
    case 'prop': return `prop(${source.path})`
    case 'data': return `fromData(${source.data}.${source.path})`
  }
}

function readOutputs(
  node: t.ObjectExpression,
  runtimeNames: Set<string>,
  scopeNames: Set<string>,
  diagnostics: DiagnosticDraft[],
): CompositionOutputDescriptor[] {
  const outputs: CompositionOutputDescriptor[] = []
  const declared = new Set<string>()
  for (const property of node.properties) {
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      continue
    }
    const key = propertyName(property.key)
    if (!key) {
      continue
    }
    if (declared.has(key)) {
      diagnostics.push(diagnostic('error', 'composition-output-duplicate', `Output "${key}" объявлен повторно.`, `outputs.${key}`, property))
      continue
    }
    declared.add(key)
    const chain = memberChain(property.value)
    if (!chain || !t.isIdentifier(chain.base.callee, { name: 'output' })) {
      diagnostics.push(diagnostic('error', 'composition-output-shape', `Output "${key}" должен начинаться с output().fromRuntime(...).`, `outputs.${key}`, property.value))
      continue
    }
    let runtime = ''
    let scope = ''
    let selected: string | undefined
    for (const modifier of chain.modifiers) {
      if (modifier.name === 'fromRuntime') {
        runtime = readStringArgument(modifier.call, 0) ?? ''
      }
      else if (modifier.name === 'fromScope') {
        scope = readStringArgument(modifier.call, 0) ?? ''
      }
      else if (modifier.name === 'select') {
        selected = readStringArgument(modifier.call, 0) ?? undefined
      }
      else { diagnostics.push(diagnostic('error', 'composition-output-method', `Output method ".${modifier.name}" не поддерживается.`, `outputs.${key}`, modifier.call)) }
    }
    if (runtime && scope) {
      diagnostics.push(diagnostic('error', 'composition-output-target-conflict', `Output "${key}" не может одновременно ссылаться на runtime и scope.`, `outputs.${key}`, property.value))
      continue
    }
    if (scope) {
      if (selected) {
        diagnostics.push(diagnostic('error', 'composition-output-scope-select', `Scope output "${key}" не поддерживает .select(...).`, `outputs.${key}`, property.value))
        continue
      }
      if (!scopeNames.has(scope)) {
        diagnostics.push(diagnostic('error', 'composition-output-scope', `Scope "${scope}" не найден.`, `outputs.${key}`, property.value))
        continue
      }
      outputs.push({ key, kind: 'scope', scope })
      continue
    }
    if (!runtimeNames.has(runtime)) {
      diagnostics.push(diagnostic('error', 'composition-output-runtime', `Runtime "${runtime}" не найден.`, `outputs.${key}`, property.value))
      continue
    }
    outputs.push({ key, kind: 'runtime', runtime, output: selected })
  }
  return outputs
}

function validatePersistKeys(runtimes: CompositionRuntimeDescriptor[], diagnostics: DiagnosticDraft[]): void {
  const keys = new Set<string>()
  for (const runtime of runtimes) {
    if (!runtime.persistKey) {
      continue
    }
    if (keys.has(runtime.persistKey)) {
      diagnostics.push(diagnostic('error', 'composition-persist-key-duplicate', `Persist key "${runtime.persistKey}" повторяется внутри Composition.`, `runtimes.${runtime.name}.persist`))
    }
    keys.add(runtime.persistKey)
  }
}

function validateBindingReferences(
  props: SourceFieldDefinition[],
  data: CompositionDataDescriptor[],
  runtimes: CompositionRuntimeDescriptor[],
  diagnostics: DiagnosticDraft[],
): void {
  const propNames = new Set(props.map(prop => prop.key))
  const dataByName = new Map(data.map(item => [item.path ?? item.name, item]))
  const runtimeByName = new Map(runtimes.map(runtime => [runtime.name, runtime]))
  for (const runtime of runtimes) {
    if (runtime.kind === 'filter-view') {
      const source = runtimeByName.get(runtime.identity)
      if (!source) {
        diagnostics.push(diagnostic(
          'error',
          'composition-filter-fields-source-missing',
          `filterView source runtime "${runtime.identity}" не найден.`,
          `runtimes.${runtime.name}`,
        ))
      }
      else if (source.kind !== 'filter') {
        diagnostics.push(diagnostic(
          'error',
          'composition-filter-fields-source-kind',
          `filterView source "${runtime.identity}" должен быть Filter runtime.`,
          `runtimes.${runtime.name}`,
        ))
      }
    }
    for (const [prop, binding] of Object.entries(runtime.props)) {
      for (const nestedBinding of flattenCompositionBindings(binding)) {
        if (nestedBinding.kind === 'expression') {
          for (const read of collectExpressionReads(nestedBinding.expression)) {
            const runtimeRef = read.source === 'composition-output' || read.source === 'composition-outputs' || read.source === 'composition-filter-fields' || read.source === 'composition-runtime-metadata'
              ? read.parameters?.[0]
              : undefined
            const dataRef = read.source === 'composition-data'
              ? findDataReference(String(read.parameters?.[0] ?? ''), dataByName)
              : undefined
            const propRef = read.source === 'prop'
              ? read.path.split('.')[0]
              : undefined
            if (runtimeRef && !runtimeByName.has(runtimeRef)) {
              diagnostics.push(diagnostic('error', 'composition-binding-runtime-missing', `Expression ссылается на отсутствующий runtime "${runtimeRef}".`, `runtimes.${runtime.name}.withProps.${prop}`))
            }
            if (read.source === 'composition-filter-fields' && runtimeRef && runtimeByName.get(runtimeRef)?.kind !== 'filter') {
              diagnostics.push(diagnostic('error', 'composition-binding-filter-runtime-kind', `fromFilter(...) должен ссылаться на Filter runtime, получен "${runtimeByName.get(runtimeRef)?.kind ?? ''}".`, `runtimes.${runtime.name}.withProps.${prop}`))
            }
            if (read.source === 'composition-data' && !dataRef) {
              diagnostics.push(diagnostic('error', 'composition-binding-data-missing', `Expression ссылается на отсутствующий data alias "${String(read.parameters?.[0] ?? '')}".`, `runtimes.${runtime.name}.withProps.${prop}`))
            }
            if (propRef && !propNames.has(propRef)) {
              diagnostics.push(diagnostic('error', 'composition-binding-prop-missing', `prop(...) ссылается на необъявленный Composition prop "${propRef}".`, `runtimes.${runtime.name}.withProps.${prop}`))
            }
          }
        }
        if ((nestedBinding.kind === 'output' || nestedBinding.kind === 'outputs' || nestedBinding.kind === 'filter-fields') && !runtimeByName.has(nestedBinding.runtime)) {
          diagnostics.push(diagnostic(
            'error',
            'composition-binding-runtime-missing',
            `Binding ссылается на отсутствующий runtime "${nestedBinding.runtime}".`,
            `runtimes.${runtime.name}.withProps.${prop}`,
          ))
        }
        if (nestedBinding.kind === 'runtime-metadata' && !runtimeByName.has(nestedBinding.runtime)) {
          diagnostics.push(diagnostic(
            'error',
            'composition-binding-runtime-missing',
            `metadataOf(...) ссылается на отсутствующий runtime "${nestedBinding.runtime}".`,
            `runtimes.${runtime.name}.withProps.${prop}`,
          ))
        }
        if (nestedBinding.kind === 'filter-fields' && runtimeByName.get(nestedBinding.runtime)?.kind !== 'filter') {
          diagnostics.push(diagnostic(
            'error',
            'composition-binding-filter-runtime-kind',
            `fromFilter(...) должен ссылаться на Filter runtime, получен "${runtimeByName.get(nestedBinding.runtime)?.kind ?? ''}".`,
            `runtimes.${runtime.name}.withProps.${prop}`,
          ))
        }
        if ((nestedBinding.kind === 'data' || nestedBinding.kind === 'data-view') && !dataByName.has(nestedBinding.data)) {
          diagnostics.push(diagnostic(
            'error',
            'composition-binding-data-missing',
            `fromData(...) ссылается на отсутствующий data alias "${nestedBinding.data}".`,
            `runtimes.${runtime.name}.withProps.${prop}`,
          ))
        }
      }
    }
    for (const publication of runtime.storeTo) {
      if (dataByName.get(publication.data)?.kind !== 'store') {
        diagnostics.push(diagnostic(
          'error',
          'composition-store-to-kind',
          `storeTo(...) должен ссылаться на store data, получен "${dataByName.get(publication.data)?.kind ?? ''}".`,
          `runtimes.${runtime.name}.storeTo`,
        ))
      }
    }
  }
}

function findDataReference(
  reference: string,
  dataByName: ReadonlyMap<string, CompositionDataDescriptor>,
): string | undefined {
  return [...dataByName.keys()]
    .sort((left, right) => right.length - left.length)
    .find(path => reference === path || reference.startsWith(`${path}.`))
}

function validateRuntimeCycles(
  runtimes: CompositionRuntimeDescriptor[],
  hooks: CompositionHook[],
  diagnostics: DiagnosticDraft[],
): void {
  const edges = new Map<string, string[]>()
  for (const runtime of runtimes) {
    const propEdges = Object.values(runtime.props)
      .flatMap(binding => flattenCompositionBindings(binding))
      .flatMap((binding) => {
        if (binding.kind === 'output' || binding.kind === 'outputs' || binding.kind === 'filter-fields') {
          return [binding.runtime]
        }
        if (binding.kind === 'expression') {
          return collectExpressionReads(binding.expression)
            .filter(read => read.source === 'composition-output' || read.source === 'composition-outputs' || read.source === 'composition-filter-fields')
            .map(read => read.parameters?.[0])
            .filter((value): value is string => Boolean(value))
        }
        return []
      })
    edges.set(runtime.name, runtime.kind === 'filter-view'
      ? [runtime.identity, ...propEdges]
      : propEdges)
  }
  for (const hook of hooks) {
    if (hook.kind === 'success') {
      edges.set(hook.target, [...(edges.get(hook.target) ?? []), hook.runtime])
    }
    else if (hook.kind === 'change' && hook.source.kind === 'runtime-output') {
      edges.set(hook.target, [...(edges.get(hook.target) ?? []), hook.source.runtime])
    }
    else if (hook.kind === 'change' && hook.source.kind === 'data') {
      const { data, path } = hook.source
      const publishers = runtimes.filter(runtime => runtime.storeTo.some(publication => (
        publication.data === data && Object.keys(publication.fields).some(target => (
          target === path || target.startsWith(`${path}.`) || path.startsWith(`${target}.`)
        ))
      )))
      edges.set(hook.target, [...(edges.get(hook.target) ?? []), ...publishers.map(runtime => runtime.name)])
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (name: string): boolean => {
    if (visiting.has(name)) {
      return true
    }
    if (visited.has(name)) {
      return false
    }
    visiting.add(name)
    const cycle = (edges.get(name) ?? []).some(visit)
    visiting.delete(name)
    visited.add(name)
    return cycle
  }
  for (const runtime of runtimes) {
    if (visit(runtime.name)) {
      diagnostics.push(diagnostic('error', 'composition-binding-cycle', `Runtime bindings/hooks содержат цикл около "${runtime.name}".`, `runtimes.${runtime.name}`))
      return
    }
  }
}

function flattenCompositionBindings(binding: CompositionBindingValue): CompositionBindingValue[] {
  return binding.kind === 'data-view'
    ? [binding, ...Object.values(binding.props).flatMap(flattenCompositionBindings)]
    : [binding]
}

function collectExpressionReads(expression: import('@/features/core/modules/source/domain/types/source-expression.types').SourceExpressionIR): Array<Extract<import('@/features/core/modules/source/domain/types/source-expression.types').SourceExpressionIR, { type: 'read' }>> {
  if (expression.type === 'read') {
    return [expression]
  }
  if (expression.type === 'operation') {
    return expression.arguments.flatMap(collectExpressionReads)
  }
  if (expression.type === 'array') {
    return expression.items.flatMap(collectExpressionReads)
  }
  if (expression.type === 'object') {
    return Object.values(expression.properties).flatMap(collectExpressionReads)
  }
  return []
}

function memberChain(raw: t.Expression): {
  base: t.CallExpression
  modifiers: Array<{ name: string, call: t.CallExpression }>
} | null {
  let current = unwrapExpression(raw)
  const modifiers: Array<{ name: string, call: t.CallExpression }> = []
  while (t.isCallExpression(current) && t.isMemberExpression(current.callee)) {
    const name = propertyName(current.callee.property)
    if (!name || !t.isExpression(current.callee.object)) {
      return null
    }
    modifiers.unshift({ name, call: current })
    current = unwrapExpression(current.callee.object)
  }
  return t.isCallExpression(current) ? { base: current, modifiers } : null
}

function sourceRange(node: t.Node): { start: number, end: number } {
  const start = Math.max(0, Number(node.start ?? 0))
  return {
    start,
    end: Math.max(start, Number(node.end ?? start)),
  }
}

function readDataTarget(raw: t.CallExpression['arguments'][number] | undefined): string | null {
  if (!raw || !t.isExpression(raw)) {
    return null
  }
  const expression = unwrapExpression(raw)
  return t.isCallExpression(expression) && t.isIdentifier(expression.callee, { name: 'data' })
    ? readStringArgument(expression, 0)
    : null
}

function readOutputReference(raw: t.Expression): string | null {
  const expression = unwrapExpression(raw)
  return t.isCallExpression(expression) && t.isIdentifier(expression.callee, { name: 'output' })
    ? readStringArgument(expression, 0)
    : null
}

function readCompositionDataViewBinding(
  expression: t.Expression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Extract<CompositionBindingValue, { kind: 'data-view' }> | null {
  if (!t.isCallExpression(expression) || !t.isMemberExpression(expression.callee)) {
    return null
  }
  if (propertyName(expression.callee.property) !== 'dataView' || !t.isExpression(expression.callee.object)) {
    return null
  }

  const sourceCall = unwrapExpression(expression.callee.object)
  if (!t.isCallExpression(sourceCall) || !t.isIdentifier(sourceCall.callee, { name: 'fromData' })) {
    return null
  }

  const sourceRef = readStringArgument(sourceCall, 0) ?? ''
  const dot = sourceRef.indexOf('.')
  const data = dot > 0 ? sourceRef.slice(0, dot) : sourceRef
  const path = dot > 0 ? sourceRef.slice(dot + 1) : ''
  const identity = readStringArgument(expression, 0)
  const propsNode = expression.arguments[1]
  if (!data || !identity || expression.arguments.length < 1 || expression.arguments.length > 2) {
    diagnostics.push(diagnostic(
      'error',
      'composition-binding-data-view-shape',
      'fromData(...).dataView(identity[, props]) требует data path и непустую DataView identity.',
      sourcePath,
      expression,
    ))
    return null
  }
  if (propsNode && !t.isObjectExpression(propsNode)) {
    diagnostics.push(diagnostic(
      'error',
      'composition-binding-data-view-props',
      'Второй аргумент .dataView(...) должен быть object literal props.',
      sourcePath,
      expression,
    ))
    return null
  }

  return {
    kind: 'data-view',
    data,
    path,
    identity,
    props: propsNode ? readBindings(propsNode, diagnostics, `${sourcePath}.dataView`) : {},
  }
}

function readFilterFieldsBinding(
  expression: t.Expression,
  diagnostics: DiagnosticDraft[],
  sourcePath: string,
): Extract<CompositionBindingValue, { kind: 'filter-fields' }> | null {
  const chain = memberChain(expression)
  if (!chain || !t.isIdentifier(chain.base.callee, { name: 'fromFilter' })) {
    return null
  }

  const runtime = readStringArgument(chain.base, 0)
  if (!runtime) {
    diagnostics.push(diagnostic('error', 'composition-binding-filter-runtime', 'fromFilter(runtime) требует имя Filter runtime.', sourcePath, expression))
    return null
  }

  const fieldsCall = chain.modifiers.find(modifier => modifier.name === 'fields')?.call
  if (!fieldsCall || chain.modifiers.some(modifier => modifier.name !== 'fields')) {
    diagnostics.push(diagnostic('error', 'composition-binding-filter-fields', 'fromFilter(...).fields([...]) требует единственный modifier .fields(...).', sourcePath, expression))
    return null
  }

  const fields = readStringArrayArgument(fieldsCall, 0)
  if (!fields) {
    diagnostics.push(diagnostic('error', 'composition-binding-filter-fields-array', '.fields(...) принимает массив field keys.', sourcePath, fieldsCall))
    return null
  }

  return { kind: 'filter-fields', runtime, fields: [...new Set(fields)] }
}

function readStringArrayArgument(call: t.CallExpression, index: number): string[] | null {
  const argument = call.arguments[index]
  if (!argument || !t.isArrayExpression(argument)) {
    return null
  }
  const out: string[] = []
  for (const element of argument.elements) {
    if (!element || !t.isStringLiteral(element)) {
      return null
    }
    out.push(element.value)
  }
  return out
}

function propertyValue(node: t.ObjectExpression, name: string): t.Expression | null {
  for (const property of node.properties) {
    if (t.isObjectProperty(property) && !property.computed && propertyName(property.key) === name && t.isExpression(property.value)) {
      return unwrapExpression(property.value)
    }
  }
  return null
}

function stringProperty(node: t.ObjectExpression, name: string): string | null {
  const value = propertyValue(node, name)
  return value && t.isStringLiteral(value) ? value.value : null
}

function numberProperty(node: t.ObjectExpression, name: string): number | null {
  const property = node.properties.find((item): item is t.ObjectProperty =>
    t.isObjectProperty(item) && !item.computed && propertyName(item.key) === name)
  if (!property || !t.isExpression(property.value)) {
    return null
  }
  const value = unwrapExpression(property.value)
  return t.isNumericLiteral(value) && Number.isFinite(value.value) ? value.value : null
}

function staticValue(node: t.Expression): { ok: true, value: unknown } | { ok: false } {
  if (t.isBinaryExpression(node) && ['+', '-', '*', '/'].includes(node.operator) && t.isExpression(node.left)) {
    const left = staticValue(unwrapExpression(node.left))
    const right = staticValue(unwrapExpression(node.right))
    if (left.ok && right.ok && typeof left.value === 'number' && typeof right.value === 'number') {
      const value = node.operator === '+' ? left.value + right.value : node.operator === '-' ? left.value - right.value : node.operator === '*' ? left.value * right.value : left.value / right.value
      if (Number.isFinite(value)) {
        return {
          ok: true,
          value,
        }
      }
    }
    return { ok: false }
  }
  if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) {
    return { ok: true, value: node.value }
  }
  if (t.isNullLiteral(node)) {
    return { ok: true, value: null }
  }
  if (t.isArrayExpression(node)) {
    const out: unknown[] = []
    for (const item of node.elements) {
      if (!item || !t.isExpression(item)) {
        return { ok: false }
      }
      const value = staticValue(unwrapExpression(item))
      if (!value.ok) {
        return value
      }
      out.push(value.value)
    }
    return { ok: true, value: out }
  }
  if (t.isObjectExpression(node)) {
    const out: Record<string, unknown> = {}
    for (const property of node.properties) {
      if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
        return { ok: false }
      }
      const key = propertyName(property.key)
      if (!key) {
        return { ok: false }
      }
      const value = staticValue(unwrapExpression(property.value))
      if (!value.ok) {
        return value
      }
      out[key] = value.value
    }
    return { ok: true, value: out }
  }
  return { ok: false }
}
