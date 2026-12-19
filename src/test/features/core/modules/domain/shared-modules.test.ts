import type { EndgeLiveDomainDocument, EndgeLiveDomainSnapshot, EndgeLiveSharedModule, ExecutionBundle, ModuleArtifact, ScopedModuleContext } from '@/main'

import { afterEach, describe, expect, it } from 'vitest'
import { Endge } from '@/features/core/kernel/endge'
import { assembleSharedDelivery, collectDeliverySharedResources, deliverySharedModules } from '@/features/core/kernel/tools/bundle-delivery'
import { collectTypeExpressionReferences } from '@/features/core/modules/compiler/services/type/type-program-validation'
import { qualifyModuleSource } from '@/features/core/modules/domain/shared-modules/shared-modules'
import { stripValidationMetadata } from '@/features/core/modules/program/tools/startup-bundle'
import { RuntimeModules } from '@/features/core/modules/runtime/module/RuntimeModules'
import { RuntimeScope } from '@/features/core/modules/runtime/RuntimeScope'
import { compileCompositionSource } from '@/features/core/modules/source/services/compilers/composition-source-compile'
import { listSourceReferences, rewriteSourceReferences } from '@/features/core/modules/source/services/source-reference-rules'
import { EndgeModule } from '@/features/federation/EndgeModule'
import { TEST_ENDGE_WORKSPACE } from '@/test/fixtures/endge-workspace'

const KEYS = ['facets', 'facet-documents', 'folders', 'types', 'queries', 'data-views', 'compositions', 'stores', 'streams', 'simulations', 'updates', 'mocks', 'components', 'actions', 'filters', 'converters', 'computations', 'vocabs', 'i18n-bundles', 'auth-profiles', 'navigations', 'styles', 'configurations'] as const

function doc(identity: string, extra: Record<string, unknown> = {}): EndgeLiveDomainDocument {
  return { identity, displayName: identity, ...extra, state: { id: `${identity}-${Math.random().toString(16).slice(2)}`, revision: 1 } }
}

const TYPE = (fields = 'code: field(\'String\')') => `defineType({ ${fields} })`

function sharedModule(overrides: Partial<EndgeLiveSharedModule> = {}): EndgeLiveSharedModule {
  return {
    identity: 'vocabs-service',
    name: 'Справочники',
    archived: false,
    commit: { id: 'commit-1', sequence: 1, createdAt: '2026-12-19T00:00:00Z' },
    folders: [],
    documents: {
      types: [
        doc('Airport', { exported: true, source: TYPE('code: field(\'String\'), city: field(City)'), sourceVersion: 1 }),
        doc('City', { exported: false, source: TYPE(), sourceVersion: 1 }),
      ],
      compositions: [
        doc('airport-catalog', { exported: true, source: 'defineComposition({ runtimes: { list: component(\'airport-list\') } })', sourceVersion: 1 }),
      ],
      components: [doc('airport-list', { exported: false, source: '<template><Table /></template>' })],
    },
    resources: [
      { id: 'compact-table', reference: 'slot-ui:compact-table', kind: 'renderer', contract: 'sfc-renderer:Table', label: 'Compact', entrypoint: 'compact', artifact: { id: 'a1', sha256: 'a'.repeat(64), hasCss: true, js: '/api/v1/workspace-modules/vocabs-service/artifacts/a1/assets/module.js' } },
      { id: 'resource-load', reference: 'vocabs-service:resource-load', kind: 'timeline-preset', contract: 'timeline-preset', label: 'Load', definition: { name: 'resource-load', options: { tasks: { height: 24 } } } },
    ],
    ...overrides,
  }
}

function snapshot(modules: EndgeLiveSharedModule[], local: Partial<Record<(typeof KEYS)[number], EndgeLiveDomainDocument[]>> = {}): EndgeLiveDomainSnapshot {
  const documents = Object.fromEntries(KEYS.map(key => [key, local[key] ?? []])) as unknown as EndgeLiveDomainSnapshot['documents']
  return {
    kind: 'workspace-snapshot',
    schemaVersion: 10,
    workspace: {
      identity: 'workspace-a',
      displayName: 'Workspace A',
      startupCompositionIdentity: null,
      dataMode: 'development',
      managedBy: 'user',
      managedById: null,
      meta: {},
      configuration: TEST_ENDGE_WORKSPACE.configuration,
      state: { id: 'ws', generation: 'g', headSequence: 1, revision: 1 },
    },
    installedIntegrations: [],
    documents,
    modules,
  } as EndgeLiveDomainSnapshot
}

function load(value: EndgeLiveDomainSnapshot): void {
  Endge.workspace.apply(TEST_ENDGE_WORKSPACE)
  Endge.domain.mergeFromSnapshot(value)
  Endge.configuration.build({ dataProvider: 'plain', scope: {}, vars: {}, context: { facets: {} } })
}

afterEach(() => {
  Endge.configuration.reset()
  Endge.program.clear()
  Endge.domain.reset()
  Endge.domain.sharedModules.clear()
  Endge.workspace.reset()
})

describe('shared module references', () => {
  it('lists and rewrites references by AST without touching look-alike text', () => {
    const source = `defineComposition({ runtimes: { a: query('airports'), b: component('board') }, meta: { note: "query('airports')" } })`
    expect(listSourceReferences('compositions', source).map(item => `${item.collection}:${item.identity}`)).toEqual(['queries:airports', 'components:board'])
    const rewritten = rewriteSourceReferences('compositions', source, item => item.identity === 'airports' ? 'vocabs-service:airports' : null)
    expect(rewritten).toContain('query(\'vocabs-service:airports\')')
    expect(rewritten).toContain('note: "query(\'airports\')"')
  })

  it('qualifies internal references of a module document and keeps built-in types', () => {
    const own = new Map([['types', new Set(['City'])]])
    const type = qualifyModuleSource('types', TYPE('name: field(\'String\'), city: field(City)'), 'vocabs-service', own)
    expect(type).toContain('field(type(\'vocabs-service:City\'))')
    expect(type).toContain('field(\'String\')')
    const composition = qualifyModuleSource('compositions', 'defineComposition({ runtimes: { q: query(\'missing\'), x: query(\'other:q\') } })', 'vocabs-service', own)
    expect(composition).toContain('query(\'vocabs-service:missing\')')
    expect(composition).toContain('query(\'other:q\')')
  })

  it('collects qualified identities from type expressions', () => {
    expect([...collectTypeExpressionReferences('vocabs-service:Airport[] | Local')]).toEqual(['vocabs-service:Airport', 'Local'])
  })

  it('materializes module documents next to same-named local documents with separate owners', () => {
    load(snapshot([sharedModule()], { types: [doc('Airport', { source: TYPE('local: field(\'Boolean\')'), sourceVersion: 1 })] }))
    expect(Endge.domain.getType('Airport')?.identity).toBe('Airport')
    expect(Endge.domain.getType('vocabs-service:Airport')?.identity).toBe('vocabs-service:Airport')
    expect(Endge.domain.sharedModules.owner('types', 'vocabs-service:Airport')).toMatchObject({ module: 'vocabs-service', exported: true })
    expect(Endge.domain.sharedModules.owner('types', 'Airport')).toBeUndefined()
    expect(String(Endge.domain.getType('vocabs-service:Airport')?.source)).toContain('vocabs-service:City')
    expect(Endge.domain.getComposition('vocabs-service:airport-catalog')?.source).toContain('component(\'vocabs-service:airport-list\')')
  })

  it('reports private, missing and unconnected module references and owner escapes', () => {
    const local = [
      doc('uses-export', { source: TYPE('airport: field(type(\'vocabs-service:Airport\'))'), sourceVersion: 1 }),
      doc('uses-private', { source: TYPE('city: field(type(\'vocabs-service:City\'))'), sourceVersion: 1 }),
      doc('uses-unconnected', { source: TYPE('x: field(type(\'slot-ui:Station\'))'), sourceVersion: 1 }),
    ]
    const leaky = sharedModule({ identity: 'leaky', resources: [], documents: { types: [doc('Escape', { exported: true, source: TYPE('x: field(Leak)'), sourceVersion: 1 })] } })
    load(snapshot([sharedModule(), leaky], { types: [...local, doc('Leak', { source: TYPE(), sourceVersion: 1 })] }))
    Endge.compiler.build({ scope: { workspaceIdentity: 'workspace-a' }, vars: {} })
    const codes = (identity: string) => Endge.program.getDiagnostics().filter(item => item.entityRef?.identity === identity).map(item => item.code)
    expect(codes('uses-export')).not.toContain('module-export-private')
    expect(codes('uses-private')).toContain('module-export-private')
    expect(codes('uses-unconnected')).toContain('module-not-connected')
    expect(codes('leaky:Escape')).toContain('module-reference-escapes-owner')
    // Built-in types are not workspace documents.
    expect(codes('vocabs-service:Airport')).not.toContain('module-reference-escapes-owner')
    expect(codes('vocabs-service:City')).not.toContain('module-reference-escapes-owner')
  })
})

describe('resource() in Composition', () => {
  it('compiles inline withRenderers, named resources and every contextSwitch branch', () => {
    const source = `defineComposition({
      resources: { loadView: resource('vocabs-service:resource-load') },
      runtimes: {
        table: component('slot-season-table').withRenderers({ Table: resource('slot-ui:compact-table') }),
        switched: component('slot-season-table').withRenderers({
          Table: contextSwitch({ default: 'adapter:default', cases: [{ when: { deployment: 'test' }, use: resource('slot-ui:wide-table') }] }),
        }),
        legacy: component('slot-season-table').withRenderers({ Table: 'visual:slot' }),
        directory: composition('vocabs-service:airport-catalog'),
      },
    })`
    const result = compileCompositionSource(source)
    expect(result.diagnostics).toEqual([])
    const runtimes = result.artifact!.runtimes
    expect(runtimes.find(item => item.name === 'table')?.renderers?.Table).toBe('@slot-ui:compact-table')
    expect(runtimes.find(item => item.name === 'switched')?.rendererVariants?.Table).toEqual(['adapter:default', '@slot-ui:wide-table'])
    expect(runtimes.find(item => item.name === 'legacy')?.renderers?.Table).toBe('visual:slot')
    expect(result.artifact!.resources).toContainEqual(expect.objectContaining({ kind: 'module-resource', name: 'loadView', reference: 'vocabs-service:resource-load' }))
    expect(compileCompositionSource(source, 1, { deployment: 'test' }).artifact!.runtimes.find(item => item.name === 'switched')?.renderers?.Table).toBe('@slot-ui:wide-table')
    expect(compileCompositionSource(`defineComposition({ resources: { x: resource('no-colon') } })`).diagnostics).toContainEqual(expect.objectContaining({ code: 'composition-resource-reference' }))
  })

  it('validates connection, export, contract and invalid contextSwitch alternatives', () => {
    const slot = sharedModule({ identity: 'slot-ui', documents: {}, resources: [sharedModule().resources[0]!] })
    load(snapshot([sharedModule(), slot], {
      components: [doc('slot-season-table', { source: '<template><Table /></template>' })],
      compositions: [
        doc('ok', { source: `defineComposition({ runtimes: { t: component('slot-season-table').withRenderers({ Table: resource('slot-ui:compact-table') }) } })`, sourceVersion: 1 }),
        doc('wrong-contract', { source: `defineComposition({ runtimes: { t: component('slot-season-table').withRenderers({ Tooltip: resource('slot-ui:compact-table') }) } })`, sourceVersion: 1 }),
        doc('bad-branch', { source: `defineComposition({ runtimes: { t: component('slot-season-table').withRenderers({ Table: contextSwitch({ default: resource('slot-ui:compact-table'), cases: [{ when: { deployment: 'test' }, use: resource('slot-ui:missing') }] }) }) } })`, sourceVersion: 1 }),
        doc('not-connected', { source: `defineComposition({ resources: { x: resource('other-ui:thing') }, runtimes: {} })`, sourceVersion: 1 }),
      ],
    }))
    Endge.compiler.build({ scope: { workspaceIdentity: 'workspace-a' }, vars: {} })
    const codes = (identity: string) => Endge.program.getDiagnostics().filter(item => item.entityRef?.identity === identity).map(item => item.code)
    expect(codes('ok').filter(code => code?.startsWith('module-'))).toEqual([])
    expect(codes('wrong-contract')).toContain('module-resource-contract')
    expect(codes('bad-branch')).toContain('module-resource-missing')
    expect(codes('not-connected'), JSON.stringify(codes('not-connected'))).toContain('module-not-connected')
  })

  it('removes validation-only branches from execution bundles', () => {
    const value = { kind: 'module-resource', reference: 'a:b', contextSwitch: { default: 'a:b', cases: [] }, rendererVariants: { Table: [] } }
    expect(stripValidationMetadata({ ...value, kind: 'component', renderers: {}, rendererVariants: {} })).not.toHaveProperty('rendererVariants')
    expect(stripValidationMetadata(value)).not.toHaveProperty('contextSwitch')
  })
})

describe('shared resource runtime', () => {
  function artifact(events: string[]): ModuleArtifact {
    return {
      create: () => new class extends EndgeModule<ScopedModuleContext> {
        override setup(context: ScopedModuleContext) {
          events.push(`setup:${context.scopeId}`)
          context.register('visual', 'Table/compact', context.scopeId)
        }

        override reset() { events.push('reset') }
      }(),
      installStyle: () => {
        events.push('css')
        return () => events.push('css-released')
      },
    }
  }

  it('loads nothing on connection, scopes the implementation and releases it independently', async () => {
    const events: string[] = []
    const modules = new RuntimeModules()
    modules.setup(async (reference) => {
      events.push(`load:${reference.resource}`)
      return artifact(events)
    })
    expect(events).toEqual([])
    const reference = { identity: 'slot-ui', version: `artifact:${'a'.repeat(64)}`, resource: 'compact-table' }
    const first = new RuntimeScope({ id: 'first', path: 'first' })
    const second = new RuntimeScope({ id: 'second', path: 'second' })
    await first.activate()
    await second.activate()
    await modules.attach(first, '@slot-ui:compact-table', reference)
    await modules.attach(second, '@slot-ui:compact-table', reference)
    expect(modules.resolveAttachment(first, '@slot-ui:compact-table', 'visual', 'Table/compact')?.value).toBe(first.id)
    expect(modules.resolveAttachment(second, '@slot-ui:compact-table', 'visual', 'Table/compact')?.value).toBe(second.id)
    await first.resources.remove(`${first.id}:module:@slot-ui:compact-table`)
    expect(modules.resolveAttachment(first, '@slot-ui:compact-table', 'visual', 'Table/compact')).toBeUndefined()
    expect(modules.resolveAttachment(second, '@slot-ui:compact-table', 'visual', 'Table/compact')?.value).toBe(second.id)
    expect(events.filter(event => event === 'css-released')).toHaveLength(1)
    await expect(modules.attach(second, '@x', { identity: 'slot-ui', version: '1.0.0', resource: 'compact-table' })).rejects.toThrow()
  })
})

describe('delivery of shared resources', () => {
  function bundle(): ExecutionBundle {
    return {
      context: { configuration: { defaultRenderers: { Table: { resource: 'slot-ui:compact-table' } }, timelinePresets: [] }, facets: {} },
      catalog: { documents: {} },
      artifacts: {
        board: {
          ref: { entityType: 'composition', identity: 'board', id: 'board' },
          payload: {
            resources: [{ kind: 'module-resource', name: 'loadView', path: 'loadView', reference: 'vocabs-service:resource-load' }],
            runtimes: [{ name: 'wide', renderers: { Table: '@slot-ui:wide-table' } }],
          },
        },
      },
    } as unknown as ExecutionBundle
  }

  it('includes only reachable resources with reasons and stores an indivisible artifact once', async () => {
    expect(collectDeliverySharedResources(bundle()).map(use => use.reference).sort()).toEqual(['slot-ui:compact-table', 'slot-ui:wide-table', 'vocabs-service:resource-load'])
    const sha = 'b'.repeat(64)
    const slot = sharedModule({
      identity: 'slot-ui',
      resources: [
        { id: 'compact-table', reference: 'slot-ui:compact-table', kind: 'renderer', contract: 'sfc-renderer:Table', label: 'Compact', entrypoint: 'compact', artifact: { id: 'a', sha256: sha, hasCss: false, js: '/js' } },
        { id: 'wide-table', reference: 'slot-ui:wide-table', kind: 'renderer', contract: 'sfc-renderer:Table', label: 'Wide', entrypoint: 'wide', artifact: { id: 'a', sha256: sha, hasCss: false, js: '/js' } },
        { id: 'unused', reference: 'slot-ui:unused', kind: 'renderer', contract: 'sfc-renderer:Table', label: 'Unused', entrypoint: 'unused', artifact: { id: 'c', sha256: 'c'.repeat(64), hasCss: false, js: '/c' } },
      ],
    })
    Endge.domain.sharedModules.replace([sharedModule(), slot])
    let fetches = 0
    const delivery = await assembleSharedDelivery([bundle()], Endge.domain.sharedModules, async () => {
      fetches++
      return 'export default () => ({})'
    })
    expect(fetches).toBe(1)
    expect(delivery.sharedArtifacts).toHaveLength(1)
    expect(delivery.sharedResources?.map(item => item.reference).sort()).toEqual(['slot-ui:compact-table', 'slot-ui:wide-table', 'vocabs-service:resource-load'])
    expect(delivery.report?.find(item => item.item === 'slot-ui:wide-table')?.reason).toContain('withRenderers Table')
    const restored = deliverySharedModules({ variants: [], ...delivery })
    expect(restored.find(module => module.identity === 'slot-ui')?.resources.find(item => item.id === 'wide-table')?.artifact?.code?.js).toContain('export default')
  })
})
