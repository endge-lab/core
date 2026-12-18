import type { VocabSnapshotRecord, VocabSnapshotStorage } from '@/features/core/modules/runtime/services/vocab/VocabSnapshotStore'

import { Raph } from '@raphy-js/raph'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Endge } from '@/features/core/kernel/endge'
import { RConverter } from '@/features/core/modules/domain/entities/RConverter'
import { RVocabs } from '@/features/core/modules/domain/entities/RVocabs'
import { VocabHttpError } from '@/features/core/modules/runtime/domain/vocab-cache.types'
import { readVocabItemsOutputForm } from '@/features/core/modules/source/services/compilers/vocab-source-compile'

const REST_SOURCE = `defineVocab({
  provider: rest({
    endpoint: 'https://api.test',
    path: '/vocabs/airlines',
    method: 'GET',
    auth: { mode: 'none' },
  }),

  cache: { storage: 'indexeddb' },

  outputs: {
    items: output().from(response('items')),
  },
})
`

// Постоянное хранилище, переживающее reset модуля: моделирует IndexedDB между перезагрузками.
class MemorySnapshotStorage implements VocabSnapshotStorage {
  public readonly records = new Map<string, VocabSnapshotRecord>()
  public failing = false
  public async get(key: string) {
    this._check()
    return this.records.get(key)
  }

  public async put(record: VocabSnapshotRecord) {
    this._check()
    this.records.set(record.key, structuredClone(record))
  }

  public async delete(key: string) {
    this._check()
    this.records.delete(key)
  }

  public async deleteVocab(vocab: string) {
    this._check()
    for (const [key, record] of this.records) {
      if (record.vocab === vocab) {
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

describe('vocab REST: Source и компиляция', () => {
  it('компилирует rest provider, env endpoint, cache и response(path)', () => {
    const result = Endge.source.compile('vocab', `defineVocab({
      provider: rest({
        endpoint: env('ENDPOINT_LOCAL_API'),
        path: '/vocabs/airlines',
        method: 'GET',
        auth: { mode: 'profile', profile: 'keycloak' },
      }),
      cache: { storage: 'indexeddb' },
      outputs: { items: output().from(response('items')).convert('normalize') },
    })`)

    expect(result.ok).toBe(true)
    expect(result.artifact).toMatchObject({
      sourceVersion: 1,
      provider: {
        kind: 'rest',
        endpoint: { kind: 'env', name: 'ENDPOINT_LOCAL_API' },
        path: '/vocabs/airlines',
        method: 'GET',
        auth: { mode: 'profile', profile: 'keycloak' },
      },
      cache: { storage: 'indexeddb' },
      outputs: [{ key: 'items', source: { type: 'response', path: 'items' } }],
    })
    expect(readVocabItemsOutputForm(result.document as never)).toEqual({ kind: 'simple', path: 'items', transforms: 1 })
  })

  it('сохраняет совместимость Payload и Mock без cache', () => {
    const result = Endge.source.compile('vocab', `defineVocab({
      provider: payload({ baseUrl: env('ENDPOINT_VOCABS_SERVICE'), collection: 'airlines', auth: { mode: 'inherit' } }),
      mock: mock('fixtures').path('lookups.airlines'),
      outputs: { items: output().from(response()) },
    })`)
    expect(result.ok).toBe(true)
    expect(result.artifact).toMatchObject({
      provider: { kind: 'payload', collection: 'airlines' },
      cache: null,
      mock: { identity: 'fixtures', path: 'lookups.airlines' },
    })
  })

  it.each([
    ['метод кроме GET', `rest({ endpoint: 'https://a.test', method: 'POST' })`, 'vocab-source-provider-method'],
    ['поле REST Query вне v1', `rest({ endpoint: 'https://a.test', headers: { a: '1' } })`, 'vocab-source-provider-unknown-field'],
    ['неизвестное поле', `rest({ endpoint: 'https://a.test', colection: 'x' })`, 'vocab-source-provider-unknown-field'],
    ['пустой endpoint', `rest({ endpoint: '' })`, 'vocab-source-provider-endpoint'],
    ['нестроковый path', `rest({ endpoint: 'https://a.test', path: 42 })`, 'vocab-source-provider-path'],
    ['неизвестное поле auth', `rest({ endpoint: 'https://a.test', auth: { mode: 'inherit', scheme: 'Token' } })`, 'vocab-source-provider-unknown-field'],
    ['profile без identity', `rest({ endpoint: 'https://a.test', auth: { mode: 'profile' } })`, 'vocab-source-provider-auth-profile'],
    ['неизвестный provider', `graphql({ endpoint: 'https://a.test' })`, 'vocab-source-provider-unsupported'],
  ])('диагностирует: %s', (_label, provider, code) => {
    const result = Endge.source.compile('vocab', `defineVocab({ provider: ${provider}, outputs: { items: output().from(response()) } })`)
    expect(result.ok).toBe(false)
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code, severity: 'error' })]))
  })

  it.each([
    ['неизвестное хранилище', `rest({ endpoint: 'https://a.test' })`, `{ storage: 'localStorage' }`, 'vocab-source-cache-storage'],
    ['лишнее поле cache', `rest({ endpoint: 'https://a.test' })`, `{ storage: 'indexeddb', ttl: 10 }`, 'vocab-source-cache-unknown-field'],
    ['cache у Payload', `payload({ baseUrl: 'https://a.test', collection: 'x' })`, `{ storage: 'indexeddb' }`, 'vocab-source-cache-provider'],
  ])('диагностирует cache: %s', (_label, provider, cache, code) => {
    const result = Endge.source.compile('vocab', `defineVocab({ provider: ${provider}, cache: ${cache}, outputs: { items: output().from(response()) } })`)
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code, severity: 'error' })]))
  })

  it('диагностирует нестроковый путь response(...)', () => {
    const result = Endge.source.compile('vocab', `defineVocab({ outputs: { items: output().from(response(items)) } })`)
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'vocab-source-output-from' })]))
  })
})

describe('vocab REST: точечные правки формы', () => {
  const AUTHORED = `defineVocab({
  // provider comment
  provider: rest({
    endpoint: 'https://old.test', // endpoint note
    path: '/vocabs/airlines',
    method: 'GET',
    auth: { mode: 'inherit' },
  }),

  mock: mock('fixtures').path('airlines'),

  outputs: {
    // items comment
    items: output()
      .from(response('items'))
      .convert('normalize-code', { uppercase: true }),
  },
})
`

  it('меняет только endpoint и сохраняет комментарии, Mock и преобразования', () => {
    const result = Endge.source.patch('vocab', AUTHORED, { type: 'set-provider-field', field: 'endpoint', value: { kind: 'env', name: 'ENDPOINT_LOCAL_API' } })
    expect(result.ok).toBe(true)
    expect(result.source).toBe(AUTHORED.replace(`'https://old.test'`, `env('ENDPOINT_LOCAL_API')`))
  })

  it('удаляет пустой path и меняет auth на profile', () => {
    const withoutPath = Endge.source.patch('vocab', AUTHORED, { type: 'set-provider-field', field: 'path', value: '' })
    expect(withoutPath.source).toBe(AUTHORED.replace(`    path: '/vocabs/airlines',\n`, ''))
    const profile = Endge.source.patch('vocab', withoutPath.source, { type: 'set-provider-field', field: 'auth', value: { mode: 'profile', profile: 'keycloak' } })
    expect(profile.source).toContain(`auth: { mode: 'profile', profile: 'keycloak' },`)
    expect(profile.source).toContain('// endpoint note')
  })

  it('добавляет cache после provider и удаляет его обратно без следов', () => {
    const added = Endge.source.patch('vocab', AUTHORED, { type: 'set-cache', cache: { storage: 'indexeddb' } })
    expect(added.ok).toBe(true)
    expect(added.source).toContain(`  }),\n  cache: { storage: 'indexeddb' },\n`)
    const removed = Endge.source.patch('vocab', added.source, { type: 'set-cache', cache: null })
    expect(removed.source).toBe(AUTHORED)
  })

  it('переключает provider целиком и сохраняет остальной Source', () => {
    const payload = Endge.source.patch('vocab', AUTHORED, {
      type: 'set-provider',
      provider: { kind: 'payload', baseUrl: { kind: 'env', name: 'ENDPOINT_VOCABS_SERVICE' }, collection: 'airlines', auth: { mode: 'inherit' } },
    })
    expect(payload.ok).toBe(true)
    expect(payload.source).toContain(`  provider: payload({\n    baseUrl: env('ENDPOINT_VOCABS_SERVICE'),\n    collection: 'airlines',\n    auth: { mode: 'inherit' },\n  }),`)
    expect(payload.source).toContain('// provider comment')
    expect(payload.source).toContain(`.convert('normalize-code', { uppercase: true })`)
    const none = Endge.source.patch('vocab', payload.source, { type: 'set-provider', provider: null })
    expect(none.source).not.toContain('provider:')
    expect(none.source).toContain(`mock: mock('fixtures').path('airlines'),`)
  })

  it('меняет путь items только в response(...) и отказывает сложному output', () => {
    const root = Endge.source.patch('vocab', AUTHORED, { type: 'set-items-path', path: '' })
    expect(root.source).toBe(AUTHORED.replace(`response('items')`, 'response()'))
    const complex = `defineVocab({ outputs: { raw: output().from(response()), items: output().from('raw') } })`
    const refused = Endge.source.patch('vocab', complex, { type: 'set-items-path', path: 'data' })
    expect(refused.ok).toBe(false)
    expect(refused.source).toBe(complex)
  })

  it('не перезаписывает невалидный Source из формы', () => {
    const invalid = AUTHORED.replace(`method: 'GET'`, `method: 'DELETE'`)
    const result = Endge.source.patch('vocab', invalid, { type: 'set-cache', cache: { storage: 'indexeddb' } })
    expect(result.ok).toBe(false)
    expect(result.changed).toBe(false)
    expect(result.source).toBe(invalid)
  })

  it('добавляет provider в документ без provider', () => {
    const empty = `defineVocab({\n  outputs: {\n    items: output().from(response()),\n  },\n})\n`
    const result = Endge.source.patch('vocab', empty, {
      type: 'set-provider',
      provider: { kind: 'rest', endpoint: 'https://api.test', path: '/vocabs', method: 'GET', auth: { mode: 'none' } },
    })
    expect(result.ok).toBe(true)
    expect(result.source).toBe(`defineVocab({\n  provider: rest({\n    endpoint: 'https://api.test',\n    path: '/vocabs',\n    method: 'GET',\n    auth: { mode: 'none' },\n  }),\n  outputs: {\n    items: output().from(response()),\n  },\n})\n`)
  })
})

describe('vocab REST: ETag и снимки', () => {
  let storage: MemorySnapshotStorage

  beforeEach(() => {
    storage = new MemorySnapshotStorage()
    Endge.vocabs.useSnapshotStorage(() => storage)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Endge.vocabs.reset()
    Endge.vocabs.useSnapshotStorage(() => null)
    Endge.program.clear()
    Endge.domain.reset()
    Endge.context.setCurrentUser(null)
    Raph.delete('vocabs.airlines')
  })

  it('200 → reload → 304 восстанавливает список из снимка без повторного pipeline', async () => {
    const converter = trackConverter()
    publish(REST_SOURCE.replace(`response('items')`, `response('items')).convert('track'`))
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockResolvedValueOnce(http(304, null))

    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'SU' }])
    expect(requestHeaders(fetchSpy, 0)['If-None-Match']).toBeUndefined()
    await Endge.vocabs.flushSnapshots()
    expect([...storage.records.values()]).toEqual([expect.objectContaining({ vocab: 'airlines', etag: '"v1"', items: [{ code: 'SU' }] })])
    expect(JSON.stringify([...storage.records.values()])).not.toContain('Authorization')

    // Перезагрузка: память runtime очищена, IndexedDB сохранён.
    Endge.vocabs.reset()
    expect(Endge.vocabs.getValues('airlines')).toEqual([])
    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })

    expect(requestHeaders(fetchSpy, 1)['If-None-Match']).toBe('"v1"')
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'SU' }])
    expect(converter).toHaveBeenCalledOnce()
  })

  it('304 не публикует повторно уже активное значение и обновляет свежесть', async () => {
    publish(REST_SOURCE)
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockResolvedValueOnce(http(304, null))
    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    await Endge.vocabs.flushSnapshots()
    const validatedAt = [...storage.records.values()][0]!.validatedAt
    const active = Raph.get('vocabs.airlines')
    const setSpy = vi.spyOn(Raph, 'set')
    vi.spyOn(Date, 'now').mockReturnValue(validatedAt + 5000)

    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    await Endge.vocabs.flushSnapshots()

    expect(setSpy).not.toHaveBeenCalled()
    expect(Raph.get('vocabs.airlines')).toBe(active)
    expect([...storage.records.values()][0]!.validatedAt).toBe(validatedAt + 5000)
  })

  it('на 304 без подходящего снимка повторяет обычный GET', async () => {
    publish(REST_SOURCE)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(304, null))
      .mockResolvedValueOnce(http(200, { items: [{ code: 'S7' }] }, { ETag: '"v2"' }))
    await Endge.vocabs.acquire(['airlines'])
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(requestHeaders(fetchSpy, 1)['If-None-Match']).toBeUndefined()
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'S7' }])
  })

  it('200 с новым тегом заменяет снимок; невалидный ответ не заменяет его', async () => {
    publish(REST_SOURCE)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockResolvedValueOnce(http(200, { items: 'broken' }, { ETag: '"bad"' }))
      .mockResolvedValueOnce(http(200, { items: [] }, { ETag: '"v2"' }))
    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    await expect(Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })).rejects.toThrow('должен быть массивом')
    await Endge.vocabs.flushSnapshots()
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"v1"', items: [{ code: 'SU' }] })
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'SU' }])

    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    expect(requestHeaders(fetchSpy, 2)['If-None-Match']).toBe('"v1"')
    await Endge.vocabs.flushSnapshots()
    // Валидный пустой массив тоже является снимком.
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"v2"', items: [] })
    expect(Endge.vocabs.getValues('airlines')).toEqual([])
  })

  it('сервер без ETag работает по политике свежести: cache-first гидратирует без сети', async () => {
    publish(REST_SOURCE)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }))
      .mockResolvedValueOnce(http(200, { items: [{ code: 'S7' }] }))
    await Endge.vocabs.acquire(['airlines'])
    Endge.vocabs.reset()
    await Endge.vocabs.acquire(['airlines'])
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'SU' }])

    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    expect(requestHeaders(fetchSpy, 1)['If-None-Match']).toBeUndefined()
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'S7' }])
  })

  it('при отказе IndexedDB продолжает работать с кэшем в памяти', async () => {
    storage.failing = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    publish(REST_SOURCE)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockResolvedValueOnce(http(304, null))
    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    expect(requestHeaders(fetchSpy, 1)['If-None-Match']).toBe('"v1"')
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'SU' }])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('QuotaExceededError'))
  })

  it('reset блокирует поздний ответ: нет публикации и записи снимка', async () => {
    publish(REST_SOURCE)
    let release!: (value: Response) => void
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise((resolve) => {
      release = resolve
    }))
    const pending = Endge.vocabs.acquire(['airlines'])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    Endge.vocabs.reset()
    release(http(200, { items: [{ code: 'LATE' }] }, { ETag: '"late"' }))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await Endge.vocabs.flushSnapshots()
    expect(Raph.get('vocabs.airlines')).toBeUndefined()
    expect(storage.records.size).toBe(0)
  })

  it('invalidate делает снимок непригодным и блокирует ответ, начатый до него', async () => {
    publish(REST_SOURCE)
    let release!: (value: Response) => void
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        release = resolve
      }))
      .mockResolvedValueOnce(http(200, { items: [{ code: 'S7' }] }, { ETag: '"v2"' }))
    await Endge.vocabs.acquire(['airlines'])
    await Endge.vocabs.flushSnapshots()
    expect(storage.records.size).toBe(1)

    const late = Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    Endge.vocabs.invalidate(['airlines'])
    release(http(200, { items: [{ code: 'LATE' }] }, { ETag: '"late"' }))
    await expect(late).rejects.toMatchObject({ name: 'AbortError' })
    await Endge.vocabs.flushSnapshots()
    expect(storage.records.size).toBe(0)

    Endge.vocabs.reset()
    await Endge.vocabs.acquire(['airlines'])
    expect(requestHeaders(fetchSpy, 2)['If-None-Match']).toBeUndefined()
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'S7' }])
  })

  it('снимок привязан к пользователю, ответ прежнего scope не публикуется', async () => {
    publish(REST_SOURCE)
    Endge.context.setCurrentUser('alice')
    let release!: (value: Response) => void
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ owner: 'alice' }] }, { ETag: '"a1"' }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        release = resolve
      }))
    await Endge.vocabs.acquire(['airlines'])
    await Endge.vocabs.flushSnapshots()
    Endge.vocabs.reset()

    Endge.context.setCurrentUser('bob')
    const pending = Endge.vocabs.acquire(['airlines'])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    // Снимок alice не подходит bob: GET без условного тега.
    expect(requestHeaders(fetchSpy, 1)['If-None-Match']).toBeUndefined()

    Endge.context.setCurrentUser('alice')
    release(http(200, { items: [{ owner: 'stale-bob' }] }, { ETag: '"stale"' }))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await Endge.vocabs.flushSnapshots()
    expect(Raph.get('vocabs.airlines')).toBeUndefined()
    expect([...storage.records.values()].map(record => record.etag)).toEqual(['"a1"'])
  })

  it('401/403 не переключают на прежние защищённые данные даже при use-cache', async () => {
    publish(REST_SOURCE)
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SECRET' }] }, { ETag: '"v1"' }))
      .mockResolvedValueOnce(http(401, null))
      .mockResolvedValueOnce(http(200, { items: [{ code: 'NEXT' }] }, { ETag: '"v2"' }))
    await Endge.vocabs.acquire(['airlines'])
    await expect(Endge.vocabs.acquire(['airlines'], { strategy: 'network-first', onError: 'use-cache' }))
      .rejects
      .toBeInstanceOf(VocabHttpError)
    await Endge.vocabs.flushSnapshots()
    expect(Raph.get('vocabs.airlines')).toBeUndefined()
    expect(storage.records.size).toBe(0)

    Endge.vocabs.reset()
    await Endge.vocabs.acquire(['airlines'])
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'NEXT' }])
  })

  it('fallback на сохранённый снимок при сетевой ошибке только по явной политике', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    publish(REST_SOURCE)
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockRejectedValue(new TypeError('Failed to fetch'))
    await Endge.vocabs.acquire(['airlines'])
    Endge.vocabs.reset()
    await expect(Endge.vocabs.acquire(['airlines'], { strategy: 'network-first' })).rejects.toThrow('Failed to fetch')
    expect(Endge.vocabs.getValues('airlines')).toEqual([])

    await Endge.vocabs.acquire(['airlines'], { strategy: 'network-first', onError: 'use-cache' })
    expect(Endge.vocabs.getValues('airlines')).toEqual([{ code: 'SU' }])
  })

  it('mock-режим не вызывает HTTP и не читает live-снимок', async () => {
    publish(REST_SOURCE)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(http(200, { items: [{ code: 'LIVE' }] }, { ETag: '"v1"' }))
    await Endge.vocabs.acquire(['airlines'])
    const fetchSpy = vi.mocked(globalThis.fetch)
    await Endge.vocabs.acquire(['airlines'], {}, { dataMode: 'mock' })
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(Endge.vocabs.getValues('airlines', { dataMode: 'mock' })).toEqual([])
  })

  it('authoring-загрузка network: full не использует и не пишет снимок', async () => {
    publish(REST_SOURCE)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }] }, { ETag: '"v1"' }))
      .mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }, { code: 'S7' }] }, { ETag: '"v2"' }))
    await Endge.vocabs.acquire(['airlines'])
    await Endge.vocabs.flushSnapshots()
    const items = await Endge.vocabs.loadVocab('airlines', { network: 'full', throwOnError: true })
    await Endge.vocabs.flushSnapshots()
    expect(items).toHaveLength(2)
    expect(requestHeaders(fetchSpy, 1)['If-None-Match']).toBeUndefined()
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"v1"' })
  })

  it('loadRawVocab возвращает сырой REST-ответ для генератора Mock', async () => {
    publish(REST_SOURCE)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(http(200, { items: [{ code: 'SU' }], total: 1 }, { ETag: '"v1"' }))
    await expect(Endge.vocabs.loadRawVocab('airlines', { throwOnError: true })).resolves.toEqual({ items: [{ code: 'SU' }], total: 1 })
  })
})

function publish(source: string): RVocabs {
  const vocab = new RVocabs()
  vocab.id = 1
  vocab.identity = 'airlines'
  vocab.name = vocab.identity
  vocab.displayName = vocab.identity
  vocab.source = source
  vocab.sourceVersion = 1
  Endge.domain.addVocab(vocab)
  const result = Endge.source.compile('vocab', vocab.source)
  if (!result.ok || !result.artifact) {
    throw new Error(result.message ?? 'Vocab source did not compile.')
  }
  Endge.program.addArtifact({
    ref: { entityType: 'vocab', id: vocab.id, identity: vocab.identity },
    sourceHash: 'test',
    compilerVersion: 'test',
    status: 'valid',
    diagnostics: [],
    dependencies: [],
    capabilities: ['compilable', 'runnable', 'data-provider'],
    metadata: { self: {}, nodes: [] },
    payload: result.artifact,
  })
  return vocab
}

function trackConverter() {
  const handler = vi.fn((value: unknown) => value)
  const converter = new RConverter()
  converter.id = 7
  converter.name = 'track'
  converter.identity = 'track'
  converter.setCustom(handler)
  Endge.domain.addConverter(converter)
  return handler
}

function http(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: new Headers(headers),
    json: async () => body,
  } as Response
}

function requestHeaders(spy: { mock: { calls: unknown[][] } }, index: number): Record<string, string> {
  const init = spy.mock.calls[index]?.[1] as RequestInit | undefined
  return (init?.headers ?? {}) as Record<string, string>
}
