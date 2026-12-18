import type { IDBPDatabase } from 'idb'
import type { QueryCacheOutcome, QueryCachePolicy } from '@/features/core/modules/runtime/domain/query-cache.types'

import { openDB } from 'idb'
import { pageCacheDigest, pageCacheJson } from '@/features/core/modules/runtime/services/controllers/cache/PageCacheService'

// Снимок одного HTTP GET: JSON-тело, серверный ETag и время последнего подтверждения свежести.
// Не содержит токенов, cookies и заголовков запроса; ключ — digest фактического GET.
export interface QueryResponseCacheRecord {
  version: 1
  // Digest: контекст, locale, scope авторизации, URL, параметры и влияющие заголовки.
  key: string
  // Digest рабочего контекста (workspace, фасеты, пользователь) для узкой очистки.
  scope: string
  body: unknown
  etag: string
  // Время начала запроса, ответ на который подтвердил снимок (200 или 304).
  validatedAt: number
  storedAt: number
  bytes: number
}

// Порт постоянного хранилища. По умолчанию IndexedDB; тесты и host могут передать свой.
export interface QueryResponseCacheStorage {
  get: (key: string) => Promise<QueryResponseCacheRecord | undefined>
  // Записывает снимок, если хранимый не подтверждён позже; возвращает false, если запись отклонена.
  put: (record: QueryResponseCacheRecord, limits: QueryResponseCacheLimits) => Promise<boolean>
  delete: (key: string) => Promise<void>
  deleteScope: (scope: string) => Promise<void>
  close?: () => void
}

export type QueryResponseCacheStorageFactory = () => QueryResponseCacheStorage | null

export interface QueryResponseCacheLimits {
  maxEntries: number
  maxBytes: number
  maxRecordBytes: number
  // Снимок, не подтверждённый сервером дольше этого срока, удаляется.
  maxAgeMs: number
}

// Ограничения следуют контракту кэша страниц collection-window (500 записей, 50 MiB).
export const QUERY_RESPONSE_CACHE_LIMITS: QueryResponseCacheLimits = {
  maxEntries: 500,
  maxBytes: 50 * 1024 * 1024,
  maxRecordBytes: 10 * 1024 * 1024,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
}
// Память — fallback при недоступном IndexedDB и хранилище storage: 'memory'.
const MEMORY_LIMITS: QueryResponseCacheLimits = {
  ...QUERY_RESPONSE_CACHE_LIMITS,
  maxEntries: 100,
  maxBytes: 20 * 1024 * 1024,
}

export const QUERY_RESPONSE_CACHE_DATABASE = 'endge-query-response-cache'
const ENTRIES_STORE = 'entries'
const BODIES_STORE = 'bodies'

// Фактический GET после разрешения URL, параметров и auth.
export interface QueryCacheRequest {
  url: string
  params: Record<string, unknown>
  headers: Record<string, string>
  // Имена заголовков и параметров с credentials: в ключ не попадают.
  authHeaders: readonly string[]
  authParams: readonly string[]
  // Подтверждённая identity auth: только профиль и субъект, без токенов.
  auth: { mode: string, profile: string | null, subject: string | null }
}

// Ответ транспорта: 2xx или 304. Ошибки HTTP транспорт бросает с полем status.
export interface QueryCacheTransportResponse {
  status?: number
  headers: Record<string, string>
  data: unknown
}

export interface QueryCacheExecuteInput {
  policy: QueryCachePolicy
  request: QueryCacheRequest
  signal?: AbortSignal
  // Отправляет GET с дополнительными условными заголовками; наблюдатель видит фактический запрос.
  send: (conditionalHeaders: Record<string, string>) => Promise<QueryCacheTransportResponse>
  onOutcome?: (outcome: QueryCacheOutcome) => void
}

// Рабочий контекст, к которому привязаны снимки.
export interface QueryCacheContextScope {
  workspace: unknown
  facets: unknown
  user: unknown
  locale: unknown
}

export interface QueryResponseCacheDependencies {
  readContext: () => QueryCacheContextScope | null
  storage?: QueryResponseCacheStorageFactory
  now?: () => number
}

/**
 * IndexedDB: метаданные записей отдельно от тел, чтобы LRU-вытеснение не читало JSON.
 * Запись, проверка свежести и вытеснение выполняются в одной транзакции.
 */
export class IndexedDbQueryResponseCacheStorage implements QueryResponseCacheStorage {
  private _database: Promise<IDBPDatabase> | null = null

  public async get(key: string): Promise<QueryResponseCacheRecord | undefined> {
    const db = await this._open()
    const transaction = db.transaction([ENTRIES_STORE, BODIES_STORE], 'readonly')
    const [entry, body] = await Promise.all([
      transaction.objectStore(ENTRIES_STORE).get(key),
      transaction.objectStore(BODIES_STORE).get(key),
      transaction.done,
    ])
    if (!entry || !body) {
      return undefined
    }
    const record = { ...entry, body: body.body }
    return isCacheRecord(record) ? record : undefined
  }

  public async put(record: QueryResponseCacheRecord, limits: QueryResponseCacheLimits): Promise<boolean> {
    const db = await this._open()
    const transaction = db.transaction([ENTRIES_STORE, BODIES_STORE], 'readwrite')
    const entries = transaction.objectStore(ENTRIES_STORE)
    const bodies = transaction.objectStore(BODIES_STORE)
    const current = await entries.get(record.key) as Omit<QueryResponseCacheRecord, 'body'> | undefined
    // Более поздний запрос (в том числе из другой вкладки) уже подтвердил снимок.
    if (current && current.validatedAt > record.validatedAt) {
      await transaction.done
      return false
    }
    const { body, ...entry } = record
    await entries.put(entry)
    await bodies.put({ key: record.key, body })
    const all = await entries.getAll() as Array<Omit<QueryResponseCacheRecord, 'body'>>
    for (const key of selectEvictions(all, record.key, record.validatedAt, limits)) {
      await entries.delete(key)
      await bodies.delete(key)
    }
    await transaction.done
    return true
  }

  public async delete(key: string): Promise<void> {
    const db = await this._open()
    const transaction = db.transaction([ENTRIES_STORE, BODIES_STORE], 'readwrite')
    await Promise.all([
      transaction.objectStore(ENTRIES_STORE).delete(key),
      transaction.objectStore(BODIES_STORE).delete(key),
      transaction.done,
    ])
  }

  public async deleteScope(scope: string): Promise<void> {
    const db = await this._open()
    const transaction = db.transaction([ENTRIES_STORE, BODIES_STORE], 'readwrite')
    const keys = await transaction.objectStore(ENTRIES_STORE).index('scope').getAllKeys(scope)
    await Promise.all([
      ...keys.flatMap(key => [
        transaction.objectStore(ENTRIES_STORE).delete(key),
        transaction.objectStore(BODIES_STORE).delete(key),
      ]),
      transaction.done,
    ])
  }

  public close(): void {
    void this._database?.then(db => db.close()).catch(() => {})
    this._database = null
  }

  private _open(): Promise<IDBPDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('indexeddb-unavailable'))
    }
    this._database ??= openDB(QUERY_RESPONSE_CACHE_DATABASE, 1, {
      upgrade(db) {
        const entries = db.createObjectStore(ENTRIES_STORE, { keyPath: 'key' })
        entries.createIndex('scope', 'scope')
        db.createObjectStore(BODIES_STORE, { keyPath: 'key' })
      },
      blocking: () => this.close(),
      terminated: () => { this._database = null },
    })
    this._database.catch(() => {
      this._database = null
    })
    return this._database
  }
}

/**
 * Runtime-owned кэш HTTP-ответов REST GET для Query.
 * Владеет поиском снимка, If-None-Match, разбором 200/304, ключами и хранилищем.
 * Не знает outputs, Store и Composition: возвращает тело ответа исполнителю Query.
 */
export class QueryResponseCacheService {
  private readonly _memory = new Map<string, QueryResponseCacheRecord>()
  // key -> время инвалидации (401/403): ответы запросов, начатых раньше, не записываются.
  private readonly _invalidatedAt = new Map<string, number>()
  private _factory: QueryResponseCacheStorageFactory
  private _storage: QueryResponseCacheStorage | null | undefined
  private _queue: Promise<unknown> = Promise.resolve()
  // Увеличивается при reset/clear: поздние записи старых операций отклоняются.
  private _epoch = 0
  private _clock = 0
  private _warned = false
  public lastError: string | null = null

  public constructor(private readonly _dependencies: QueryResponseCacheDependencies) {
    this._factory = _dependencies.storage ?? createDefaultStorage
  }

  /**
   * Выполняет GET по политике network-first: каждый запуск обращается к серверу,
   * с подходящим снимком — условно. 304 возвращает сохранённое тело, 200 обновляет снимок.
   */
  public async execute(input: QueryCacheExecuteInput): Promise<unknown> {
    const { policy, request, signal } = input
    const context = this._dependencies.readContext()
    const contextKey = pageCacheJson(context)
    const authApplied = request.authHeaders.length > 0 || request.authParams.length > 0
    // Credentials без подтверждённой identity не дают изолировать снимок по пользователю.
    if (authApplied && !request.auth.subject && !context?.user) {
      input.onOutcome?.('bypass')
      return (await input.send({})).data
    }

    const epoch = this._epoch
    const startedAt = this._tick()
    const persistent = policy.storage === 'indexeddb'
    const { key, scope } = await this._keys(context, request)
    const assertCurrent = (): void => {
      if (signal?.aborted) {
        throw new DOMException('Query cancelled.', 'AbortError')
      }
      if (epoch !== this._epoch || pageCacheJson(this._dependencies.readContext()) !== contextKey) {
        throw new DOMException('Query cache context changed during request.', 'AbortError')
      }
    }
    assertCurrent()
    const stored = await this.read(key, persistent)
    assertCurrent()

    let response: QueryCacheTransportResponse
    try {
      response = await input.send(stored ? { 'If-None-Match': stored.etag } : {})
      assertCurrent()
      if (response.status === 304) {
        const current = stored && await this.read(key, persistent)
        assertCurrent()
        if (current) {
          // Тело 304 пустое: outputs получают сохранённый JSON, подтверждённый сервером.
          await this._write({ ...current, validatedAt: startedAt }, persistent, epoch)
          input.onOutcome?.('not-modified')
          return current.body
        }
        // 304 без подходящего снимка: один обычный GET.
        response = await input.send({})
        assertCurrent()
        if (response.status === 304) {
          throw new Error(`HTTP 304 without a cached response at ${request.url}`)
        }
      }
    }
    catch (error: any) {
      if (error?.name !== 'AbortError' && error?.name !== 'CanceledError' && !signal?.aborted && (error?.status === 401 || error?.status === 403)) {
        // Отказ доступа: снимок этого scope больше не восстанавливается.
        this._invalidatedAt.set(key, startedAt)
        if (this._invalidatedAt.size > MEMORY_LIMITS.maxEntries) {
          this._invalidatedAt.delete(this._invalidatedAt.keys().next().value!)
        }
        await this.delete(key)
        input.onOutcome?.('invalidated')
      }
      throw error
    }

    const etag = readHeader(response.headers, 'etag')
    const noStore = /(?:^|,)\s*no-store\s*(?:,|$)/i.test(readHeader(response.headers, 'cache-control') ?? '')
    const bytes = measureJson(response.data)
    const limits = persistent ? QUERY_RESPONSE_CACHE_LIMITS : MEMORY_LIMITS
    if (!etag || noStore || bytes === null || bytes > limits.maxRecordBytes) {
      // Без ETag дальнейшая проверка идёт обычным GET; no-store — запрет сервера хранить ответ.
      if (!etag || noStore) {
        await this.delete(key)
      }
      input.onOutcome?.('not-stored')
      return response.data
    }
    const now = this._now()
    await this._write({
      version: 1,
      key,
      scope,
      body: response.data,
      etag,
      validatedAt: startedAt,
      storedAt: now,
      bytes,
    }, persistent, epoch)
    assertCurrent()
    input.onOutcome?.('stored')
    return response.data
  }

  /**
   * Удаляет снимки текущего рабочего контекста (workspace, фасеты, пользователь).
   * IndexedDB целиком и снимки других контекстов не затрагиваются.
   */
  public async clearScope(): Promise<void> {
    this._epoch += 1
    const scope = await digest(['endge-query-response-scope', 1, scopeOf(this._dependencies.readContext())])
    for (const [key, record] of this._memory) {
      if (record.scope === scope) {
        this._memory.delete(key)
      }
    }
    await this._enqueue(storage => storage.deleteScope(scope), false)
  }

  // Reset Runtime освобождает память; пригодные снимки IndexedDB переживают перезагрузку.
  public resetMemory(): void {
    this._epoch += 1
    this._memory.clear()
    this._invalidatedAt.clear()
  }

  // Заменяет постоянное хранилище (host/test port).
  public useStorage(factory: QueryResponseCacheStorageFactory): void {
    this._storage?.close?.()
    this._storage = undefined
    this._factory = factory
    this.resetMemory()
    this._queue = Promise.resolve()
    this.lastError = null
    this._warned = false
  }

  public flush(): Promise<void> {
    return this._queue.then(() => undefined, () => undefined)
  }

  public async read(key: string, persistent: boolean): Promise<QueryResponseCacheRecord | undefined> {
    const cached = this._fresh(this._memory.get(key))
    if (cached || !persistent) {
      return cached
    }
    const record = this._fresh(await this._enqueue(storage => storage.get(key), true))
    const current = this._fresh(this._memory.get(key))
    if (current) {
      return current
    }
    if (record) {
      this._remember(record)
    }
    return record
  }

  public async delete(key: string): Promise<void> {
    this._memory.delete(key)
    await this._enqueue(storage => storage.delete(key), false)
  }

  private async _write(record: QueryResponseCacheRecord, persistent: boolean, epoch: number): Promise<void> {
    if (epoch !== this._epoch || (this._invalidatedAt.get(record.key) ?? 0) > record.validatedAt) {
      return
    }
    const current = this._memory.get(record.key)
    // Параллельный более поздний запрос уже подтвердил снимок: старый результат его не заменяет.
    if (current && current.validatedAt > record.validatedAt) {
      return
    }
    this._remember(record)
    if (persistent) {
      await this._enqueue(storage => epoch === this._epoch ? storage.put(record, QUERY_RESPONSE_CACHE_LIMITS) : Promise.resolve(false), true)
    }
  }

  private _remember(record: QueryResponseCacheRecord): void {
    this._memory.delete(record.key)
    this._memory.set(record.key, record)
    let bytes = 0
    for (const item of this._memory.values()) {
      bytes += item.bytes
    }
    for (const [key, item] of this._memory) {
      if (this._memory.size <= MEMORY_LIMITS.maxEntries && bytes <= MEMORY_LIMITS.maxBytes) {
        break
      }
      if (key === record.key) {
        continue
      }
      this._memory.delete(key)
      bytes -= item.bytes
    }
  }

  private _fresh(record: QueryResponseCacheRecord | undefined): QueryResponseCacheRecord | undefined {
    if (!record || this._now() - record.validatedAt > QUERY_RESPONSE_CACHE_LIMITS.maxAgeMs) {
      return undefined
    }
    return record
  }

  private async _keys(context: QueryCacheContextScope | null, request: QueryCacheRequest): Promise<{ key: string, scope: string }> {
    const scope = await digest(['endge-query-response-scope', 1, scopeOf(context)])
    const authHeaders = new Set(request.authHeaders.map(name => name.toLowerCase()))
    const authParams = new Set(request.authParams)
    const headers = Object.fromEntries(Object.entries(request.headers)
      .filter(([name]) => !authHeaders.has(name.toLowerCase()) && name.toLowerCase() !== 'if-none-match')
      .map(([name, value]) => [name.toLowerCase(), value]))
    const params = Object.fromEntries(Object.entries(request.params).filter(([name]) => !authParams.has(name)))
    const key = await digest([
      'endge-query-response',
      1,
      scope,
      { locale: context?.locale ?? null },
      // Только профиль и субъект: credentials в ключ и запись не попадают.
      request.auth,
      { method: 'GET', url: request.url, params, headers },
    ])
    return { key, scope }
  }

  // Монотонное время: одинаковые показания часов не меняют порядок параллельных запросов.
  private _tick(): number {
    this._clock = Math.max(this._now(), this._clock + 1)
    return this._clock
  }

  private _now(): number {
    return this._dependencies.now?.() ?? Date.now()
  }

  private _enqueue<T>(operation: (storage: QueryResponseCacheStorage) => Promise<T>, required: boolean): Promise<T | undefined> {
    const run = this._queue.then(async () => {
      const storage = this._resolveStorage(required)
      if (!storage) {
        return undefined
      }
      try {
        return await operation(storage)
      }
      catch (error) {
        this._reportFailure(error)
        return undefined
      }
    })
    this._queue = run.catch(() => undefined)
    return run
  }

  private _resolveStorage(required: boolean): QueryResponseCacheStorage | null {
    if (this._storage === undefined) {
      try {
        this._storage = this._factory()
      }
      catch (error) {
        this._storage = null
        this._reportFailure(error)
      }
    }
    if (this._storage === null && required && !this.lastError) {
      this._reportFailure(new Error('indexeddb-unavailable'))
    }
    return this._storage
  }

  private _reportFailure(error: unknown): void {
    this.lastError = error instanceof Error ? error.message : String(error)
    if (!this._warned) {
      this._warned = true
      console.warn(`[EndgeQueryCache] Постоянный кэш ответов недоступен, используется память: ${this.lastError}`)
    }
  }
}

function createDefaultStorage(): QueryResponseCacheStorage | null {
  return typeof indexedDB === 'undefined' ? null : new IndexedDbQueryResponseCacheStorage()
}

function scopeOf(context: QueryCacheContextScope | null): unknown {
  return {
    workspace: context?.workspace ?? null,
    facets: context?.facets ?? {},
    user: context?.user ?? null,
  }
}

async function digest(value: unknown): Promise<string> {
  return globalThis.crypto?.subtle ? await pageCacheDigest(value) : pageCacheJson(value)
}

function readHeader(headers: Record<string, string>, name: string): string | null {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name && typeof value === 'string' && value) {
      return value
    }
  }
  return null
}

// Размер JSON-тела в байтах; null — тело непригодно для схемы хранения (не plain JSON).
export function measureJson(value: unknown): number | null {
  if (value === null || value === undefined || typeof value !== 'object' || !isPlainJson(value, 0)) {
    return null
  }
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length
  }
  catch {
    return null
  }
}

function isPlainJson(value: unknown, depth: number): boolean {
  if (depth > 64) {
    return false
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (Array.isArray(value)) {
    return value.every(item => isPlainJson(item, depth + 1))
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      return false
    }
    return Object.values(value as Record<string, unknown>).every(item => isPlainJson(item, depth + 1))
  }
  return false
}

// Выбирает ключи для удаления: просроченные, затем самые давно подтверждённые сверх лимитов.
export function selectEvictions(
  entries: ReadonlyArray<Pick<QueryResponseCacheRecord, 'key' | 'validatedAt' | 'bytes'>>,
  keep: string,
  now: number,
  limits: QueryResponseCacheLimits,
): string[] {
  const evicted: string[] = []
  const alive = entries
    .filter((entry) => {
      if (entry.key !== keep && now - entry.validatedAt > limits.maxAgeMs) {
        evicted.push(entry.key)
        return false
      }
      return true
    })
    .sort((left, right) => left.validatedAt - right.validatedAt)
  let bytes = alive.reduce((total, entry) => total + entry.bytes, 0)
  let count = alive.length
  for (const entry of alive) {
    if (count <= limits.maxEntries && bytes <= limits.maxBytes) {
      break
    }
    if (entry.key === keep) {
      continue
    }
    evicted.push(entry.key)
    bytes -= entry.bytes
    count -= 1
  }
  return evicted
}

function isCacheRecord(value: unknown): value is QueryResponseCacheRecord {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as Partial<QueryResponseCacheRecord>
  return record.version === 1
    && typeof record.key === 'string'
    && typeof record.scope === 'string'
    && typeof record.etag === 'string'
    && typeof record.validatedAt === 'number'
    && typeof record.bytes === 'number'
}
