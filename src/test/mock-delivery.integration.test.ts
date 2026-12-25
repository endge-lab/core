import type { EndgePortableDocuments } from '@/features/core/modules/domain/types/document/domain-export.type'
import { Raph } from '@raphy-js/raph'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Endge } from '@/features/core/kernel/endge'
import { readEndgeBundle } from '@/features/core/kernel/services/EndgeBundleCodec_Service'
import { resolveEndgeDomainLoadOptions } from '@/features/core/modules/domain-repository/services/resolve-endge-domain-load-options'
import { TEST_ENDGE_WORKSPACE } from '@/test/fixtures/endge-workspace'
import { createTenantInspectorBundle } from '@/test/fixtures/tenant-inspector-bundle'

const open = { scope: { workspaceIdentity: 'workspace-test' }, vars: {} }
const named = (identity: string) => ({ id: identity, identity, displayName: identity })

interface AppOptions {
  root?: string
  page?: string
  branch?: string
  workspaceMode?: 'development' | 'production'
}

// Стартовая Composition → страница → ветка; Store с Mock принадлежит странице.
function snapshot({ root = '', page = '', branch = '', workspaceMode = 'production' }: AppOptions = {}) {
  const base = createTenantInspectorBundle()
  const documents = Object.fromEntries(Object.keys(base.documents).map(key => [key, []])) as unknown as EndgePortableDocuments
  return {
    ...base,
    workspace: { ...TEST_ENDGE_WORKSPACE, startupCompositionIdentity: 'app', dataMode: workspaceMode },
    installedIntegrations: [],
    documents: {
      ...documents,
      mocks: [
        { ...named('rows'), contentSource: 'document', contentType: 'application/json', source: '["ROWS_PAYLOAD"]' },
        { ...named('preview-rows'), contentSource: 'document', contentType: 'application/json', source: '["PREVIEW_PAYLOAD"]' },
        { ...named('foreign-rows'), contentSource: 'document', contentType: 'application/json', source: '["FOREIGN_PAYLOAD"]' },
      ],
      stores: [{ ...named('rows-store'), source: `defineStore({ data: { rows: value(mock('rows')) } })` }],
      compositions: [
        { ...named('app'), source: `defineComposition({ ${root} runtimes: { page: composition('page').withProps({ list: [] }) } })` },
        { ...named('page'), source: `defineComposition({
          ${page}
          props: defineProps({ list: field('Any') }),
          previewProps: definePreviewProps({ list: mock('preview-rows') }),
          data: { state: store('rows-store') },
          runtimes: { branch: composition('branch') },
        })` },
        { ...named('branch'), source: `defineComposition({ ${branch} runtimes: {} })` },
      ],
    },
  }
}

// Представление сервера: без содержимого Mock.
function applicationView(source: ReturnType<typeof snapshot>) {
  return {
    ...source,
    documents: {
      ...source.documents,
      mocks: source.documents.mocks.map(({ source: _source, ...mock }: Record<string, unknown>) => ({ ...mock, contentDeferred: true })),
    },
  }
}

async function build(options: AppOptions) {
  await Endge.boot({ ...open, dataProvider: 'bundle', bundleSource: snapshot(options) as never })
  const { bundles } = await Endge.buildSavedDelivery({})
  return bundles[0]
}

beforeEach(() => {
  vi.spyOn(Endge.bridge, 'start').mockImplementation(() => {})
})

afterEach(async () => {
  await Endge.reset()
  Raph.reset()
  vi.unstubAllGlobals()
})

it.each<[string, AppOptions, boolean]>([
  ['весь граф live', { root: `dataMode: 'live',` }, false],
  ['режим не задан, workspace live', {}, false],
  ['режим не задан, workspace mock', { workspaceMode: 'development' }, true],
  ['mock на стартовом узле', { root: `dataMode: 'mock',` }, true],
  ['mock на вложенном узле', { root: `dataMode: 'live',`, branch: `dataMode: 'mock',` }, true],
  ['live на всех узлах при workspace mock', { root: `dataMode: 'live',`, workspaceMode: 'development' }, false],
  ['явный includeMocks', { root: `dataMode: 'live', includeMocks: true,` }, true],
  ['includeMocks на вложенном узле', { root: `dataMode: 'live',`, branch: `includeMocks: true,` }, true],
  ['includeMocks: false не отменяет mock', { root: `dataMode: 'mock', includeMocks: false,` }, true],
])('поставка: %s', async (_name, options, delivered) => {
  const bundle = await build(options)

  expect((bundle.runtimeDocuments?.mocks ?? []).map(mock => mock.identity)).toEqual(delivered ? ['rows'] : [])
  const text = JSON.stringify(bundle)
  expect(text.includes('ROWS_PAYLOAD')).toBe(delivered)
  expect(text).not.toContain('PREVIEW_PAYLOAD')
  expect(text).not.toContain('FOREIGN_PAYLOAD')
})

it('запускает live-поставку без Mock-данных и mock-поставку с ними', async () => {
  for (const mode of ['live', 'mock'] as const) {
    const bundle = await build({ root: `dataMode: '${mode}',` })
    const container = readEndgeBundle(JSON.parse(JSON.stringify({ format: 'endge-bundle', version: 2, bundle, delivery: { variants: [], modules: [] } })))
    await Endge.reset()
    await Endge.bootDelivery(container, {}, open)
    const session = await Endge.runtime.mountStartup()
    expect(readRows()).toEqual(mode === 'mock' ? ['ROWS_PAYLOAD'] : undefined)
    await session.unmount()
    await Endge.reset()
  }
})

it('отклоняет нестатическое значение includeMocks', () => {
  const result = Endge.source.compile('composition', `defineComposition({ includeMocks: 'yes', runtimes: {} })`)
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', code: 'composition-source-include-mocks' }))
})

function readRows(): unknown {
  const store = Endge.runtime.getRuntimeHosts().find(host => host.entityType === 'store')!
  return Raph.get(`${(store as unknown as { getDataPath: () => string }).getDataPath()}.rows`)
}

function stubBackend(options: AppOptions, kind: 'live' | 'release', deferred = true) {
  const full = snapshot(options)
  const state = { id: 'x', revision: 1 }
  const withState = (value: ReturnType<typeof snapshot>) => ({
    ...value,
    workspace: { ...value.workspace, state: { ...state, generation: 'g', headSequence: 1 } },
    documents: Object.fromEntries(Object.entries(value.documents).map(([key, items]) => [key, (items as unknown as Record<string, unknown>[])
      .map(item => ({ ...item, state: { ...state, id: String(item.identity) } }))])),
  })
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input)
    urls.push(url.pathname + url.search)
    const light = deferred && url.searchParams.get('view') === 'application'
    if (url.pathname.startsWith('/api/v1/mocks/')) {
      return Response.json(full.documents.mocks.find(mock => (mock as { identity?: string }).identity === url.pathname.split('/').pop()))
    }
    const value = light ? applicationView(full) : full
    return Response.json(kind === 'live' ? withState(value as never) : value)
  }))
  const base = { workspaceIdentity: 'workspace-test', backendURL: 'http://backend.test' }
  return { urls, source: kind === 'live' ? { kind, ...base } : { kind, ...base, releaseIdentity: 'r1' } }
}

it.each(['live', 'release'] as const)('источник %s: в live содержимое Mock не запрашивается', async (kind) => {
  const { urls, source } = stubBackend({ root: `dataMode: 'live',` }, kind)
  await Endge.boot({ ...open, ...await resolveEndgeDomainLoadOptions(source) })
  expect(Endge.program.status).not.toBe('error')

  await Endge.runtime.mountStartup()

  expect(urls).toEqual([kind === 'live' ? '/api/v1/domain?view=application' : '/api/v1/releases/r1/export?view=application'])
  expect(readRows()).toBeUndefined()
})

it.each(['live', 'release'] as const)('источник %s: в mock содержимое догружается до запуска и один раз', async (kind) => {
  const { urls, source } = stubBackend({ root: `dataMode: 'mock',` }, kind)
  await Endge.boot({ ...open, ...await resolveEndgeDomainLoadOptions(source) })
  expect(() => Endge.mock.get('rows')).toThrow('deferred')

  const session = await Endge.runtime.mountStartup()
  expect(readRows()).toEqual(['ROWS_PAYLOAD'])
  await session.unmount()
  await Endge.runtime.mountStartup()

  expect(urls.slice(1)).toEqual([kind === 'live' ? '/api/v1/mocks/rows' : '/api/v1/releases/r1/export'])
  expect(Endge.domain.getMock('foreign-rows')?.contentDeferred).toBe(true)
})

it('источник прежней версии отвечает полным snapshot, и догрузка не нужна', async () => {
  const { urls, source } = stubBackend({ root: `dataMode: 'mock',` }, 'live', false)
  await Endge.boot({ ...open, ...await resolveEndgeDomainLoadOptions(source) })
  await Endge.runtime.mountStartup()

  expect(urls).toHaveLength(1)
  expect(readRows()).toEqual(['ROWS_PAYLOAD'])
})

it('ошибка догрузки останавливает запуск и не запоминается', async () => {
  const { source } = stubBackend({ root: `dataMode: 'mock',` }, 'live')
  const respond = vi.mocked(fetch).getMockImplementation()!
  await Endge.boot({ ...open, ...await resolveEndgeDomainLoadOptions(source) })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'not_found', message: 'gone' }, { status: 404 }))

  await expect(Endge.runtime.mountStartup()).rejects.toThrow('not_found')
  expect(Endge.runtime.getRuntimeHosts()).toEqual([])

  vi.mocked(fetch).mockImplementation(respond)
  await Endge.runtime.mountStartup()
  expect(readRows()).toEqual(['ROWS_PAYLOAD'])
})
