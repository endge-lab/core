import type { AuthResolvedSession } from '@/features/core/modules/auth/domain/types/auth-profile.types'

import type { ProgramArtifact, QueryProgramOutput } from '@/features/core/modules/program/domain/types/program.types'
import type {
  VocabCacheOperationResult,
  VocabLoadPolicy,
  VocabLoadStrategy,
  VocabNetworkMode,
  VocabReference,
} from '@/features/core/modules/runtime/domain/vocab-cache.types'
import type { VocabSnapshotRecord, VocabSnapshotStorageFactory } from '@/features/core/modules/runtime/services/vocab/VocabSnapshotStore'
import type { VocabCacheConfig, VocabMockReference, VocabProgramPayload, VocabProvider } from '@/features/core/modules/source/domain/types/vocab-source.types'
import { Raph } from '@raphy-js/raph'
import { Endge } from '@/features/core/kernel/endge'
import { DEFAULT_VOCAB_LOAD_POLICY, VocabHttpError } from '@/features/core/modules/runtime/domain/vocab-cache.types'
import { runResponseOutputTransforms } from '@/features/core/modules/runtime/execution/endge-response-output'
import { pageCacheDigest, pageCacheJson } from '@/features/core/modules/runtime/services/controllers/cache/PageCacheService'
import { VocabSnapshotStore } from '@/features/core/modules/runtime/services/vocab/VocabSnapshotStore'
import { readValuePath } from '@/features/core/modules/source/services/value-path'
import { EndgeModule } from '@/features/federation/EndgeModule'

interface VocabRuntimeConfig {
  idKey: string
  identity: string
  baseApiUrl: string
  slug: string
  authMode: 'inherit' | 'profile' | 'none'
  authProfileIdentity?: string | null
  provider: VocabProvider | null
  cache: VocabCacheConfig | null
  mock: VocabMockReference | null
  outputs: QueryProgramOutput[]
  artifact: ProgramArtifact<VocabProgramPayload> | null
}

const MISSING_PATH = Symbol('missing-vocab-mock-path')

function selectDotPath(source: unknown, path: string): unknown | typeof MISSING_PATH {
  let current: unknown = source
  for (const segment of path.split('.')) {
    if (current == null || (typeof current !== 'object' && !Array.isArray(current))) {
      return MISSING_PATH
    }
    if (!Object.hasOwn(current, segment)) {
      return MISSING_PATH
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

// response(path?) использует тот же reader путей, что REST Query.
function selectPath(source: unknown, path: string | null): unknown {
  return path ? readValuePath(source, path) : source
}

export interface VocabAcquireOptions {
  dataMode?: 'live' | 'mock'
  signal?: AbortSignal
}

export interface VocabLoadOptions {
  throwOnError?: boolean
  dataMode?: 'live' | 'mock'
  // Режим сетевого обращения REST provider; Payload и Mock его не используют.
  network?: VocabNetworkMode
}

// Параметры политики, которые REST-загрузчик получает от acquire.
interface VocabRestPolicy {
  network: VocabNetworkMode
  strategy: VocabLoadStrategy
  maxAgeMs: number | null
  onError: VocabLoadPolicy['onError']
}
/**
 * Модуль загрузки и чтения external vocabs в Raph cache.
 */
export class EndgeVocabs_Module extends EndgeModule {
  // slug -> namespace
  // Можно оставить для getNamespaceValues (чтобы понимать какие slugs в пространстве)
  private _index: Record<string, string> = {}
  private _byIdCache: Record<string, any[]> = {}
  private readonly _loadedIdentities = new Set<string>()
  private readonly _loadedAtByIdentity = new Map<string, number>()
  private readonly _inFlight = new Map<string, Promise<any[]>>()
  private readonly _cacheVersions = new Map<string, number>()
  private readonly _loadVersions = new Map<string, symbol>()
  private readonly _ownedCachePaths = new Set<string>()
  // Снимки REST: память runtime и необязательный IndexedDB.
  private readonly _snapshots = new VocabSnapshotStore()
  // identity -> `scopeKey|etag` значения, уже опубликованного в Raph.
  private readonly _publishedSnapshots = new Map<string, string>()
  private _abortController = new AbortController()
  private _loadingRequests: number = 0
  public loading: boolean = false

  /**
   * Освобождает кэш и запрещает ответы предыдущего lifecycle поколения.
   */
  public override reset(): void {
    this._abortController.abort()
    this._abortController = new AbortController()
    this._inFlight.clear()
    this._cacheVersions.clear()
    this._loadVersions.clear()
    this._loadedAtByIdentity.clear()
    this._loadedIdentities.clear()
    this._byIdCache = {}
    this._index = {}
    this._publishedSnapshots.clear()
    this._snapshots.resetMemory()
    for (const path of this._ownedCachePaths) {
      Raph.delete(path)
    }
    this._ownedCachePaths.clear()
    this._loadingRequests = 0
    this.loading = false
    this.notify()
  }

  /**
   * Заменяет постоянное хранилище REST-снимков (host/test port); null оставляет только память.
   */
  public useSnapshotStorage(factory: VocabSnapshotStorageFactory): void {
    this._snapshots.useStorage(factory)
    this._publishedSnapshots.clear()
  }

  /**
   * Дожидается завершения поставленных в очередь операций постоянного кэша снимков.
   */
  public flushSnapshots(): Promise<void> {
    return this._snapshots.flush()
  }

  /**
   * Возвращает отдельный реактивный путь для выбранного режима данных.
   */
  public getPath(identity: string, options: Pick<VocabAcquireOptions, 'dataMode'> = {}): string {
    return `${options.dataMode === 'mock' ? 'vocabsMock' : 'vocabs'}.${identity}`
  }

  /**
   * Строит индекс collectionSlug -> vocab identity из доменных документов vocabs.
   */
  public init(): void {
    const nextIndex: Record<string, string> = {}

    for (const artifact of Endge.program.getArtifacts().filter(item => item.ref.entityType === 'vocab')) {
      const identity = String(artifact.ref.identity ?? '').trim()
      const provider = (artifact as ProgramArtifact<VocabProgramPayload>).payload.provider
      const slug = provider?.kind === 'payload' ? String(provider.collection ?? '').trim() : ''
      if (!identity || !slug) {
        continue
      }

      if (typeof nextIndex[slug] === 'undefined') {
        nextIndex[slug] = identity
      }
    }

    this._index = nextIndex
  }

  /**
   * Загружает словарь по identity или collectionSlug.
   * Namespace резолвится через доменный документ справочника.
   */
  public async loadNamespace(namespace: string): Promise<void> {
    const ns: string = String(namespace ?? '').trim()
    if (!ns) {
      return
    }

    const cfg = this._resolveVocabConfigByIdentityOrSlug(ns, ns)
    if (!cfg) {
      console.warn(`Vocab с identity или collectionSlug="${ns}" не найден`)
      return
    }
    if (cfg.provider?.kind === 'rest') {
      await this.loadVocab(cfg.identity)
      return
    }

    const base = this._resolveBaseUrl(cfg.baseApiUrl)
    if (!base) {
      return
    }

    const signal = this._abortController.signal
    const assertCurrent = this._beginCacheWrite(cfg)
    const headers = await this._resolveAuthHeaders(cfg)
    signal.throwIfAborted()

    try {
      const res = await fetch(`${base}/${cfg.slug}?limit=10000`, { headers, signal })
      const json = await res.json()
      assertCurrent()
      const docs = this._extractDocs(json)

      this._setCache(cfg, docs)
      this._markLoaded(cfg.identity)
    }
    catch (e: any) {
      if (signal.aborted || e?.name === 'AbortError') {
        throw e
      }
      const msg = e?.message ?? String(e)
      console.warn(`Ошибка при загрузке "${cfg.identity}/${cfg.slug}": ${msg}`)
    }
  }

  /**
   * Возвращает значения всех collections namespace или конкретного collection slug.
   */
  public getNamespaceValues(namespace: string, vocabs: string | null = null): Array<any> {
    const ns: string = String(namespace ?? '').trim()
    if (!ns) {
      return []
    }

    if (vocabs != null) {
      return this.getVocabsValues(ns, vocabs)
    }

    const cfg = this._resolveVocabConfigByIdentityOrSlug(ns, ns)
    if (!cfg) {
      return []
    }

    return this.getVocabsValues(ns, cfg.slug)
  }

  /**
   * По сигнатуре namespace остаётся, но фактически не используется для чтения,
   * потому что в Raph ключ теперь без namespace.
   */
  public getVocabsValues(namespace: string, vocabs: string): Array<any> {
    void namespace
    const vb: string = String(vocabs ?? '').trim()
    if (!vb) {
      return []
    }

    const cfg = this._resolveVocabConfigByIdentityOrSlug(vb, vb)
    const data = cfg ? this._getCache(cfg) : Raph.get(`vocabs.${vb}`)
    return Array.isArray(data) ? data : []
  }

  /**
   * Получение значений словаря без namespace:
   * просто `vocabs.<slug>`
   *
   * Индекс больше не обязателен для чтения - оставлен только для других сценариев.
   */
  public getValues(vocabs: string, options: Pick<VocabAcquireOptions, 'dataMode'> = {}): Array<any> {
    const vb: string = String(vocabs ?? '').trim()
    if (!vb) {
      return []
    }

    const cfg = this._resolveVocabConfigByIdentityOrSlug(vb, vb)
    const data = cfg ? this._getCache(cfg, options.dataMode) : Raph.get(this.getPath(vb, options))
    return Array.isArray(data) ? data : []
  }

  /**
   * Загружает до limit сущностей словаря по API (для инспектора и превью).
   * Если данные уже в Raph - не дергает сеть.
   * @param vocabIdentity identity документа vocabs. Для legacy вызовов допускается старый namespace,
   * тогда словарь ищется по collectionSlug.
   * @param collectionSlug имя коллекции (name)
   * @param limit максимум документов (по умолчанию 1)
   */
  public async getSample(vocabIdentity: string, collectionSlug: string, limit: number = 1): Promise<any[]> {
    const ns = String(vocabIdentity ?? '').trim()
    const slug = String(collectionSlug ?? '').trim()
    if (!ns || !slug) {
      return []
    }

    const cachedCfg = this._resolveVocabConfigByIdentityOrSlug(ns, slug)
    const cached = cachedCfg ? this._getCache(cachedCfg) : Raph.get(`vocabs.${slug}`)
    if (Array.isArray(cached) && cached.length > 0) {
      return cached.slice(0, limit)
    }

    const cfg = this._resolveVocabConfigByIdentityOrSlug(ns, slug)
    if (!cfg) {
      return []
    }
    if (cfg.provider?.kind === 'rest') {
      return (await this.loadVocab(cfg.identity)).slice(0, limit)
    }

    const base = this._resolveBaseUrl(cfg.baseApiUrl)
    if (!base) {
      return []
    }

    const signal = this._abortController.signal
    const version = this._cacheVersions.get(cfg.identity) ?? 0
    const headers = await this._resolveAuthHeaders(cfg)
    signal.throwIfAborted()

    try {
      const url = `${base}/${cfg.slug}?limit=${Math.max(1, limit)}`
      const res = await fetch(url, { headers, signal })
      const json = await res.json()
      this._assertCacheRequest(cfg, signal, version)
      const docs = this._extractDocs(json)
      return docs.slice(0, limit)
    }
    catch (e: any) {
      if (signal.aborted || e?.name === 'AbortError') {
        throw e
      }
      console.warn(`[EndgeVocabs.getSample] ${cfg.identity}/${cfg.slug}: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }

  /**
   * Возвращает значения словаря по id, используя Raph cache и локальный fallback cache.
   */
  public getValuesById(vocabId: string | number): Array<any> {
    const cfg = this._resolveVocabConfigById(vocabId)
    if (!cfg) {
      return []
    }

    const byIdData = Raph.get(`vocabsByIdentity.${cfg.identity}`)
    if (Array.isArray(byIdData)) {
      return byIdData
    }

    const fallback = this._byIdCache[cfg.identity]
    if (Array.isArray(fallback)) {
      return fallback
    }

    const bySlug = this._getCache(cfg)
    if (!Array.isArray(bySlug)) {
      return []
    }

    this._setByIdentityCache(cfg.identity, bySlug)
    return bySlug
  }

  /**
   * Проверяет, есть ли загруженные значения словаря по id.
   */
  public hasCacheById(vocabId: string | number): boolean {
    return this.getValuesById(vocabId).length > 0
  }

  /**
   * Очищает cache словаря по id.
   */
  public clearCacheById(vocabId: string | number): void {
    const cfg = this._resolveVocabConfigByIdOrIdentity(vocabId)
    if (!cfg) {
      return
    }

    this._bumpCacheVersion(cfg.identity)
    this._publishedSnapshots.delete(cfg.identity)
    // Явный invalidate делает сохранённые REST-снимки непригодными для повторной загрузки.
    void this._snapshots.deleteVocab(cfg.identity)
    this._loadedIdentities.delete(cfg.identity)
    for (const mode of ['live', 'mock'] as const) {
      this._loadedAtByIdentity.delete(`${mode}:${cfg.identity}`)
      this._inFlight.delete(`${mode}:${cfg.identity}`)
      this._loadVersions.delete(`${mode}:${cfg.identity}`)
      Raph.delete(this.getPath(cfg.identity, { dataMode: mode }))
    }
    delete this._byIdCache[cfg.identity]
    Raph.delete(`vocabsByIdentity.${cfg.identity}`)
    Raph.delete(`vocabs.${cfg.identity}`)
  }

  /**
   * Загружает отсутствующие справочники параллельно и переиспользует cache.
   */
  public async acquire(
    vocabs: readonly VocabReference[],
    policy: Partial<VocabLoadPolicy> = {},
    options: VocabAcquireOptions = {},
  ): Promise<VocabCacheOperationResult[]> {
    const effectivePolicy = this._normalizePolicy(policy)
    const dataMode = options.dataMode ?? 'live'
    options.signal?.throwIfAborted()
    return await Promise.all(this._normalizeReferences(vocabs).map(async (reference) => {
      const cfg = this._requireVocabConfig(reference)
      const cached = this._getCache(cfg, dataMode)
      const hasCache = Array.isArray(cached)
      const isFresh = hasCache && this._isFresh(`${dataMode}:${cfg.identity}`, effectivePolicy.maxAgeMs)

      if (effectivePolicy.strategy === 'cache-first' && isFresh) {
        return {
          identity: cfg.identity,
          status: 'cache-hit',
          count: cached.length,
        }
      }

      if (effectivePolicy.strategy === 'stale-while-revalidate' && hasCache) {
        if (isFresh) {
          return {
            identity: cfg.identity,
            status: 'cache-hit',
            count: cached.length,
          }
        }
        void this._loadShared(cfg, true, dataMode).catch((error: any) => {
          console.warn(`[EndgeVocabs.acquire] background refresh ${cfg.identity}: ${error instanceof Error ? error.message : String(error)}`)
        })
        return {
          identity: cfg.identity,
          status: 'refreshing',
          count: cached.length,
        }
      }

      try {
        const force = hasCache || effectivePolicy.strategy === 'network-first'
        const docs = await waitForVocab(
          this._loadShared(cfg, force, dataMode, {
            network: force ? 'revalidate' : 'snapshot',
            strategy: effectivePolicy.strategy,
            maxAgeMs: effectivePolicy.maxAgeMs,
            onError: effectivePolicy.onError,
          }),
          options.signal,
        )
        return {
          identity: cfg.identity,
          status: hasCache ? 'refreshed' : 'loaded',
          count: docs.length,
        }
      }
      catch (error) {
        if (options.signal?.aborted || (error as Error)?.name === 'AbortError') {
          throw error
        }
        // Отказ доступа не переключает потребителя на прежние защищённые данные.
        if (error instanceof VocabHttpError && error.isAuthDenied) {
          throw error
        }
        const fallback = this._getCache(cfg, dataMode)
        if (effectivePolicy.onError === 'use-cache' && Array.isArray(fallback)) {
          return {
            identity: cfg.identity,
            status: 'cache-hit',
            count: fallback.length,
          }
        }
        throw error
      }
    }))
  }

  /**
   * Принудительно обновляет справочники параллельно, сохраняя дедупликацию одновременных запросов.
   */
  public async refresh(vocabs: readonly VocabReference[]): Promise<VocabCacheOperationResult[]> {
    return await Promise.all(this._normalizeReferences(vocabs).map(async (reference) => {
      const cfg = this._requireVocabConfig(reference)
      const docs = await this._loadShared(cfg, true)
      return {
        identity: cfg.identity,
        status: 'refreshed',
        count: docs.length,
      }
    }))
  }

  /**
   * Удаляет справочники только из runtime cache, не выполняя сетевых запросов.
   */
  public invalidate(vocabs: readonly VocabReference[]): VocabCacheOperationResult[] {
    return this._normalizeReferences(vocabs).map((reference) => {
      const cfg = this._requireVocabConfig(reference)
      const cached = this._getCache(cfg)
      const count = Array.isArray(cached) ? cached.length : 0
      this.clearCacheById(reference)
      return {
        identity: cfg.identity,
        status: 'invalidated',
        count,
      }
    })
  }

  /**
   * Загружает словарь по id и кладет результат в Raph cache.
   */
  public async loadById(vocabId: string | number, limit: number = 10000): Promise<void> {
    const cfg = this._resolveVocabConfigById(vocabId)
    if (!cfg) {
      return
    }
    if (cfg.provider?.kind === 'rest') {
      await this.loadVocab(cfg.identity)
      return
    }
    const signal = this._abortController.signal
    const assertCurrent = this._beginCacheWrite(cfg)
    const headers = await this._resolveAuthHeaders(cfg)
    signal.throwIfAborted()

    const maxLimit = Math.max(1, Number(limit) || 10000)
    const baseUrl = this._resolveBaseUrl(cfg.baseApiUrl)
    if (!baseUrl) {
      return
    }

    const url = `${baseUrl}/${cfg.slug}?limit=${maxLimit}`
    try {
      const res = await fetch(url, { headers, signal })
      const json = await res.json()
      assertCurrent()
      const docs = this._extractDocs(json)
      this._setCache(cfg, docs)
      this._markLoaded(cfg.identity)
    }
    catch (e: any) {
      if (signal.aborted || e?.name === 'AbortError') {
        throw e
      }
      console.warn(`[EndgeVocabs.loadById] ${cfg.idKey}/${cfg.slug}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /**
   * Возвращает sample словаря по id, используя cache или сетевую загрузку.
   */
  public async getSampleById(vocabId: string | number, limit: number = 1): Promise<any[]> {
    const maxLimit = Math.max(1, Number(limit) || 1)
    const cfg = this._resolveVocabConfigById(vocabId)
    if (!cfg) {
      return []
    }

    const byIdCached = this.getValuesById(vocabId)
    if (byIdCached.length > 0) {
      return byIdCached.slice(0, maxLimit)
    }

    const bySlugCached = this._getCache(cfg)
    if (Array.isArray(bySlugCached) && bySlugCached.length > 0) {
      this._setByIdentityCache(cfg.identity, bySlugCached)
      return bySlugCached.slice(0, maxLimit)
    }
    if (cfg.provider?.kind === 'rest') {
      return (await this.loadVocab(cfg.identity)).slice(0, maxLimit)
    }

    const signal = this._abortController.signal
    const assertCurrent = this._beginCacheWrite(cfg)
    const headers = await this._resolveAuthHeaders(cfg)
    signal.throwIfAborted()

    const baseUrl = this._resolveBaseUrl(cfg.baseApiUrl)
    if (!baseUrl) {
      return []
    }

    try {
      const url = `${baseUrl}/${cfg.slug}?limit=${maxLimit}`
      const res = await fetch(url, { headers, signal })
      const json = await res.json()
      assertCurrent()
      const docs = this._extractDocs(json)
      this._setCache(cfg, docs)
      return docs.slice(0, maxLimit)
    }
    catch (e: any) {
      if (signal.aborted || e?.name === 'AbortError') {
        throw e
      }
      console.warn(`[EndgeVocabs.getSampleById] ${cfg.idKey}/${cfg.slug}: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }

  /**
   * Полностью загружает словарь по id или identity с постраничным обходом.
   */
  public async loadVocab(
    idOrIdentity: string | number,
    options: VocabLoadOptions = {},
  ): Promise<any[]> {
    return await this._loadVocab(idOrIdentity, options, null)
  }

  private async _loadVocab(
    idOrIdentity: string | number,
    options: VocabLoadOptions,
    restPolicy: VocabRestPolicy | null,
  ): Promise<any[]> {
    const cfg = this._resolveVocabConfigByIdOrIdentity(idOrIdentity)
    if (!cfg) {
      if (options.throwOnError) {
        throw new Error(`Vocab "${String(idOrIdentity)}" не найден.`)
      }
      return []
    }
    const signal = this._abortController.signal
    const assertCurrent = this._beginCacheWrite(cfg, options.dataMode)
    this._setLoadingState(true)
    try {
      if (options.dataMode !== 'mock' && cfg.provider?.kind === 'rest') {
        return await this._loadRest(cfg, assertCurrent, restPolicy ?? {
          network: options.network ?? 'revalidate',
          strategy: 'network-first',
          maxAgeMs: null,
          onError: 'fail',
        })
      }
      // Без явного Mock словарь в mock-режиме штатно пуст, независимо от формы ответа provider.
      if (options.dataMode === 'mock' && !cfg.mock) {
        this._setCache(cfg, [], 'mock')
        this._markLoaded(cfg.identity, 'mock')
        return []
      }
      if (options.dataMode === 'mock') {
        const content = Endge.mock.ensureContents([cfg.mock!.identity])
        if (content) {
          await content
          assertCurrent()
        }
      }
      const raw = options.dataMode === 'mock'
        ? this._resolveMockValue(cfg)
        : await this.loadRawVocab(cfg.identity, { throwOnError: true })
      assertCurrent()
      const items = this._applyOutputs(cfg, raw)
      assertCurrent()
      this._setCache(cfg, items, options.dataMode)
      this._markLoaded(cfg.identity, options.dataMode ?? 'live')
      return items
    }
    catch (e: any) {
      if (e?.name === 'AbortError') {
        throw e
      }
      console.warn(`[EndgeVocabs.loadVocab] ${cfg.idKey}/${cfg.slug}: ${e instanceof Error ? e.message : String(e)}`)
      if (options.throwOnError) {
        throw e
      }
      return []
    }
    finally {
      if (!signal.aborted) {
        this._setLoadingState(false)
      }
    }
  }

  /**
   * Загружает raw Payload без output pipeline; используется authoring preview и Mock generator.
   */
  public async loadRawVocab(
    idOrIdentity: string | number,
    options: { limit?: number, throwOnError?: boolean } = {},
  ): Promise<unknown> {
    const cfg = this._resolveVocabConfigByIdOrIdentity(idOrIdentity)
    if (!cfg) {
      if (options.throwOnError) {
        throw new Error(`Vocab "${String(idOrIdentity)}" не найден.`)
      }
      return []
    }
    if (!cfg.provider) {
      if (options.throwOnError) {
        throw new Error(`Vocab "${cfg.identity}" не содержит live provider.`)
      }
      return []
    }
    if (cfg.provider.kind === 'rest') {
      try {
        const { response } = await this._requestRest(cfg, null)
        if (!response.ok) {
          throw new VocabHttpError(response.status, response.statusText)
        }
        return await response.json()
      }
      catch (error) {
        if (this._abortController.signal.aborted || options.throwOnError) {
          throw error
        }
        console.warn(`[EndgeVocabs.loadRawVocab] ${cfg.identity}: ${error instanceof Error ? error.message : String(error)}`)
        return []
      }
    }
    const baseUrl = this._resolveBaseUrl(cfg.baseApiUrl)
    if (!baseUrl) {
      if (options.throwOnError) {
        throw new Error(`Vocab "${cfg.identity}" не содержит доступный provider.baseUrl.`)
      }
      return []
    }

    const signal = this._abortController.signal
    const headers = await this._resolveAuthHeaders(cfg)
    signal.throwIfAborted()
    const requestedLimit = options.limit == null ? null : Math.max(1, Math.floor(options.limit))
    const pageSize = requestedLimit == null ? 1000 : Math.min(1000, requestedLimit)
    const allDocs: unknown[] = []
    let page = 1
    try {
      while (true) {
        const url = `${baseUrl}/${cfg.slug}?limit=${pageSize}&page=${page}`
        signal.throwIfAborted()
        const response = await fetch(url, { headers, signal })
        if (!response.ok) {
          throw new VocabHttpError(response.status, response.statusText)
        }
        const json = await response.json()
        signal.throwIfAborted()
        const docs = this._extractDocs(json)
        allDocs.push(...docs)
        if (requestedLimit != null && allDocs.length >= requestedLimit) {
          return allDocs.slice(0, requestedLimit)
        }
        if (!docs.length) {
          break
        }
        const nextPage = Number((json as any)?.nextPage ?? 0)
        const totalPages = Number((json as any)?.totalPages ?? 0)
        if (Boolean((json as any)?.hasNextPage) && nextPage > page) {
          page = nextPage
          continue
        }
        if (totalPages > page) {
          page += 1
          continue
        }
        if (Array.isArray(json) || docs.length < pageSize) {
          break
        }
        page += 1
      }
      return allDocs
    }
    catch (error) {
      if (signal.aborted) {
        throw error
      }
      if (options.throwOnError) {
        throw error
      }
      console.warn(`[EndgeVocabs.loadRawVocab] ${cfg.identity}: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /**
   * Загружает REST-снимок словаря. Сохранённый ETag уходит в If-None-Match; 304 возвращает
   * сохранённый массив без повторного pipeline, 200 сначала проходит pipeline и проверку items,
   * затем заменяет снимок. Ошибка не заменяет последний валидный снимок.
   */
  private async _loadRest(cfg: VocabRuntimeConfig, assertCurrent: () => void, policy: VocabRestPolicy): Promise<any[]> {
    const signal = this._abortController.signal
    const scope = this._snapshotScope()
    // Результат запроса прежнего контекста, reset или invalidate не публикуется.
    const assertScope = (): void => {
      assertCurrent()
      if (this._snapshotScope() !== scope) {
        throw new DOMException('Vocab context changed during load.', 'AbortError')
      }
    }
    const { url, session } = await this._prepareRest(cfg)
    assertScope()
    const full = policy.network === 'full'
    const persistent = !full && cfg.cache?.storage === 'indexeddb'
    const key = await this._snapshotKey(cfg, url, session, scope)
    const stored = full ? undefined : await this._snapshots.read(key, persistent)
    assertScope()

    if (stored && policy.network === 'snapshot') {
      const fresh = policy.maxAgeMs === null || Date.now() - stored.validatedAt <= policy.maxAgeMs
      if (fresh || policy.strategy === 'stale-while-revalidate') {
        const items = this._publishSnapshot(cfg, stored, true)
        if (!fresh) {
          this._scheduleRevalidation(cfg, policy, signal)
        }
        return items
      }
    }

    try {
      let response = await this._fetchRest(url, session.headers, stored?.etag ?? null)
      assertScope()
      if (response.status === 304) {
        if (stored) {
          const record: VocabSnapshotRecord = { ...stored, validatedAt: Date.now() }
          await this._snapshots.write(record, persistent)
          assertScope()
          return this._publishSnapshot(cfg, record, true)
        }
        // 304 без подходящего снимка: повторяем обычный GET.
        response = await this._fetchRest(url, session.headers, null)
        assertScope()
      }
      if (!response.ok) {
        throw new VocabHttpError(response.status, response.statusText, url)
      }
      const json = await response.json()
      assertScope()
      const items = this._applyOutputs(cfg, json)
      assertScope()
      const now = Date.now()
      const record: VocabSnapshotRecord = {
        key,
        vocab: cfg.identity,
        items,
        etag: response.headers?.get('ETag') ?? null,
        validatedAt: now,
        storedAt: now,
        version: 1,
      }
      if (!full) {
        await this._snapshots.write(record, persistent)
        assertScope()
      }
      return this._publishSnapshot(cfg, record, false)
    }
    catch (error) {
      if (signal.aborted || (error as Error)?.name === 'AbortError') {
        throw error
      }
      assertScope()
      if (error instanceof VocabHttpError && error.isAuthDenied) {
        await this._dropProtectedSnapshot(cfg, key)
        throw error
      }
      // Fallback только по явной политике onError: 'use-cache'.
      if (!full && policy.onError === 'use-cache' && stored) {
        console.warn(`[EndgeVocabs] ${cfg.identity}: provider недоступен, используется сохранённый снимок: ${error instanceof Error ? error.message : String(error)}`)
        return this._publishSnapshot(cfg, stored, true)
      }
      throw error
    }
  }

  /**
   * Публикует снимок в Raph. Повторное подтверждение уже активного значения не переписывает cache.
   */
  private _publishSnapshot(cfg: VocabRuntimeConfig, record: VocabSnapshotRecord, reuse: boolean): any[] {
    const marker = `${record.key}|${record.etag ?? ''}`
    const current = this._getCache(cfg)
    const active = reuse && record.etag !== null && this._publishedSnapshots.get(cfg.identity) === marker && Array.isArray(current)
    if (!active) {
      this._setCache(cfg, record.items as any[])
      this._publishedSnapshots.set(cfg.identity, marker)
    }
    // Свежесть в памяти отсчитывается от подтверждения сервером, а не от гидратации.
    this._loadedAtByIdentity.set(`live:${cfg.identity}`, record.validatedAt)
    return active ? current as any[] : record.items as any[]
  }

  private _scheduleRevalidation(cfg: VocabRuntimeConfig, policy: VocabRestPolicy, signal: AbortSignal): void {
    setTimeout(() => {
      if (signal.aborted) {
        return
      }
      void this._loadShared(cfg, true, 'live', { ...policy, network: 'revalidate' }).catch((error: unknown) => {
        if ((error as Error)?.name !== 'AbortError') {
          console.warn(`[EndgeVocabs] background revalidate ${cfg.identity}: ${error instanceof Error ? error.message : String(error)}`)
        }
      })
    }, 0)
  }

  // 401/403: снимок этого scope и опубликованное значение больше не показываются.
  private async _dropProtectedSnapshot(cfg: VocabRuntimeConfig, key: string): Promise<void> {
    this._publishedSnapshots.delete(cfg.identity)
    this._loadedAtByIdentity.delete(`live:${cfg.identity}`)
    delete this._byIdCache[cfg.identity]
    Raph.delete(this.getPath(cfg.identity))
    Raph.delete(`vocabsByIdentity.${cfg.identity}`)
    await this._snapshots.deleteKey(key)
  }

  private async _requestRest(cfg: VocabRuntimeConfig, etag: string | null): Promise<{ url: string, response: Response }> {
    const { url, session } = await this._prepareRest(cfg)
    this._abortController.signal.throwIfAborted()
    return { url, response: await this._fetchRest(url, session.headers, etag) }
  }

  // Endpoint и path разрешаются как в REST Query: env('NAME') -> переменная workspace.
  private async _prepareRest(cfg: VocabRuntimeConfig): Promise<{ url: string, session: AuthResolvedSession }> {
    const provider = cfg.provider?.kind === 'rest' ? cfg.provider : null
    const base = this._resolveBaseUrl(cfg.baseApiUrl)
    if (!provider || !base) {
      throw new Error(`Vocab "${cfg.identity}": rest.endpoint не разрешён в URL.`)
    }
    const path = this._resolveBaseUrl(provider.path)
    const url = !path
      ? base
      : /^(?:https?:)?\/\//i.test(path)
        ? path
        : `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
    const mode = cfg.authMode ?? 'inherit'
    const session = await Endge.auth.requests.resolve(
      mode === 'profile'
        ? { mode: 'profile', profile: String(cfg.authProfileIdentity ?? '').trim() }
        : { mode },
    )
    return { url, session }
  }

  private async _fetchRest(url: string, authHeaders: Record<string, string>, etag: string | null): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders }
    if (etag) {
      headers['If-None-Match'] = etag
    }
    // no-store: HTTP-кэш браузера не подменяет условную проверку снимка.
    return await fetch(url, { method: 'GET', headers, signal: this._abortController.signal, cache: 'no-store' })
  }

  // Рабочий контекст, пользователь и effective locale, к которым привязан снимок.
  private _snapshotScope(): string {
    try {
      const context = Endge.context.serialize()
      return pageCacheJson({
        workspace: context.workspace ?? null,
        facets: context.facets ?? {},
        user: Endge.context.getCurrentUser() ?? null,
        locale: context.locale ?? null,
      })
    }
    catch {
      return ''
    }
  }

  private async _snapshotKey(cfg: VocabRuntimeConfig, url: string, session: AuthResolvedSession, scope: string): Promise<string> {
    const input = [
      'endge-vocab-snapshot',
      1,
      scope,
      // Только идентичность профиля и субъекта: credentials в ключ и запись не попадают.
      { auth: cfg.authMode, profile: session.profileIdentity ?? null, subject: session.subject ?? null },
      'live',
      { method: 'GET', url },
      cfg.identity,
      this._snapshotFingerprint(cfg),
    ]
    return globalThis.crypto?.subtle ? await pageCacheDigest(input) : pageCacheJson(input)
  }

  // Fingerprint Source и влияющих на результат DataView/Converter.
  private _snapshotFingerprint(cfg: VocabRuntimeConfig): string {
    const versions: Record<string, unknown> = {}
    const visit = (artifact: ProgramArtifact): void => {
      const key = `${artifact.ref.entityType}:${artifact.ref.identity || artifact.ref.id}`
      if (Object.hasOwn(versions, key)) {
        return
      }
      versions[key] = [artifact.sourceHash, artifact.compilerVersion, artifact.contextHash ?? null]
      for (const child of artifact.children ?? []) {
        visit(child)
      }
      for (const dependency of artifact.dependencies ?? []) {
        if (dependency.validationOnly || dependency.entityType !== 'data-view') {
          continue
        }
        const next = Endge.program.getArtifact('data-view', dependency.identity ?? dependency.id)
        if (next) {
          visit(next)
        }
        else { versions[`data-view:${dependency.identity ?? dependency.id}`] = null }
      }
    }
    if (cfg.artifact) {
      visit(cfg.artifact)
    }
    for (const output of cfg.outputs) {
      for (const transform of output.transforms ?? []) {
        if (transform.kind !== 'converter') {
          continue
        }
        const converter = Endge.domain.getConverterByIdentity(transform.identity)
        versions[`converter:${transform.identity}`] = converter
          ? [converter.meta ?? null, String(converter.customHandler ?? '')]
          : null
      }
    }
    return pageCacheJson(versions)
  }

  /**
   * Применяет pipeline source-outputs и проверяет обязательный массив items.
   */
  private _applyOutputs(cfg: VocabRuntimeConfig, raw: unknown): any[] {
    const values: Record<string, unknown> = {}
    for (const output of cfg.outputs) {
      const input = output.source.type === 'response'
        ? selectPath(raw, output.source.path)
        : values[output.source.key]
      values[output.key] = runResponseOutputTransforms(
        output.transforms,
        output.dataViews,
        input,
        cfg.artifact?.children ?? [],
      )
    }
    const items = values.items
    if (!Array.isArray(items)) {
      throw new TypeError(`Vocab "${cfg.identity}" output "items" должен быть массивом.`)
    }
    return items
  }

  /**
   * Читает explicit Mock JSON; отсутствие ссылки штатно означает пустой Vocab.
   */
  private _resolveMockValue(cfg: VocabRuntimeConfig): unknown {
    if (!cfg.mock) {
      return []
    }
    const document = Endge.mock.get(cfg.mock.identity)
    if (!cfg.mock.path) {
      return document
    }
    const value = selectDotPath(document, cfg.mock.path)
    if (value === MISSING_PATH) {
      throw new Error(`Vocab "${cfg.identity}": путь "${cfg.mock.path}" отсутствует в Mock "${cfg.mock.identity}".`)
    }
    return value
  }

  /**
   * Нормализует Vocab Id.
   */
  private _normalizeVocabId(vocabId: string | number): string {
    return String(vocabId ?? '').trim()
  }

  private _normalizeReferences(vocabs: readonly VocabReference[]): VocabReference[] {
    return [...new Map(vocabs
      .map(reference => [this._normalizeVocabId(reference), reference] as const)
      .filter(([key]) => Boolean(key))).values()]
  }

  private _requireVocabConfig(reference: VocabReference): VocabRuntimeConfig {
    const cfg = this._resolveVocabConfigByIdOrIdentity(reference)
    if (!cfg) {
      throw new Error(`Vocab "${String(reference)}" не найден.`)
    }
    return cfg
  }

  private async _loadShared(
    cfg: VocabRuntimeConfig,
    force: boolean,
    dataMode: 'live' | 'mock' = 'live',
    restPolicy: VocabRestPolicy | null = null,
  ): Promise<any[]> {
    const requestKey = `${dataMode}:${cfg.identity}`
    const existing = this._inFlight.get(requestKey)
    if (existing) {
      return await existing
    }

    if (!force) {
      const cached = this._getCache(cfg, dataMode)
      if (Array.isArray(cached)) {
        return cached
      }
    }

    const request = this._loadVocab(cfg.identity, { throwOnError: true, dataMode }, restPolicy)
      .finally(() => {
        if (this._inFlight.get(requestKey) === request) {
          this._inFlight.delete(requestKey)
        }
      })

    this._inFlight.set(requestKey, request)
    return await request
  }

  /**
   * Прямые загрузки одного cache key используют latest-wins; acquire разделяет один запуск.
   */
  private _beginCacheWrite(cfg: VocabRuntimeConfig, dataMode: 'live' | 'mock' = 'live'): () => void {
    const signal = this._abortController.signal
    const cacheVersion = this._cacheVersions.get(cfg.identity) ?? 0
    const key = `${dataMode}:${cfg.identity}`
    const loadVersion = Symbol(key)
    this._loadVersions.set(key, loadVersion)
    return () => {
      this._assertCacheRequest(cfg, signal, cacheVersion)
      if (this._loadVersions.get(key) !== loadVersion) {
        throw new DOMException('Vocab load was superseded.', 'AbortError')
      }
    }
  }

  /**
   * Проверяет актуальность загрузки до первой записи в observable cache.
   */
  private _assertCacheRequest(cfg: VocabRuntimeConfig, signal: AbortSignal, version: number): void {
    signal.throwIfAborted()
    if ((this._cacheVersions.get(cfg.identity) ?? 0) !== version) {
      throw new DOMException('Vocab cache was invalidated.', 'AbortError')
    }
  }

  private _bumpCacheVersion(identity: string): void {
    this._cacheVersions.set(identity, (this._cacheVersions.get(identity) ?? 0) + 1)
  }

  private _normalizePolicy(policy: Partial<VocabLoadPolicy>): VocabLoadPolicy {
    return {
      strategy: policy.strategy ?? DEFAULT_VOCAB_LOAD_POLICY.strategy,
      maxAgeMs: policy.maxAgeMs === undefined
        ? DEFAULT_VOCAB_LOAD_POLICY.maxAgeMs
        : policy.maxAgeMs,
      onError: policy.onError ?? DEFAULT_VOCAB_LOAD_POLICY.onError,
    }
  }

  private _isFresh(identity: string, maxAgeMs: number | null): boolean {
    if (maxAgeMs === null) {
      return true
    }
    const loadedAt = this._loadedAtByIdentity.get(identity)
    return typeof loadedAt === 'number' && Date.now() - loadedAt <= maxAgeMs
  }

  private _markLoaded(identity: string, dataMode: 'live' | 'mock' = 'live'): void {
    this._loadedAtByIdentity.set(`${dataMode}:${identity}`, Date.now())
  }

  /**
   * Устанавливает By Identity Cache.
   */
  private _setByIdentityCache(identity: string, docs: any[]): void {
    this._byIdCache[identity] = Array.isArray(docs) ? docs : []
    Raph.set(`vocabsByIdentity.${identity}`, this._byIdCache[identity])
    this._ownedCachePaths.add(`vocabsByIdentity.${identity}`)
    this._loadedIdentities.add(identity)
  }

  /**
   * Пишет кэш только по identity; имя коллекции разрешается отдельным индексом.
   */
  private _setCache(cfg: VocabRuntimeConfig, docs: any[], dataMode: 'live' | 'mock' = 'live'): void {
    const values = Array.isArray(docs) ? docs : []
    const path = this.getPath(cfg.identity, { dataMode })
    this._ownedCachePaths.add(path)
    Raph.set(path, values)
    if (dataMode === 'mock') {
      return
    }
    this._setByIdentityCache(cfg.identity, values)
  }

  /**
   * Читает кэш только выбранной identity и режима без данных другого справочника.
   */
  private _getCache(cfg: VocabRuntimeConfig, dataMode: 'live' | 'mock' = 'live'): unknown {
    return Raph.get(this.getPath(cfg.identity, { dataMode }))
  }

  /**
   * Разрешает Vocab Config By Id.
   */
  private _resolveVocabConfigById(vocabId: string | number): VocabRuntimeConfig | null {
    const artifact = Endge.program.getVocabArtifact(vocabId)
      ?? Endge.program.getVocabArtifact(Number(vocabId))
    return artifact ? this._createRuntimeConfig(artifact) : null
  }

  /**
   * Разрешает Vocab Config By Id Or Identity.
   */
  private _resolveVocabConfigByIdOrIdentity(idOrIdentity: string | number): VocabRuntimeConfig | null {
    const artifact = Endge.program.getVocabArtifact(idOrIdentity)
    return artifact ? this._createRuntimeConfig(artifact) : null
  }

  private _createRuntimeConfig(artifact: ProgramArtifact<VocabProgramPayload>): VocabRuntimeConfig | null {
    const idKey = this._normalizeVocabId(artifact.ref.id)
    const identity = String(artifact.ref.identity ?? '').trim()
    if (!idKey || !identity) {
      return null
    }

    if (artifact.status === 'error') {
      const message = artifact.diagnostics.find(item => item.severity === 'error')?.message ?? 'Vocab source содержит compile errors.'
      throw new Error(`Vocab "${identity}": ${message}`)
    }
    const provider = artifact.payload.provider ?? null
    const rawBaseUrl = provider?.kind === 'rest' ? provider.endpoint : provider?.baseUrl
    const baseApiUrl = typeof rawBaseUrl === 'string'
      ? rawBaseUrl
      : rawBaseUrl?.kind === 'env'
        ? `{${rawBaseUrl.name}}`
        : ''
    const slug = provider?.kind === 'payload' ? String(provider.collection ?? '').trim() : ''
    const auth = provider?.auth
    return {
      idKey,
      identity,
      baseApiUrl,
      slug,
      authMode: auth?.mode ?? 'inherit',
      authProfileIdentity: auth?.profile ?? null,
      provider,
      cache: provider?.kind === 'rest' ? artifact.payload.cache ?? null : null,
      mock: artifact.payload.mock ?? null,
      outputs: artifact.payload.outputs,
      artifact,
    }
  }

  /**
   * Находит runtime config справочника по identity или collection slug.
   */
  private _resolveVocabConfigByIdentityOrSlug(identity: string, collectionSlug: string): VocabRuntimeConfig | null {
    const normalizedIdentity = String(identity ?? '').trim()
    const normalizedSlug = String(collectionSlug ?? '').trim()

    const direct = normalizedIdentity ? Endge.program.getVocabArtifact(normalizedIdentity) : null
    const indexedIdentity = normalizedSlug ? this._index[normalizedSlug] : undefined
    const indexed = indexedIdentity ? Endge.program.getVocabArtifact(indexedIdentity) : null
    const fallback = direct ?? indexed

    if (!fallback) {
      return null
    }

    return this._createRuntimeConfig(fallback)
  }

  /**
   * Собирает auth headers для обращения к внешнему справочнику.
   */
  private async _resolveAuthHeaders(cfg: { authMode?: 'inherit' | 'profile' | 'none', authProfileIdentity?: string | null }): Promise<Record<string, string>> {
    const mode = cfg.authMode ?? 'inherit'
    const session = await Endge.auth.requests.resolve(
      mode === 'profile'
        ? { mode: 'profile', profile: String(cfg.authProfileIdentity ?? '').trim() }
        : { mode },
    )
    return session.headers
  }

  /**
   * Разрешает Base Url.
   */
  private _resolveBaseUrl(rawUrl: string): string {
    const raw = String(rawUrl ?? '').trim()
    if (!raw) {
      return ''
    }

    const directlyResolved = Endge.workspace.variables.resolve<string>(raw, {
      fallback: raw,
      onInvalid: 'as-is',
    }) ?? raw

    return String(directlyResolved)
      .replace(/\{([^{}]+)\}/g, (_match: string, token: string) => {
        const name = String(token ?? '').trim()
        if (!name) {
          return ''
        }
        const value = Endge.workspace.variables.resolve<string>(`{${name}}`, {
          fallback: '',
          onInvalid: 'as-is',
        })
        return String(value ?? '')
      })
      .trim()
      .replace(/\/+$/, '')
  }

  /**
   * Внутренний helper модуля: extract Docs.
   */
  private _extractDocs(json: any): any[] {
    if (Array.isArray(json?.docs)) {
      return json.docs
    }
    if (Array.isArray(json)) {
      return json
    }
    return []
  }

  /**
   * Устанавливает Loading State.
   */
  private _setLoadingState(next: boolean): void {
    if (next) {
      this._loadingRequests += 1
    }
    else { this._loadingRequests = Math.max(0, this._loadingRequests - 1) }

    const value = this._loadingRequests > 0
    if (this.loading === value) {
      return
    }

    this.loading = value
    this.notify()
  }
}

// Отмена одного consumer прекращает ожидание, сохраняя общую загрузку других scopes.
async function waitForVocab<T>(request: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return request
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Vocab acquisition aborted.', 'AbortError'))
    const cleanup = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    request.then((value) => {
      cleanup()
      resolve(value)
    }, (error) => {
      cleanup()
      reject(error)
    })
    if (signal.aborted) {
      cleanup()
      abort()
    }
  })
}
