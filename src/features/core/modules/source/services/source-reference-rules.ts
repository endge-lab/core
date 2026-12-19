import type { SourceDocumentReferenceTarget } from '@/features/core/modules/source/domain/types/source-engine.types'
import type { SourceDocumentReferenceRules } from '@/features/core/modules/source/services/source-document-reference'

import { collectSourceDocumentReferences, typedReferenceRules } from '@/features/core/modules/source/services/source-document-reference'
import { collectTypeSourceReferences } from '@/features/core/modules/source/services/type-source-references'

// Правила ссылок языков Source. Стратегии редактора и анализ ссылок общих модулей
// читают одну таблицу, поэтому навигация и квалификация не расходятся.
export const COMPOSITION_REFERENCE_RULES: SourceDocumentReferenceRules = {
  functions: {
    component: 'component',
    composition: 'composition',
    filter: 'filter',
    filterView: 'filter',
    i18n: 'i18n-bundles',
    mock: 'mock',
    query: 'query',
    stream: 'stream',
    store: 'store',
    style: 'style',
    vocab: 'vocabs',
    resource: 'module-resource',
  },
  methods: {
    component: 'component',
    dataView: 'data-view',
  },
}

export const QUERY_REFERENCE_RULES: SourceDocumentReferenceRules = {
  functions: { converter: 'converter', dataView: 'data-view', filter: 'filter' },
  methods: { convert: 'converter', dataView: 'data-view' },
  properties: [{ property: 'profile', parentProperty: 'auth', target: 'auth-profile' }],
}

export const STORE_REFERENCE_RULES: SourceDocumentReferenceRules = {
  functions: { converter: 'converter', dataView: 'data-view', mock: 'mock' },
  methods: { convert: 'converter', dataView: 'data-view' },
}

export const COMPUTATION_REFERENCE_RULES: SourceDocumentReferenceRules = {
  functions: { computation: 'computation' },
}

export const DATA_VIEW_REFERENCE_RULES: SourceDocumentReferenceRules = {
  functions: { converter: 'converter', dataView: 'data-view' },
  methods: { convert: 'converter', dataView: 'data-view' },
}

// Коллекция backend для логической цели ссылки.
export const REFERENCE_TARGET_COLLECTIONS: Partial<Record<SourceDocumentReferenceTarget, string>> = {
  'type': 'types',
  'query': 'queries',
  'store': 'stores',
  'update': 'updates',
  'composition': 'compositions',
  'component': 'components',
  'computation': 'computations',
  'converter': 'converters',
  'filter': 'filters',
  'style': 'styles',
  'i18n-bundles': 'i18n-bundles',
  'mock': 'mocks',
  'data-view': 'data-views',
  'stream': 'streams',
  'vocabs': 'vocabs',
  'auth-profile': 'auth-profiles',
  'action': 'actions',
}

const RULES_BY_COLLECTION: Partial<Record<string, SourceDocumentReferenceRules>> = {
  'compositions': COMPOSITION_REFERENCE_RULES,
  'queries': QUERY_REFERENCE_RULES,
  'stores': STORE_REFERENCE_RULES,
  'computations': COMPUTATION_REFERENCE_RULES,
  'data-views': DATA_VIEW_REFERENCE_RULES,
}

export interface SourceReferenceOccurrence {
  target: SourceDocumentReferenceTarget
  collection: string | undefined
  identity: string
  // Диапазон, заменяемый при переписывании ссылки.
  replaceRange: { start: number, end: number }
  // Литерал строки (true) или идентификатор Type (false).
  quoted: boolean
}

// Возвращает все ссылки Source документа коллекции по AST.
export function listSourceReferences(collection: string, source: string): SourceReferenceOccurrence[] {
  if (!source) {
    return []
  }
  if (collection === 'types') {
    return collectTypeSourceReferences(source).map(reference => ({
      target: 'type' as const,
      collection: 'types',
      identity: reference.identity,
      replaceRange: reference.normalizationRange,
      quoted: false,
    }))
  }
  const rules = typedReferenceRules({
    ...RULES_BY_COLLECTION[collection],
    functions: { ...RULES_BY_COLLECTION[collection]?.functions, type: 'type' },
  })
  return collectSourceDocumentReferences(source, rules).map(location => ({
    target: location.reference.target,
    collection: REFERENCE_TARGET_COLLECTIONS[location.reference.target],
    identity: location.reference.identity,
    replaceRange: location.identityRange,
    quoted: source[location.identityRange.start] === '\'' || source[location.identityRange.start] === '"',
  }))
}

// Переписывает выбранные ссылки Source по диапазонам AST. rewrite возвращает новую
// identity или null, чтобы оставить ссылку без изменений.
export function rewriteSourceReferences(
  collection: string,
  source: string,
  rewrite: (reference: SourceReferenceOccurrence) => string | null,
): string {
  const replacements = listSourceReferences(collection, source)
    .map(reference => ({ reference, identity: rewrite(reference) }))
    .filter((item): item is { reference: SourceReferenceOccurrence, identity: string } => item.identity != null && item.identity !== item.reference.identity)
    .sort((left, right) => right.reference.replaceRange.start - left.reference.replaceRange.start)
  let result = source
  for (const { reference, identity } of replacements) {
    const literal = `'${identity.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`
    const text = reference.quoted ? literal : collection === 'types' ? `type(${literal})` : literal
    result = result.slice(0, reference.replaceRange.start) + text + result.slice(reference.replaceRange.end)
  }
  return result
}
