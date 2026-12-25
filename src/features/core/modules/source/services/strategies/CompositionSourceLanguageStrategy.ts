import type {
  SourceKind,
  SourceLanguageCompletion,
  SourceLanguageContext,
  SourceLanguageStrategy,
  SourceLanguageValidationResult,
} from '@/features/core/modules/source/domain/types/source-engine.types'
import { Endge } from '@/features/core/kernel/endge'
import { compileCompositionSource } from '@/features/core/modules/source/services/compilers/composition-source-compile'

import {
  compositionSourceI18nHints,
  compositionSourceI18nReferenceAt,
} from '@/features/core/modules/source/services/composition-source-i18n-hints'
import { normalizeCompositionSourceTypeReferences } from '@/features/core/modules/source/services/composition-source-normalize'
import { resolveTypedSourceDocumentReference, typedSourceTypeReferenceHighlights } from '@/features/core/modules/source/services/source-document-reference'
import { createTypeScriptLikeSourceSyntax } from '@/features/core/modules/source/services/source-language-syntax'
import { COMPOSITION_REFERENCE_RULES } from '@/features/core/modules/source/services/source-reference-rules'
import { VALUE_EXPRESSION_COMPLETIONS, VALUE_EXPRESSION_FUNCTION_NAMES, VALUE_EXPRESSION_METHOD_NAMES } from '@/features/core/modules/source/services/value-expression-language'
import { COMPOSITION_DEFAULT_SOURCE } from '@/features/core/modules/source/templates/composition.default.source'

const COMPOSITION_COMPLETIONS: SourceLanguageCompletion[] = [
  { label: 'controller', kind: 'function', insertText: `controller('endge.collection-window')`, detail: 'Code-owned controller runtime' },
  { label: 'collection-window-cache', kind: 'function', insertText: `controller('endge.collection-window')
  .withProps({ batchSize: 100, prefetchRows: 20, maxLoadedRows: 1000, retention: { beforeRows: 200, afterRows: 400 } })
  .withDependencies({ state: { store: data('orders'), path: 'window', update: 'orders-window-commit' }, load: { query: 'orders-page', output: 'page', cache: { key: 'orders-pages-v1', storage: 'indexeddb', strategy: 'stale-while-revalidate', maxAgeMs: 60000, maxStaleMs: 600000, maxEntries: 500, maxBytes: 52428800 } } })`, detail: 'Bounded active window and optional memory/IndexedDB page cache' },
  { label: 'withDependencies', kind: 'function', insertText: `.withDependencies({ state: { store: data('orders'), path: 'window', update: 'orders-window-commit' }, load: { query: 'orders-page', output: 'page' } })`, detail: 'Typed controller dependencies' },
  { label: 'target', kind: 'function', insertText: `target('timelineRuntime', 'chart')`, detail: 'Address a mounted tag by Component runtime alias and ref in executeAction' },
  { label: 'command', kind: 'function', insertText: `.command('controllerAlias', 'setViewport', event())`, detail: 'Route a Component event to a controller instance command' },
  { label: 'defineComposition', kind: 'snippet', insertText: COMPOSITION_DEFAULT_SOURCE.trimEnd(), detail: 'Создать Composition source' },
  { label: 'metadata', kind: 'property', insertText: `metadata: {\n  'namespace.feature': {},\n},`, detail: 'Статическая metadata Composition' },
  { label: 'dataMode', kind: 'property', insertText: `dataMode: 'mock',`, detail: 'Override runtime data mode for this Composition subtree' },
  { label: 'includeMocks', kind: 'property', insertText: `includeMocks: true,`, detail: 'Always deliver Mock data of the Composition tree, even in live mode' },
  { label: 'props', kind: 'property', insertText: `props: defineProps({\n  value: field('Object'),\n}),`, detail: 'Typed public Composition props' },
  { label: 'previewProps', kind: 'property', insertText: `previewProps: definePreviewProps({\n  propName: {},\n}),`, detail: 'Preview-only props: static JSON values or mock(identity)' },
  { label: 'mock', kind: 'function', insertText: `mock('identity')`, detail: 'RMock value for one preview prop' },
  { label: 'filter', kind: 'function', insertText: `filter('identity')`, detail: 'Filter runtime' },
  { label: 'store', kind: 'function', insertText: `store('identity')`, detail: 'Contextual Store data: nearest provider or local fallback' },
  { label: 'vocab', kind: 'function', insertText: `vocab('identity')`, detail: 'Shared Vocab data loaded into Raph on scope activation' },
  { label: 'policy', kind: 'function', insertText: `.policy({
  strategy: 'cache-first',
  maxAgeMs: null,
  onError: 'fail',
})`, detail: 'Vocab cache and loading policy' },
  { label: 'isolated', kind: 'function', insertText: `.isolated()`, detail: 'Always create a local Store instance' },
  { label: 'injected', kind: 'function', insertText: `.injected()`, detail: 'Require an ancestor or explicit Store provider' },
  { label: 'slot', kind: 'function', insertText: `.slot('name')`, detail: 'Select a named Store provider slot' },
  { label: 'fromData', kind: 'function', insertText: `fromData('store.field')`, detail: 'Composition data binding' },
  { label: 'fromData.dataView', kind: 'function', insertText: `fromData('store.field').dataView('data-view-identity', {
  search: fromOutput('filter', 'search'),
})`, detail: 'Parameterized materialized DataView binding' },
  { label: 'storeTo', kind: 'function', insertText: `.storeTo(data('store'), {
  raw: output('raw'),
})`, detail: 'Atomic Query output publication to Store data' },
  { label: 'cache', kind: 'function', insertText: `.cache({
  storage: 'indexeddb',
  strategy: 'network-first',
})`, detail: 'Query REST GET: conditional If-None-Match revalidation, 304 restores the stored JSON response' },
  { label: 'filterView', kind: 'function', insertText: `filterView('filter')`, detail: 'Renderable Filter view runtime' },
  { label: 'query', kind: 'function', insertText: `query('identity').withProps({})`, detail: 'Query runtime' },
  { label: 'stream', kind: 'function', insertText: `stream('identity').batch({ maxItems: 50, maxWaitMs: 16 }).dispatchTo(data('firstStore'), data('secondStore'))`, detail: 'Stream runtime routed to Store updates' },
  { label: 'batch', kind: 'function', insertText: `.batch({ maxItems: 50, maxWaitMs: 16 })`, detail: 'Composition-owned Stream batching' },
  { label: 'dispatchTo', kind: 'function', insertText: `.dispatchTo(data('store'))`, detail: 'Dispatch Stream or Component events to Store update handlers' },
  { label: 'onEvent', kind: 'function', insertText: `onEvent('componentRuntime', 'edited').applyUpdate(data('store'), update('update-identity'))`, detail: 'Route one Component Event explicitly' },
  { label: 'component', kind: 'function', insertText: `component('identity').withProps({})`, detail: 'Component runtime' },
  { label: 'composition', kind: 'function', insertText: `composition('identity')`, detail: 'Nested Composition runtime' },
  { label: 'isolateStartupErrors', kind: 'function', insertText: '.isolateStartupErrors()', detail: 'Keep the owner mounted if this startup Composition fails' },
  { label: 'contextSwitch', kind: 'function', insertText: `contextSwitch({
  default: composition('default-composition'),
  cases: [
    { when: { region: 'eu' }, use: composition('regional-composition') },
  ],
})`, detail: 'Compile-time runtime selection by structural context' },
  { label: 'withData', kind: 'function', insertText: `.withData({
  childAlias: data('parentAlias'),
})`, detail: 'Explicit Store data binding for nested Composition' },
  { label: 'scope', kind: 'function', insertText: `scope({\n  data: {},\n  resources: {},\n  runtimes: {},\n}).activateOn(manual())`, detail: 'Data/resource/runtime lifecycle scope' },
  { label: 'style', kind: 'function', insertText: `style('style-identity')`, detail: 'Owned EndgeCSS resource' },
  { label: 'activateOn', kind: 'function', insertText: `.activateOn(startup())`, detail: 'Instance activation override' },
  { label: 'enabledWhen', kind: 'function', insertText: `.enabledWhen(context({ tenant: 'kzn' }))`, detail: 'Build-time condition: excluded from the program when facets do not match' },
  { label: 'activateWhen', kind: 'function', insertText: `.activateWhen(fromData('alias.path'))`, detail: 'Runtime condition: activate when true, deactivate when false (not with activateOn)' },
  { label: 'fromScope', kind: 'function', insertText: `output().fromScope('scope.path')`, detail: 'Public RuntimeScope handle' },
  { label: 'fromOutput', kind: 'function', insertText: `fromOutput('runtime')`, detail: 'All runtime outputs; pass a second argument to select one output' },
  { label: 'metadataOf', kind: 'function', insertText: `metadataOf('runtime')`, detail: 'All runtime metadata; pass a second argument to select one namespace' },
  { label: 'fromFilter', kind: 'function', insertText: `fromFilter('filter').fields([])`, detail: 'Filter fields runtime slice binding' },
  { label: 'fromStore', kind: 'function', insertText: `fromStore('path')`, detail: 'Raph store binding' },
  { label: 'onChange', kind: 'function', insertText: `onChange('runtime.output').debounce(200).run('query')`, detail: 'Run Query after a runtime output, public prop, or fromData Store field changes' },
  { label: 'onSuccess', kind: 'function', insertText: `onSuccess('query').run('dependent-query')`, detail: 'Run after Query succeeds' },
]

export class CompositionSourceLanguageStrategy implements SourceLanguageStrategy {
  public readonly id = 'source-language:composition'
  public readonly sourceKind: SourceKind = 'composition'
  public readonly syntax = createTypeScriptLikeSourceSyntax({
    alias: 'Endge Composition Source',
    extension: '.endge-composition.ts',
    keywords: [
      'controller',
      'command',
      'withDependencies',
      'component',
      'composition',
      'contextSwitch',
      'control',
      'data',
      'dataView',
      'defineComposition',
      'definePreviewProps',
      'defineProps',
      'filter',
      'filterView',
      'fromData',
      'fromFilter',
      'fromOutput',
      'fromStore',
      'manual',
      'mock',
      'onChange',
      'onMount',
      'onSuccess',
      'onEvent',
      'event',
      'action',
      'update',
      'output',
      'policy',
      'query',
      'metadata',
      'resources',
      'scope',
      'startup',
      'stream',
      'store',
      'style',
      'i18n',
      'operationHistory',
      'vocab',
      ...VALUE_EXPRESSION_FUNCTION_NAMES,
    ],
    functions: [
      'activateOn',
      'activateWhen',
      'applyUpdate',
      'batch',
      'cache',
      'controller',
      'command',
      'withDependencies',
      'component',
      'contextSwitch',
      'contextual',
      'controls',
      'dataView',
      'debounce',
      'dispatchTo',
      'enabledWhen',
      'executeAction',
      'fields',
      'fromRuntime',
      'fromScope',
      'injected',
      'isolated',
      'isolateStartupErrors',
      'mutate',
      'persist',
      'policy',
      'run',
      'select',
      'slot',
      'store',
      'storeTo',
      'vocab',
      'withData',
      'withProps',
      'withRenderers',
      ...VALUE_EXPRESSION_METHOD_NAMES,
    ],
    properties: ['activateOn', 'cases', 'data', 'dataMode', 'default', 'hooks', 'includeMocks', 'key', 'metadata', 'outputs', 'previewProps', 'props', 'resources', 'runtimes', 'use', 'when'],
  })

  public supports(sourceKind: SourceKind | string): boolean {
    return sourceKind === this.sourceKind
  }

  public createDefaultSource(): string {
    return COMPOSITION_DEFAULT_SOURCE
  }

  public normalize(source: string): string {
    return normalizeCompositionSourceTypeReferences(source)
  }

  public validate(source: string): SourceLanguageValidationResult {
    const result = compileCompositionSource(source)
    const ok = !result.diagnostics.some(item => item.severity === 'error')
    return { ok, diagnostics: result.diagnostics, message: ok ? undefined : 'Composition source contains validation errors.' }
  }

  public completions(_context: SourceLanguageContext): SourceLanguageCompletion[] {
    return [...COMPOSITION_COMPLETIONS, ...VALUE_EXPRESSION_COMPLETIONS, ...sharedModuleCompletions()]
  }

  public resolveReference(context: SourceLanguageContext) {
    return resolveTypedSourceDocumentReference(context, COMPOSITION_REFERENCE_RULES) ?? compositionSourceI18nReferenceAt(context)
  }

  public semanticHighlights(context: SourceLanguageContext) {
    return typedSourceTypeReferenceHighlights(context)
  }

  public inlineHints(context: SourceLanguageContext) {
    return compositionSourceI18nHints(context)
  }
}

// Exports of shared modules connected to the workspace: resources and public documents.
function sharedModuleCompletions(): SourceLanguageCompletion[] {
  const registry = Endge.domain.sharedModules
  const result: SourceLanguageCompletion[] = []
  for (const module of registry.list()) {
    for (const resource of module.resources) {
      result.push({ label: `resource('${module.identity}:${resource.id}')`, kind: 'function', insertText: `resource('${module.identity}:${resource.id}')`, detail: `${resource.contract} · ${module.name}`, documentation: resource.label })
    }
    for (const [collection, call] of [['compositions', 'composition'], ['queries', 'query'], ['components', 'component'], ['stores', 'store'], ['types', 'type']] as const) {
      for (const document of module.documents[collection] ?? []) {
        if (document.exported === true) {
          const reference = `${module.identity}:${String(document.identity)}`
          result.push({ label: `${call}('${reference}')`, kind: 'function', insertText: `${call}('${reference}')`, detail: `${collection} · ${module.name}` })
        }
      }
    }
  }
  return result
}
