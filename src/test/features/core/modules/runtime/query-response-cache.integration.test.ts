import type { StoreRuntimeHost } from '@/features/core/modules/runtime/hosts/StoreRuntimeHost'
import type { QueryResponseCacheLimits, QueryResponseCacheRecord, QueryResponseCacheStorage } from '@/features/core/modules/runtime/services/query-cache/QueryResponseCacheService'

import { Raph } from '@raphy-js/raph'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Endge } from '@/features/core/kernel/endge'
import { RComposition } from '@/features/core/modules/domain/entities/RComposition'
import { RQuery } from '@/features/core/modules/domain/entities/RQuery'
import { RStore } from '@/features/core/modules/domain/entities/RStore'
import { selectEvictions } from '@/features/core/modules/runtime/services/query-cache/QueryResponseCacheService'
import { compileCompositionSource } from '@/features/core/modules/source/services/compilers/composition-source-compile'
import { CompositionSourceLanguageStrategy } from '@/features/core/modules/source/services/strategies/CompositionSourceLanguageStrategy'
import { prepareTestCompilerContext, resetTestCompilerContext } from '@/test/helpers/compiler-context'

// Постоянное хранилище, переживающее Runtime reset: моделирует IndexedDB между перезагрузками.
class PersistentStorage implements QueryResponseCacheStorage {
  public readonly records = new Map<string, QueryResponseCacheRecord>()
  public async get(key: string) {
    return structuredClone(this.records.get(key))
  }

  public async put(record: QueryResponseCacheRecord, limits: QueryResponseCacheLimits) {
    const current = this.records.get(record.key)
    if (current && current.validatedAt > record.validatedAt) {
      return false
    }
    this.records.set(record.key, structuredClone(record))
    for (const key of selectEvictions([...this.records.values()], record.key, record.validatedAt, limits)) {
      this.records.delete(key)
    }
    return true
  }

  public async delete(key: string) {
    this.records.delete(key)
  }

  public async deleteScope(scope: string) {
    for (const [key, record] of this.records) {
      if (record.scope === scope) {
        this.records.delete(key)
      }
    }
  }
}

const QUERY_SOURCE = `defineQuery({
  kind: 'rest',
  request: { endpoint: 'https://slot.test', path: '/bff/vocabs', method: 'GET', auth: { mode: 'none' } },
  outputs: {
    stations: output().from(response('stations')),
    jurisdictionRules: output().from(response('jurisdictionRules')),
  },
})`

const STORE_SOURCE = `defineStore({
  data: {
    stations: value(null),
    jurisdictionRules: value(null),
  },
})`

const CACHED_COMPOSITION = `defineComposition({
  data: {
    directory: store('slot-directory').isolated(),
  },
  runtimes: {
    vocabs: query('slot-vocabs')
      .cache({
        storage: 'indexeddb',
        strategy: 'network-first',
      })
      .storeTo(data('directory'), {
        stations: output('stations'),
        jurisdictionRules: output('jurisdictionRules'),
      }),
  },
  hooks: [onMount().run('vocabs')],
})`

const PLAIN_COMPOSITION = CACHED_COMPOSITION.replace(/\.cache\(\{[\s\S]*?\}\)\n\s*/, '')

interface ServerState {
  revision: number
  stations: string[]
  rules: string[]
}

// Управляемый HTTP-источник для Query transport: один GET отдаёт оба списка и общий ETag.
function installServer() {
  const state: ServerState = { revision: 1, stations: ['SVO', 'LED'], rules: ['RU-1'] }
  const log: Array<{ method: string, ifNoneMatch: string | null, status: number, params: unknown }> = []
  const http = (Endge.runtime.query as any)._executor._http
  const request = vi.spyOn(http, 'request').mockImplementation(async (config: any) => {
    const tag = `"slot-r${state.revision}"`
    const ifNoneMatch = config.headers?.['If-None-Match'] ?? null
    if (ifNoneMatch === tag) {
      log.push({ method: config.method, ifNoneMatch, status: 304, params: config.params })
      return { status: 304, statusText: 'Not Modified', headers: { etag: tag }, data: '' }
    }
    log.push({ method: config.method, ifNoneMatch, status: 200, params: config.params })
    return { status: 200, statusText: 'OK', headers: { etag: tag }, data: { stations: [...state.stations], jurisdictionRules: [...state.rules] } }
  })
  return { state, log, request }
}

function install(compositionSource: string, identity = 'slot-directory-page') {
  const query = Object.assign(new RQuery(), { id: 301, identity: 'slot-vocabs', name: 'Slot vocabs', source: QUERY_SOURCE })
  const store = Object.assign(new RStore(), { id: 302, identity: 'slot-directory', name: 'Slot directory', source: STORE_SOURCE })
  const composition = Object.assign(new RComposition(), { id: 303, identity, name: identity, source: compositionSource })
  Endge.domain.addQuery(query)
  Endge.domain.addStore(store)
  Endge.domain.addComposition(composition)
  expect(Endge.compiler.buildQuery(query).status).toBe('valid')
  expect(Endge.compiler.buildStore(store).status).toBe('valid')
  const artifact = Endge.compiler.buildComposition(composition)
  return { query, store, composition, artifact }
}

async function mountAndRead(identity: string) {
  const session = await Endge.runtime.composition.mount(identity)
  // Isolated Store создаётся заново на каждый mount; прежний уничтожен вместе с сессией.
  const store = Endge.runtime.getRuntimeHostsByEntity('store', 'slot-directory').at(-1) as StoreRuntimeHost
  const values = { stations: store.get('stations'), jurisdictionRules: store.get('jurisdictionRules') }
  return { session, values }
}

describe('кэш Query в Composition: Source и Program', () => {
  beforeEach(prepareTestCompilerContext)
  afterEach(() => {
    resetTestCompilerContext()
    Endge.program.clear()
    Endge.domain.reset()
  })

  it('компилирует политику в descriptor и Program artifact', () => {
    const result = compileCompositionSource(CACHED_COMPOSITION)
    expect(result.diagnostics.filter(item => item.severity === 'error')).toEqual([])
    expect(result.artifact?.runtimes[0]).toMatchObject({
      kind: 'query',
      cache: { storage: 'indexeddb', strategy: 'network-first' },
      storeTo: [{ data: 'directory', fields: { stations: 'stations', jurisdictionRules: 'jurisdictionRules' } }],
    })
    const { artifact } = install(CACHED_COMPOSITION)
    expect(artifact.status).toBe('valid')
    expect(artifact.payload.runtimes[0]?.cache).toEqual({ storage: 'indexeddb', strategy: 'network-first' })
    expect(compileCompositionSource(PLAIN_COMPOSITION).artifact?.runtimes[0]?.cache).toBeUndefined()
  })

  it('редактор Composition подсказывает .cache(...) и показывает диагностику', () => {
    const strategy = new CompositionSourceLanguageStrategy()
    expect(strategy.completions({} as any)).toContainEqual(expect.objectContaining({ label: 'cache', insertText: expect.stringContaining(`storage: 'indexeddb'`) }))
    const validation = strategy.validate(`defineComposition({ runtimes: { r: query('q').cache({ storage: 'disk' }) } })`)
    expect(validation.ok).toBe(false)
    expect(validation.diagnostics).toContainEqual(expect.objectContaining({ code: 'composition-cache-storage', sourcePath: 'runtimes.r.cache.storage' }))
  })

  it.each([
    ['composition-cache-runtime-kind', `composition('x').cache({ storage: 'memory' })`],
    ['composition-cache-repeated', `query('q').cache({ storage: 'memory' }).cache({ storage: 'indexeddb' })`],
    ['composition-cache-property', `query('q').cache({ storage: 'memory', maxAgeMs: 10 })`],
    ['composition-cache-storage', `query('q').cache({ storage: 'local' })`],
    ['composition-cache-storage-required', `query('q').cache({ strategy: 'network-first' })`],
    ['composition-cache-strategy', `query('q').cache({ storage: 'indexeddb', strategy: 'stale-while-revalidate' })`],
    ['composition-cache-shape', `query('q').cache('indexeddb')`],
    ['composition-cache-static', `query('q').cache({ storage: prop('storage') })`],
  ])('диагностирует %s', (code, runtime) => {
    const result = compileCompositionSource(`defineComposition({ runtimes: { r: ${runtime} } })`)
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', code }))
  })

  it.each([
    ['GraphQL', 'defineQuery({ kind: \'graphql\', request: { endpoint: \'https://gql.test\', document: gql`query Load { item { id } }` }, outputs: { rows: output().from(data(\'item\')) } })', 'composition-cache-query-kind', 'error'],
    ['REST POST', `defineQuery({ kind: 'rest', request: { endpoint: 'https://api.test', path: '/x', method: 'POST' }, outputs: { raw: output().from(response()) } })`, 'composition-cache-query-method', 'error'],
    ['REST с вычисляемым методом', `defineQuery({ kind: 'rest', props: defineProps({ method: field('String') }), request: { endpoint: 'https://api.test', path: '/x', method: prop('method') }, outputs: { raw: output().from(response()) } })`, 'composition-cache-query-method-dynamic', 'info'],
  ])('проверяет совместимость с Query: %s', (_title, source, code, severity) => {
    const query = Object.assign(new RQuery(), { id: 311, identity: 'target-query', name: 'Target', source })
    const composition = Object.assign(new RComposition(), { id: 312, identity: 'cache-target', name: 'cache-target', source: `defineComposition({ runtimes: { r: query('target-query').cache({ storage: 'indexeddb' }) } })` })
    Endge.domain.addQuery(query)
    Endge.domain.addComposition(composition)
    expect(Endge.compiler.buildQuery(query).status).not.toBe('error')
    const artifact = Endge.compiler.buildComposition(composition)
    expect(artifact.diagnostics).toContainEqual(expect.objectContaining({ code, severity }))
  })
})

describe('кэш Query в Composition: Runtime', () => {
  let storage: PersistentStorage

  beforeEach(() => {
    prepareTestCompilerContext()
    storage = new PersistentStorage()
    Endge.runtime.query.responseCache.useStorage(() => storage)
  })

  afterEach(async () => {
    Endge.context.setDataMode('live')
    vi.restoreAllMocks()
    await Endge.runtime.reset()
    resetTestCompilerContext()
    Endge.program.clear()
    Endge.domain.reset()
    Raph.reset()
  })

  it('200 → reload → 304 восстанавливает оба поля Store из одного снимка → новый 200 обновляет Store', async () => {
    const server = installServer()
    install(CACHED_COMPOSITION)
    const statuses: Array<number | undefined> = []

    const first = await mountAndRead('slot-directory-page')
    expect(first.values).toEqual({ stations: ['SVO', 'LED'], jurisdictionRules: ['RU-1'] })
    await first.session.unmount()
    await Endge.runtime.query.responseCache.flush()
    // Один GET с двумя outputs — одна запись.
    expect(storage.records.size).toBe(1)

    // Перезагрузка: Runtime reset освобождает память, снимок остаётся в постоянном хранилище.
    await Endge.runtime.reset()
    const second = await mountAndRead('slot-directory-page')
    expect(second.values).toEqual({ stations: ['SVO', 'LED'], jurisdictionRules: ['RU-1'] })
    await second.session.unmount()

    server.state.revision = 2
    server.state.stations = ['SVO', 'LED', 'KZN']
    server.state.rules = ['RU-2']
    const third = await mountAndRead('slot-directory-page')
    expect(third.values).toEqual({ stations: ['SVO', 'LED', 'KZN'], jurisdictionRules: ['RU-2'] })
    await third.session.unmount()

    for (const entry of server.log) {
      statuses.push(entry.status)
    }
    expect(server.log.map(entry => [entry.method, entry.ifNoneMatch])).toEqual([
      ['GET', null],
      ['GET', '"slot-r1"'],
      ['GET', '"slot-r1"'],
    ])
    expect(statuses).toEqual([200, 304, 200])
    await Endge.runtime.query.responseCache.flush()
    expect(storage.records.size).toBe(1)
    expect([...storage.records.values()][0]).toMatchObject({ etag: '"slot-r2"' })
  })

  it('та же Query без .cache(...) выполняется штатно и не отправляет If-None-Match', async () => {
    const server = installServer()
    install(PLAIN_COMPOSITION)
    for (let index = 0; index < 2; index += 1) {
      const { session, values } = await mountAndRead('slot-directory-page')
      expect(values).toEqual({ stations: ['SVO', 'LED'], jurisdictionRules: ['RU-1'] })
      await session.unmount()
    }
    expect(server.log.map(entry => [entry.ifNoneMatch, entry.status])).toEqual([[null, 200], [null, 200]])
    expect(server.request.mock.calls.every(([config]) => (config as { validateStatus?: unknown }).validateStatus === undefined)).toBe(true)
    await Endge.runtime.query.responseCache.flush()
    expect(storage.records.size).toBe(0)
  })

  it('программный запуск с options.cache использует тот же механизм и наблюдатель видит фактический 304', async () => {
    const server = installServer()
    const { query } = install(CACHED_COMPOSITION)
    const statuses: Array<number | undefined> = []
    const outcomes: string[] = []
    const observer = {
      onResponse: (response: { status?: number }) => statuses.push(response.status),
      onCache: (outcome: string) => outcomes.push(outcome),
    }
    const cache = { storage: 'indexeddb', strategy: 'network-first' } as const

    // Composition прогревает снимок, программный запуск переиспользует ту же запись.
    const { session } = await mountAndRead('slot-directory-page')
    await session.unmount()
    const outputs = await Endge.runtime.query.run(query, {}, null, { cache, observer })
    expect(outputs).toEqual({ stations: ['SVO', 'LED'], jurisdictionRules: ['RU-1'] })
    expect(statuses).toEqual([304])
    expect(outcomes).toEqual(['not-modified'])

    // Без опции cache программный запуск остаётся прежним.
    await Endge.runtime.query.run(query, {}, null, { observer })
    expect(server.log.at(-1)).toMatchObject({ ifNoneMatch: null, status: 200 })
    await expect(Endge.runtime.query.run(query, {}, null, { cache: { storage: 'disk' } as any })).rejects.toThrow('storage')
  })

  it('фактический метод не GET отклоняется до обращения к кэшу', async () => {
    const server = installServer()
    const query = Object.assign(new RQuery(), {
      id: 321,
      identity: 'dynamic-method',
      name: 'Dynamic',
      source: `defineQuery({ kind: 'rest', props: defineProps({ method: field('String') }), request: { endpoint: 'https://api.test', path: '/x', method: prop('method') }, outputs: { raw: output().from(response()) } })`,
    })
    Endge.domain.addQuery(query)
    Endge.compiler.buildQuery(query)
    await expect(Endge.runtime.query.run(query, { method: 'POST' }, null, { cache: { storage: 'memory', strategy: 'network-first' } }))
      .rejects
      .toThrow('только REST GET; фактический метод запроса POST')
    expect(server.request).not.toHaveBeenCalled()
    await Endge.runtime.query.run(query, { method: 'GET' }, null, { cache: { storage: 'memory', strategy: 'network-first' } })
    expect(server.log).toEqual([expect.objectContaining({ method: 'GET', status: 200 })])
  })

  it('mock-режим Composition не обращается к transport и кэшу', async () => {
    const server = installServer()
    install(CACHED_COMPOSITION)
    Endge.context.setDataMode('mock')
    const { session } = await mountAndRead('slot-directory-page')
    await session.unmount()
    expect(server.request).not.toHaveBeenCalled()
    expect(storage.records.size).toBe(0)
  })

  it('401 инвалидирует снимок и Store не получает старое содержимое', async () => {
    const server = installServer()
    install(CACHED_COMPOSITION)
    const first = await mountAndRead('slot-directory-page')
    await first.session.unmount()
    await Endge.runtime.query.responseCache.flush()
    expect(storage.records.size).toBe(1)

    server.request.mockImplementation(async () => {
      throw Object.assign(new Error('Request failed with status code 401'), { response: { status: 401, statusText: 'Unauthorized', data: {} } })
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(Endge.runtime.composition.mount('slot-directory-page')).rejects.toThrow('HTTP 401')
    await Endge.runtime.query.responseCache.flush()
    expect(storage.records.size).toBe(0)
  })
})
