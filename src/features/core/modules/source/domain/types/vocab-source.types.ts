import type { RQueryAuth } from '@/features/core/modules/domain/types/document/query.types'
import type { ProgramMetadataMap } from '@/features/core/modules/program/domain/types/program-metadata.types'
import type { ProgramDiagnostic, QueryProgramOutput } from '@/features/core/modules/program/domain/types/program.types'

// Адрес provider: литеральная строка либо ссылка env('NAME') на переменную workspace.
export type VocabProviderBaseUrl
  = | string
    | { kind: 'env', name: string }

// Auth Vocab provider ограничен режимами inherit/profile/none.
export type VocabProviderAuth
  = | { mode: 'inherit' }
    | { mode: 'none' }
    | { mode: 'profile', profile: string }

export interface VocabPayloadProvider {
  kind: 'payload'
  baseUrl: VocabProviderBaseUrl
  collection: string
  auth: RQueryAuth
}

// REST provider читает полный JSON-снимок одним GET; поля совпадают с REST Query.
export interface VocabRestProvider {
  kind: 'rest'
  endpoint: VocabProviderBaseUrl
  path: string
  method: 'GET'
  auth: RQueryAuth
}

export type VocabProvider = VocabPayloadProvider | VocabRestProvider

export type VocabProviderKind = VocabProvider['kind']

// Хранилище снимка REST-словаря между перезагрузками; отсутствие блока означает память runtime.
export interface VocabCacheConfig {
  storage: 'indexeddb'
}

export interface VocabMockReference {
  identity: string
  path: string | null
}

export interface VocabSourceDocument {
  sourceVersion: 1
  provider: VocabProvider | null
  cache?: VocabCacheConfig | null
  mock: VocabMockReference | null
  outputs: QueryProgramOutput[]
}

export interface VocabProgramPayload extends VocabSourceDocument {
  ast?: unknown
  sourceDocument?: VocabSourceDocument | null
}

export interface VocabSourceCompileResult {
  ast: unknown
  document: VocabSourceDocument | null
  artifact: VocabProgramPayload | null
  metadata: ProgramMetadataMap
  diagnostics: Array<Omit<ProgramDiagnostic, 'entityRef'>>
}

// Поле provider, которое визуальная форма меняет точечно внутри payload({...}) или rest({...}).
export type VocabProviderFieldPatch
  = | { field: 'endpoint' | 'baseUrl', value: VocabProviderBaseUrl }
    | { field: 'path' | 'collection', value: string }
    | { field: 'method', value: 'GET' }
    | { field: 'auth', value: VocabProviderAuth }

// Структурная операция над одним узлом Source. Остальной авторский текст не переписывается.
export type VocabSourcePatchOperation
  = | { type: 'set-mock', mock: VocabMockReference | null }
    | { type: 'set-provider', provider: VocabProvider | null }
    | ({ type: 'set-provider-field' } & VocabProviderFieldPatch)
    | { type: 'set-cache', cache: VocabCacheConfig | null }
    | { type: 'set-items-path', path: string | null }

// `{ mock }` сохраняет прежний контракт генератора Mock.
export type VocabSourcePatch
  = | { mock: VocabMockReference | null }
    | VocabSourcePatchOperation

// Проекция outputs.items для простого поля формы.
export type VocabItemsOutputForm
  = | { kind: 'simple', path: string | null, transforms: number }
    | { kind: 'complex' }
    | { kind: 'missing' }
