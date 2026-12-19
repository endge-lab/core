import type { SharedModuleRegistry } from '@/features/core/modules/domain/shared-modules/shared-modules'
import type { ProgramDependency, ProgramDiagnostic } from '@/features/core/modules/program/domain/types/program.types'
import type { CompositionProgramPayload } from '@/features/core/modules/source/domain/types/composition-source.types'

import { parseModuleResourceReference, parseModuleResourceSelection, parseQualifiedReference } from '@/features/core/modules/runtime/module/module-reference'

type Diagnostic = Omit<ProgramDiagnostic, 'entityRef'>

// Program entity type -> backend collection of shared module documents.
const ENTITY_COLLECTIONS: Readonly<Record<string, string>> = {
  'type': 'types',
  'query': 'queries',
  'store': 'stores',
  'update': 'updates',
  'composition': 'compositions',
  'component': 'components',
  'componentSFC': 'components',
  'component-sfc': 'components',
  'computation': 'computations',
  'converter': 'converters',
  'filter': 'filters',
  'style': 'styles',
  'i18n-bundle': 'i18n-bundles',
  'i18nBundle': 'i18n-bundles',
  'mock': 'mocks',
  'data-view': 'data-views',
  'dataView': 'data-views',
}

export function entityCollection(entityType: string): string | undefined {
  return ENTITY_COLLECTIONS[entityType]
}

/**
 * Explains "*-missing" diagnostics of qualified references whose module is not
 * connected, so the author sees the cause instead of a missing document only.
 */
export function explainMissingSharedReferences(registry: SharedModuleRegistry, diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const result: Diagnostic[] = []
  const seen = new Set<string>()
  for (const diagnostic of diagnostics) {
    if (!diagnostic.code?.endsWith('-missing')) {
      continue
    }
    for (const match of diagnostic.message.matchAll(/"([a-z0-9]+(?:-[a-z0-9]+)*):([^"\s:]+)"/g)) {
      const module = match[1]!
      if (registry.isConnected(module) || seen.has(module)) {
        continue
      }
      seen.add(module)
      result.push({ severity: 'error', code: 'module-not-connected', message: `Модуль "${module}" не подключён к рабочему пространству: ссылка "${match[0].slice(1, -1)}" недоступна.`, sourcePath: diagnostic.sourcePath })
    }
  }
  return result
}

/**
 * Checks references between workspace documents and shared module documents:
 * the module must be connected, a consumer may only use exported documents, and
 * a module document may not reach a document of the consumer workspace.
 */
export function validateSharedDocumentReferences(
  registry: SharedModuleRegistry,
  owner: { collection: string | undefined, identity: string | undefined },
  dependencies: readonly ProgramDependency[],
  // Persisted document of the consumer workspace; built-ins and code-defined entities are not.
  isWorkspaceDocument: (collection: string, identity: string) => boolean = () => true,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const ownerModule = owner.collection && owner.identity ? registry.owner(owner.collection, owner.identity)?.module : undefined
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    const identity = typeof dependency.identity === 'string' ? dependency.identity : undefined
    const collection = ENTITY_COLLECTIONS[String(dependency.entityType)]
    if (!identity || !collection) {
      continue
    }
    const key = `${collection}:${identity}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const qualified = parseQualifiedReference(identity)
    if (qualified) {
      const module = registry.get(qualified.module)
      if (!module) {
        diagnostics.push({ severity: 'error', code: 'module-not-connected', message: `Модуль "${qualified.module}" не подключён к рабочему пространству: ссылка "${identity}" недоступна.`, sourcePath: identity })
        continue
      }
      const target = registry.owner(collection, identity)
      if (!target) {
        diagnostics.push({ severity: 'error', code: 'module-export-missing', message: `В опубликованном состоянии модуля "${qualified.module}" нет документа "${qualified.entity}" (${collection}).`, sourcePath: identity })
        continue
      }
      if (!target.exported && ownerModule !== target.module) {
        diagnostics.push({ severity: 'error', code: 'module-export-private', message: `Документ "${identity}" не экспортирован модулем. Используйте публичный вход модуля.`, sourcePath: identity })
      }
      if (module.archived) {
        diagnostics.push({ severity: 'warning', code: 'module-archived', message: `Модуль "${qualified.module}" находится в архиве. Ссылки работают на последнем опубликованном состоянии.`, sourcePath: identity })
      }
      continue
    }
    if (ownerModule && !dependency.validationOnly && isWorkspaceDocument(collection, identity)) {
      diagnostics.push({ severity: 'error', code: 'module-reference-escapes-owner', message: `Документ модуля "${ownerModule}" ссылается на "${identity}" рабочего пространства. Модуль может ссылаться только на свои документы и экспорты подключённых модулей.`, sourcePath: identity })
    }
  }
  return diagnostics
}

/**
 * Validates resource('module:export') in Composition resources and withRenderers,
 * including every static contextSwitch branch.
 */
export function validateCompositionSharedResources(
  registry: SharedModuleRegistry,
  payload: Pick<CompositionProgramPayload, 'resources' | 'runtimes'>,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const check = (reference: string | null | undefined, contract: string | undefined, sourcePath: string, branch: boolean): void => {
    if (!reference) {
      return
    }
    const parsed = parseModuleResourceReference(reference)
    if (!parsed) {
      return
    }
    const module = registry.get(parsed.module)
    if (!module) {
      diagnostics.push({ severity: 'error', code: 'module-not-connected', message: `Модуль "${parsed.module}" не подключён к рабочему пространству${branch ? ' (ветка contextSwitch)' : ''}.`, sourcePath })
      return
    }
    const resource = module.resources.find(item => item.id === parsed.export)
    if (!resource) {
      diagnostics.push({ severity: 'error', code: 'module-resource-missing', message: `Модуль "${parsed.module}" не экспортирует ресурс "${parsed.export}"${branch ? ' (ветка contextSwitch)' : ''}.`, sourcePath })
      return
    }
    if (contract && resource.contract !== contract) {
      diagnostics.push({ severity: 'error', code: 'module-resource-contract', message: `Ресурс "${reference}" имеет контракт ${resource.contract}, ожидается ${contract}.`, sourcePath })
    }
    if (module.archived) {
      diagnostics.push({ severity: 'warning', code: 'module-archived', message: `Модуль "${parsed.module}" находится в архиве.`, sourcePath })
    }
  }
  for (const resource of payload.resources) {
    if (resource.kind !== 'module-resource') {
      continue
    }
    const sourcePath = `resources.${resource.path}`
    if (resource.contextSwitch) {
      check(resource.contextSwitch.default, undefined, `${sourcePath}.default`, true)
      resource.contextSwitch.cases.forEach((item, index) => check(item.reference, undefined, `${sourcePath}.cases.${index}.use`, true))
    }
    else {
      check(resource.reference, undefined, sourcePath, false)
    }
  }
  for (const runtime of payload.runtimes) {
    const variants = runtime.rendererVariants ?? {}
    for (const [tag, selection] of Object.entries(runtime.renderers ?? {})) {
      const values = variants[tag as keyof typeof variants] ?? [selection]
      for (const value of values) {
        check(parseModuleResourceSelection(value), `sfc-renderer:${tag}`, `runtimes.${runtime.name}.withRenderers.${tag}`, values.length > 1)
      }
    }
    for (const [tag, values] of Object.entries(variants)) {
      if (!(tag in (runtime.renderers ?? {}))) {
        for (const value of values ?? []) {
          check(parseModuleResourceSelection(value), `sfc-renderer:${tag}`, `runtimes.${runtime.name}.withRenderers.${tag}`, true)
        }
      }
    }
  }
  return diagnostics
}
