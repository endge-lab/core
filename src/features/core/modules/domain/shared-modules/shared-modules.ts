import type { EndgeLiveDomainDocument } from '@/features/core/modules/domain/types/document/domain-snapshot.type'
import type { ModuleReference } from '@/features/core/modules/runtime/module/module-reference'

import { parseQualifiedReference } from '@/features/core/modules/runtime/module/module-reference'
import { rewriteSourceReferences } from '@/features/core/modules/source/services/source-reference-rules'

// Live state of a shared module as seen by a subscribed workspace (delivered documents only).
export interface EndgeSharedModuleCommit {
  id: string
  sequence: number
  createdAt: string
}

export interface EndgeSharedModuleFolder {
  id: string
  identity: string
  displayName: string
  description?: string | null
  parentIdentity?: string | null
}

export interface EndgeSharedModuleArtifact {
  id: string
  sha256: string
  hasCss: boolean
  // Backend address of module.js for a live workspace.
  js: string
  css?: string
  // Inline code of an autonomous bundle; preferred over addresses.
  code?: { js: string, css?: string }
}

// Exported runtime resource: declarative preset or code renderer.
export interface EndgeSharedModuleResource {
  id: string
  reference: string
  kind: 'renderer' | 'timeline-preset'
  contract: string
  label: string
  description?: string | null
  folderIdentity?: string | null
  entrypoint?: string | null
  definition?: Record<string, unknown> | null
  artifactId?: string | null
  artifact?: EndgeSharedModuleArtifact | null
}

// `modules[]` item of GET /api/v1/domain.
export interface EndgeLiveSharedModule {
  identity: string
  name: string
  description?: string
  archived: boolean
  commit: EndgeSharedModuleCommit | null
  folders: EndgeSharedModuleFolder[]
  documents: Partial<Record<string, EndgeLiveDomainDocument[]>>
  resources: EndgeSharedModuleResource[]
}

// Owner record of a materialized module document.
export interface EndgeSharedDocumentOwner {
  module: string
  collection: string
  identity: string
  qualifiedIdentity: string
  exported: boolean
}

// Collections a module may own, mapped to plain domain keys.
export const SHARED_MODULE_PLAIN_KEYS: Readonly<Record<string, string>> = {
  'types': 'types',
  'queries': 'queries',
  'stores': 'stores',
  'updates': 'updates',
  'compositions': 'compositions',
  'components': 'componentSFCs',
  'computations': 'computations',
  'converters': 'converters',
  'filters': 'filters',
  'styles': 'styles',
  'i18n-bundles': 'i18nBundles',
  'mocks': 'mocks',
  'data-views': 'dataViews',
}

export function qualifiedIdentity(module: string, identity: string): string {
  return `${module}:${identity}`
}

// Delivered implementation identity of a resource (not a consumer-chosen version).
export async function sharedResourceReference(module: string, resource: EndgeSharedModuleResource): Promise<ModuleReference> {
  if (resource.artifact) {
    return { identity: module, version: `artifact:${resource.artifact.sha256}`, resource: resource.id }
  }
  return { identity: module, version: `preset:${await sha256(stableJSON(resource.definition ?? {}))}`, resource: resource.id }
}

function stableJSON(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJSON).join(',')}]`
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().map(key => `${JSON.stringify(key)}:${stableJSON((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Registry of shared modules connected to the loaded workspace. It owns the
 * connection status, the last commit reference, exports and the owner of every
 * materialized module document. A connected module only exposes exports; it
 * never activates runtime code by itself.
 */
export class SharedModuleRegistry {
  private _modules = new Map<string, EndgeLiveSharedModule>()
  private _owners = new Map<string, EndgeSharedDocumentOwner>()
  private _ownersById = new Map<string, EndgeSharedDocumentOwner>()

  public replace(modules: readonly EndgeLiveSharedModule[]): void {
    this._modules = new Map(modules.map(module => [module.identity, module]))
    this._owners = new Map()
    this._ownersById = new Map()
    for (const module of modules) {
      for (const [collection, documents] of Object.entries(module.documents ?? {})) {
        for (const document of documents ?? []) {
          const identity = String(document.identity ?? '')
          const qualified = qualifiedIdentity(module.identity, identity)
          const owner = {
            module: module.identity,
            collection,
            identity,
            qualifiedIdentity: qualified,
            exported: document.exported === true,
          }
          this._owners.set(`${collection}:${qualified}`, owner)
          this._ownersById.set(document.state.id, owner)
        }
      }
    }
  }

  public clear(): void {
    this.replace([])
  }

  public list(): EndgeLiveSharedModule[] {
    return [...this._modules.values()]
  }

  public get(identity: string): EndgeLiveSharedModule | undefined {
    return this._modules.get(identity)
  }

  public isConnected(identity: string): boolean {
    return this._modules.has(identity)
  }

  // Owner of a materialized module document by collection and qualified identity.
  public owner(collection: string, identity: string): EndgeSharedDocumentOwner | undefined {
    return this._owners.get(`${collection}:${identity}`)
  }

  public ownerById(id: string): EndgeSharedDocumentOwner | undefined {
    return this._ownersById.get(id)
  }

  public resource(reference: string): { module: EndgeLiveSharedModule, resource: EndgeSharedModuleResource } | undefined {
    const parsed = parseQualifiedReference(reference)
    const module = parsed && this._modules.get(parsed.module)
    const resource = module?.resources.find(item => item.id === parsed?.entity)
    return module && resource ? { module, resource } : undefined
  }

  // Exported resources of connected modules, optionally filtered by contract.
  public resources(contract?: string): Array<{ module: EndgeLiveSharedModule, resource: EndgeSharedModuleResource }> {
    return this.list().flatMap(module => module.resources
      .filter(resource => !contract || resource.contract === contract)
      .map(resource => ({ module, resource })))
  }
}

/**
 * Materializes delivered module documents as regular domain documents under the
 * stable `module:entity` identity. Unqualified references inside a module
 * document that point to documents of the same module are qualified through the
 * AST, so internal links never resolve to same-named consumer documents.
 */
export function materializeSharedModuleDocuments(modules: readonly EndgeLiveSharedModule[]): Record<string, Record<string, unknown>[]> {
  const result: Record<string, Record<string, unknown>[]> = {}
  for (const module of modules) {
    const own = new Map<string, Set<string>>()
    for (const [collection, documents] of Object.entries(module.documents ?? {})) {
      own.set(collection, new Set((documents ?? []).map(document => String(document.identity ?? ''))))
    }
    for (const [collection, documents] of Object.entries(module.documents ?? {})) {
      const key = SHARED_MODULE_PLAIN_KEYS[collection]
      if (!key) {
        continue
      }
      for (const document of documents ?? []) {
        const { state, folderIdentity: _folder, exported: _exported, ...rest } = document
        const identity = String(rest.identity ?? '')
        const displayName = String(rest.displayName ?? rest.name ?? identity)
        const item: Record<string, unknown> = {
          ...rest,
          id: state.id,
          identity: qualifiedIdentity(module.identity, identity),
          name: displayName,
          displayName,
          folderId: null,
          workspaceFolderId: null,
        }
        if (typeof rest.source === 'string') {
          item.source = qualifyModuleSource(collection, rest.source, module.identity, own)
        }
        if (collection === 'updates' && typeof rest.storeIdentity === 'string' && own.get('stores')?.has(rest.storeIdentity)) {
          item.storeIdentity = qualifiedIdentity(module.identity, rest.storeIdentity)
        }
        ;(result[key] ??= []).push(item)
      }
    }
  }
  return result
}

// Qualifies unqualified references of a module document that target its own module.
export function qualifyModuleSource(
  collection: string,
  source: string,
  module: string,
  own: ReadonlyMap<string, ReadonlySet<string>>,
): string {
  return rewriteSourceReferences(collection, source, (reference) => {
    if (!reference.collection || parseQualifiedReference(reference.identity)) {
      return null
    }
    // Workspace-bound kinds (auth profiles, vocabs, streams, actions) resolve in the consumer workspace.
    if (!SHARED_MODULE_PLAIN_KEYS[reference.collection]) {
      return null
    }
    // Types may name built-ins (String, Number...); other document kinds have no
    // built-ins, so a missing internal dependency fails as `module:x` instead of
    // silently binding to a consumer document with the same name.
    if (reference.collection === 'types' && !own.get('types')?.has(reference.identity)) {
      return null
    }
    return qualifiedIdentity(module, reference.identity)
  })
}
