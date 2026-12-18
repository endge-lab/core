import type { QueryCacheContextScope, QueryCacheRequest, QueryCacheTransportResponse, QueryResponseCacheLimits, QueryResponseCacheRecord, QueryResponseCacheStorage } from '@/features/core/modules/runtime/services/query-cache/QueryResponseCacheService'

import { describe, expect, it, vi } from 'vitest'

import { normalizeQueryCachePolicy, QueryCachePolicyError } from '@/features/core/modules/runtime/domain/query-cache.types'
import { QueryResponseCacheService, selectEvictions } from '@/features/core/modules/runtime/services/query-cache/QueryResponseCacheService'

// Постоянное хранилище, переживающее пересоздание сервиса: моделирует IndexedDB между перезагрузками.
class MemoryPersistentStorage implements QueryResponseCacheStorage {
  public readonly records = new Map<string, QueryResponseCacheRecord>()
  public failing = false
  public puts = 0

  public async get(key: string) {
    this._check()
    const record = this.records.get(key)
    return record ? structuredClone(record) : undefined
  }

  public async put(record: QueryResponseCacheRecord, limits: QueryResponseCacheLimits) {
    this._check()
    const current = this.records.get(record.key)
    if (current && current.validatedAt > record.validatedAt) {
      return false
    }
    this.puts += 1
    this.records.set(record.key, structuredClone(record))
    for (const key of selectEvictions([...this.records.values()], record.key, record.validatedAt, limits)) {
      this.records.delete(key)
    }
    return true
  }

  public async delete(key: string) {
    this._check()
    this.records.delete(key)
  }

  public async deleteScope(scope: string) {
    this._check()
    for (const [key, record] of this.records) {
      if (record.scope === scope) {
        this.records.delete(key)
      }
    }
  }

  private _check(): void {
    if (this.failing) {
      throw new Error('QuotaExceededError')
    }
  }
}

interface FakeServerState {
  revision: number
  body: unknown
  etag: boolean
  status: number | null
  cacheControl?: string
  // Принудительный 304 независимо от тега.
  forceNotModified?: boolean
}

// Управляемый HTTP-источник: совпавший If-None-Match даёт 304 без тела.
function fakeServer(initial: Partial<FakeServerState> = {}) {
  const state: FakeServerState = { revision: 1, body: { stations: ['SVO'], jurisdictionRules: ['R1'] }, etag: true, status: null, ...initial }
  const log: Array<{ ifNoneMatch: string | null, status: number }> = []
  const tag = () => `"r${state.revision}"`
  const send = vi.fn(async (conditional: Record<string, string>): Promise<QueryCacheTransportResponse> => {
    const ifNoneMatch = conditional['If-None-Match'] ?? null
    if (state.status) {
      log.push({ ifNoneMatch, status: state.status })
      throw Object.assign(new Error(`HTTP ${state.status}`), { status: state.status })
    }
    const headers: Record<string, string> = state.etag ? { etag: tag() } : {}
    if (state.cacheControl) {
      headers['cache-control'] = state.cacheControl
    }
    if (state.forceNotModified || (state.etag && ifNoneMatch === tag())) {
      log.push({ ifNoneMatch, status: 304 })
      return { status: 304, headers, data: '' }
    }
    log.push({ ifNoneMatch, status: 200 })
    return { status: 200, headers, data: structuredClone(state.body) }
  })
  return { state, log, send }
}

const REQUEST: QueryCacheRequest = {
  url: 'https://api.test/slot/vocabs',
  params: { lang: 'ru' },
  headers: { 'Accept-Language': 'ru' },
  authHeaders: [],
  authParams: [],
  auth: { mode: 'none', profile: null, subject: null },
}
const POLICY = normalizeQueryCachePolicy({ storage: 'indexeddb', strategy: 'network-first' })

function createService(storage: MemoryPersistentStorage | null, context: { current: QueryCacheContextScope | null } = { current: { workspace: 'ws', facets: {}, user: 'alice', locale: 'ru' } }) {
  return new QueryResponseCacheService({
    readContext: () => context.current,
    storage: () => storage,
  })
}

describe('политика кэша Query', () => {
  it('нормализует политику и отклоняет неизвестные поля и значения', () => {
    expect(normalizeQueryCachePolicy({ storage: 'memory' })).toEqual({ storage: 'memory', strategy: 'network-first' })
    const code = (value: unknown) => {
      try {
        normalizeQueryCachePolicy(value)
        return null
      }
      catch (error) {
        return error instanceof QueryCachePolicyError ? error.code : 'unknown'
      }
    }
    expect(code(null)).toBe('shape')
    expect(code({ storage: 'indexeddb', ttl: 1 })).toBe('property')
    expect(code({ strategy: 'network-first' })).toBe('storage-required')
    expect(code({ storage: 'local' })).toBe('storage')
    expect(code({ storage: 'indexeddb', strategy: 'cache-first' })).toBe('strategy')
  })
})

describe('кэш HTTP-ответов REST GET (network-first)', () => {
  it('200 → 304 → 200: условный GET восстанавливает тело, новый тег заменяет снимок', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    const server = fakeServer()
    const outcomes: string[] = []
    const run = () => service.execute({ policy: POLICY, request: REQUEST, send: server.send, onOutcome: outcome => outcomes.push(outcome) })

    expect(await run()).toEqual({ stations: ['SVO'], jurisdictionRules: ['R1'] })
    await service.flush()
    expect(storage.records.size).toBe(1)

    // Перезагрузка: новый сервис, память пуста, снимок читается из постоянного хранилища.
    const reloaded = createService(storage)
    const restored = await reloaded.execute({ policy: POLICY, request: REQUEST, send: server.send, onOutcome: outcome => outcomes.push(outcome) })
    expect(restored).toEqual({ stations: ['SVO'], jurisdictionRules: ['R1'] })

    server.state.revision = 2
    server.state.body = { stations: ['SVO', 'LED'], jurisdictionRules: ['R2'] }
    expect(await reloaded.execute({ policy: POLICY, request: REQUEST, send: server.send, onOutcome: outcome => outcomes.push(outcome) })).toEqual({ stations: ['SVO', 'LED'], jurisdictionRules: ['R2'] })
    await reloaded.flush()

    expect(server.log).toEqual([
      { ifNoneMatch: null, status: 200 },
      { ifNoneMatch: '"r1"', status: 304 },
      { ifNoneMatch: '"r1"', status: 200 },
    ])
    expect(outcomes).toEqual(['stored', 'not-modified', 'stored'])
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"r2"', body: { stations: ['SVO', 'LED'], jurisdictionRules: ['R2'] } })
    expect(JSON.stringify([...storage.records.values()])).not.toContain('Authorization')
  })

  it('без ETag не хранит снимок и следующий запуск делает обычный GET', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    const server = fakeServer({ etag: false })
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    await service.flush()
    expect(server.log.map(entry => entry.ifNoneMatch)).toEqual([null, null])
    expect(storage.records.size).toBe(0)
  })

  it('заголовок Cache-Control: no-store запрещает хранение и удаляет прежний снимок', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    const server = fakeServer()
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    await service.flush()
    server.state.revision = 2
    server.state.cacheControl = 'private, no-store'
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    await service.flush()
    expect(storage.records.size).toBe(0)
  })

  it('304 без снимка повторяет обычный GET один раз', async () => {
    const service = createService(new MemoryPersistentStorage())
    const server = fakeServer({ forceNotModified: true })
    await expect(service.execute({ policy: POLICY, request: REQUEST, send: server.send })).rejects.toThrow('HTTP 304 without a cached response')
    expect(server.send).toHaveBeenCalledTimes(2)
    expect(server.send.mock.calls.map(call => call[0])).toEqual([{}, {}])
  })

  it('ошибка IndexedDB/квоты не мешает выполнению по сети и хранению в памяти', async () => {
    const storage = new MemoryPersistentStorage()
    storage.failing = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service = createService(storage)
    const server = fakeServer()
    expect(await service.execute({ policy: POLICY, request: REQUEST, send: server.send })).toEqual(server.state.body)
    expect(await service.execute({ policy: POLICY, request: REQUEST, send: server.send })).toEqual(server.state.body)
    expect(server.log.map(entry => entry.status)).toEqual([200, 304])
    expect(service.lastError).toBe('QuotaExceededError')
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('без IndexedDB хранит снимок в памяти; storage: memory не пишет в постоянное хранилище', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unavailable = createService(null)
    const server = fakeServer()
    await unavailable.execute({ policy: POLICY, request: REQUEST, send: server.send })
    await unavailable.execute({ policy: POLICY, request: REQUEST, send: server.send })
    expect(server.log.map(entry => entry.status)).toEqual([200, 304])
    warn.mockRestore()

    const storage = new MemoryPersistentStorage()
    const memory = createService(storage)
    await memory.execute({ policy: { storage: 'memory', strategy: 'network-first' }, request: REQUEST, send: fakeServer().send })
    await memory.flush()
    expect(storage.records.size).toBe(0)
  })

  it('разные параметры, пользователь, workspace и auth-субъект — независимые записи', async () => {
    const storage = new MemoryPersistentStorage()
    const context = { current: { workspace: 'ws', facets: {}, user: 'alice', locale: 'ru' } as QueryCacheContextScope | null }
    const service = createService(storage, context)
    const server = fakeServer()
    const run = (request: QueryCacheRequest = REQUEST) => service.execute({ policy: POLICY, request, send: server.send })

    await run()
    await run({ ...REQUEST, params: { lang: 'en' } })
    await run({ ...REQUEST, headers: { 'Accept-Language': 'en' } })
    context.current = { ...context.current!, user: 'bob' }
    await run()
    context.current = { ...context.current!, workspace: 'other' }
    await run()
    await run({ ...REQUEST, authHeaders: ['Authorization'], headers: { ...REQUEST.headers, Authorization: 'Bearer t1' }, auth: { mode: 'inherit', profile: 'kc', subject: 'u-1' } })
    await service.flush()

    expect(server.log.every(entry => entry.status === 200 && entry.ifNoneMatch === null)).toBe(true)
    expect(storage.records.size).toBe(6)
    expect(JSON.stringify([...storage.records.values()])).not.toContain('Bearer')
  })

  it('меняющийся токен того же субъекта не меняет ключ', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    const server = fakeServer()
    const withToken = (token: string): QueryCacheRequest => ({
      ...REQUEST,
      headers: { ...REQUEST.headers, Authorization: `Bearer ${token}` },
      authHeaders: ['Authorization'],
      auth: { mode: 'inherit', profile: 'kc', subject: 'u-1' },
    })
    await service.execute({ policy: POLICY, request: withToken('first'), send: server.send })
    await service.execute({ policy: POLICY, request: withToken('second'), send: server.send })
    expect(server.log.map(entry => entry.status)).toEqual([200, 304])
  })

  it('credentials без подтверждённой identity не используют кэш', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage, { current: { workspace: 'ws', facets: {}, user: null, locale: 'ru' } })
    const server = fakeServer()
    const outcomes: string[] = []
    const request = { ...REQUEST, authHeaders: ['Authorization'], auth: { mode: 'inherit', profile: 'kc', subject: null } }
    await service.execute({ policy: POLICY, request, send: server.send, onOutcome: outcome => outcomes.push(outcome) })
    await service.execute({ policy: POLICY, request, send: server.send, onOutcome: outcome => outcomes.push(outcome) })
    await service.flush()
    expect(outcomes).toEqual(['bypass', 'bypass'])
    expect(server.log.map(entry => entry.status)).toEqual([200, 200])
    expect(storage.records.size).toBe(0)
  })

  it.each([401, 403])('%s удаляет снимок и не восстанавливает старое содержимое', async (status) => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    const server = fakeServer()
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    server.state.status = status
    await expect(service.execute({ policy: POLICY, request: REQUEST, send: server.send })).rejects.toMatchObject({ status })
    await service.flush()
    expect(storage.records.size).toBe(0)
    server.state.status = null
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    expect(server.log.at(-1)).toEqual({ ifNoneMatch: null, status: 200 })
  })

  it('поздний 200, начатый до 401, не возвращает удалённый снимок', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    let release!: (value: QueryCacheTransportResponse) => void
    const slow = vi.fn(() => new Promise<QueryCacheTransportResponse>((resolve) => {
      release = resolve
    }))
    const pending = service.execute({ policy: POLICY, request: REQUEST, send: slow })
    await vi.waitFor(() => expect(slow).toHaveBeenCalled())
    await expect(service.execute({
      policy: POLICY,
      request: REQUEST,
      send: async () => {
        throw Object.assign(new Error('HTTP 401'), { status: 401 })
      },
    })).rejects.toMatchObject({ status: 401 })
    release({ status: 200, headers: { etag: '"old"' }, data: { stations: ['OLD'] } })
    await pending
    await service.flush()
    expect(storage.records.size).toBe(0)
  })

  it('отмена и смена контекста во время запроса не записывают снимок', async () => {
    const storage = new MemoryPersistentStorage()
    const context = { current: { workspace: 'ws', facets: {}, user: 'alice', locale: 'ru' } as QueryCacheContextScope | null }
    const service = createService(storage, context)
    const controller = new AbortController()
    await expect(service.execute({
      policy: POLICY,
      request: REQUEST,
      signal: controller.signal,
      send: async () => {
        controller.abort()
        return { status: 200, headers: { etag: '"a"' }, data: { a: 1 } }
      },
    })).rejects.toMatchObject({ name: 'AbortError' })
    await expect(service.execute({
      policy: POLICY,
      request: REQUEST,
      send: async () => {
        context.current = { ...context.current!, user: 'bob' }
        return { status: 200, headers: { etag: '"b"' }, data: { b: 1 } }
      },
    })).rejects.toMatchObject({ name: 'AbortError' })
    await service.flush()
    expect(storage.records.size).toBe(0)
  })

  it('reset памяти и clearScope отклоняют поздние записи; clearScope удаляет только текущий контекст', async () => {
    const storage = new MemoryPersistentStorage()
    const context = { current: { workspace: 'ws', facets: {}, user: 'alice', locale: 'ru' } as QueryCacheContextScope | null }
    const service = createService(storage, context)
    let release!: (value: QueryCacheTransportResponse) => void
    const pending = service.execute({
      policy: POLICY,
      request: REQUEST,
      send: () => new Promise((resolve) => {
        release = resolve
      }),
    })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    service.resetMemory()
    release({ status: 200, headers: { etag: '"late"' }, data: { late: true } })
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await service.flush()
    expect(storage.records.size).toBe(0)

    await service.execute({ policy: POLICY, request: REQUEST, send: fakeServer().send })
    context.current = { ...context.current!, workspace: 'other' }
    await service.execute({ policy: POLICY, request: REQUEST, send: fakeServer().send })
    await service.flush()
    expect(storage.records.size).toBe(2)
    await service.clearScope()
    expect(storage.records.size).toBe(1)
    context.current = { ...context.current!, workspace: 'ws' }
    const server = fakeServer()
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    // Снимок другого workspace сохранился и восстанавливается своим контекстом.
    expect(server.log[0]).toEqual({ ifNoneMatch: '"r1"', status: 304 })
  })

  it('параллельный более старый ответ не перезаписывает более свежий снимок', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    let releaseOld!: (value: QueryCacheTransportResponse) => void
    const older = service.execute({
      policy: POLICY,
      request: REQUEST,
      send: () => new Promise((resolve) => {
        releaseOld = resolve
      }),
    })
    await vi.waitFor(() => expect(releaseOld).toBeTypeOf('function'))
    await service.execute({ policy: POLICY, request: REQUEST, send: async () => ({ status: 200, headers: { etag: '"new"' }, data: { v: 'new' } }) })
    releaseOld({ status: 200, headers: { etag: '"old"' }, data: { v: 'old' } })
    await older
    await service.flush()
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"new"', body: { v: 'new' } })
  })

  it('не хранит тело, непригодное для JSON-схемы, и сетевой сбой не затирает снимок', async () => {
    const storage = new MemoryPersistentStorage()
    const service = createService(storage)
    await service.execute({ policy: POLICY, request: REQUEST, send: async () => ({ status: 200, headers: { etag: '"t"' }, data: 'plain text' }) })
    await service.flush()
    expect(storage.records.size).toBe(0)

    const server = fakeServer()
    await service.execute({ policy: POLICY, request: REQUEST, send: server.send })
    await expect(service.execute({
      policy: POLICY,
      request: REQUEST,
      send: async () => {
        throw new Error('Network error')
      },
    })).rejects.toThrow('Network error')
    await service.flush()
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"r1"' })
  })

  it('ограничивает число записей и срок жизни снимка', () => {
    const limits = { maxEntries: 2, maxBytes: 100, maxRecordBytes: 50, maxAgeMs: 1000 }
    expect(selectEvictions([
      { key: 'expired', validatedAt: 0, bytes: 1 },
      { key: 'a', validatedAt: 1500, bytes: 1 },
      { key: 'b', validatedAt: 1600, bytes: 1 },
      { key: 'c', validatedAt: 1700, bytes: 1 },
    ], 'c', 1700, limits)).toEqual(['expired', 'a'])
    expect(selectEvictions([
      { key: 'a', validatedAt: 1500, bytes: 60 },
      { key: 'b', validatedAt: 1600, bytes: 60 },
    ], 'b', 1600, limits)).toEqual(['a'])
  })
})
