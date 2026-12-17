import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Endge } from '@/features/core/kernel/endge'
import { RComponentSFC } from '@/features/core/modules/domain/entities/RComponentSFC'
import { RComposition } from '@/features/core/modules/domain/entities/RComposition'
import { RFilter } from '@/features/core/modules/domain/entities/RFilter'
import { RQuery } from '@/features/core/modules/domain/entities/RQuery'
import { RStore } from '@/features/core/modules/domain/entities/RStore'
import { RType } from '@/features/core/modules/domain/entities/RType'
import { prepareTestCompilerContext } from '@/test/helpers/compiler-context'

describe('проверка Composition в EndgeCompiler', () => {
  beforeEach(() => prepareCompilerContext())

  afterEach(() => {
    Endge.configuration.reset()
    Endge.program.clear()
    Endge.domain.reset()
    Endge.workspace.reset()
  })

  it('отличает отсутствие модели Query от отсутствия артефакта Query', () => {
    const composition = createComposition()

    const missingModel = Endge.compiler.buildComposition(composition)
    expect(missingModel.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: 'composition-query-missing',
        message: 'Query "schedule" не найден.',
      }),
    ]))

    const query = new RQuery()
    query.id = 10
    query.identity = 'schedule'
    query.name = 'Schedule'
    Endge.domain.addQuery(query)

    const missingArtifact = Endge.compiler.buildComposition(composition)
    expect(missingArtifact.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: 'composition-query-artifact-missing',
        message: 'Query "schedule" найден в домене, но не собран в compiled program. Проверьте source запроса или предыдущие ошибки build.',
      }),
    ]))
  })

  it('публикует ошибки входов Query и учитывает default', () => {
    const query = new RQuery()
    query.id = 118
    query.identity = 'schedule'
    query.name = 'Schedule'
    query.sourceVersion = 2
    query.source = `
defineQuery({
  kind: 'rest',
  props: defineProps({ required: field('Number'), size: field('Number').default(10) }),
  request: { endpoint: 'https://example.test', path: '/schedule', method: 'GET' },
})
`
    Endge.domain.addQuery(query)
    expect(Endge.compiler.buildQuery(query).diagnostics).toEqual([])

    const composition = createComposition()
    const missing = Endge.compiler.buildComposition(composition)
    expect(missing.diagnostics.filter(item => item.code === 'composition-runtime-prop-required')).toEqual([
      expect.objectContaining({ sourcePath: 'runtimes.query.withProps.required' }),
    ])

    composition.source = composition.source.replace('.withProps({})', '.withProps({ required: "str" })')
    expect(Endge.compiler.buildComposition(composition).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'composition-runtime-prop-type-mismatch', sourcePath: 'runtimes.query.withProps.required' }),
    )

    composition.source = composition.source.replace('"str"', '1')
    expect(Endge.compiler.buildComposition(composition).status).toBe('valid')
  })

  it('собирает все runtime outputs, сохраняя явный выбор output', () => {
    const component = new RComponentSFC()
    component.id = 40
    component.identity = 'output-consumer'
    component.name = 'Output consumer'
    component.source = '<template><Text /></template>'
    Endge.domain.addComponentSFC(component)
    Endge.compiler.buildComponentSFC(component)

    const filter = new RFilter()
    filter.id = 41
    filter.identity = 'runtime-output-filter'
    filter.name = 'Runtime output filter'
    filter.source = `
defineFilter({
  fields: {},
  outputs: {
    request: output().json(() => ({ value: 1 })),
    preview: output().json(() => ({ value: 2 })),
  },
})
`
    Endge.domain.addFilter(filter)
    Endge.compiler.buildFilter(filter)

    const composition = new RComposition()
    composition.id = 42
    composition.identity = 'implicit-output-page'
    composition.name = 'Implicit output page'
    composition.source = `
defineComposition({
  runtimes: {
    filters: filter('runtime-output-filter'),
    consumer: component('output-consumer').withProps({
      direct: fromOutput('filters'),
      selected: fromOutput('filters', 'request'),
      nested: fromOutput('filters').get('request.value'),
      manual: {
        request: fromOutput('filters', 'request'),
        preview: fromOutput('filters', 'preview'),
      },
    }),
  },
})
`

    const valid = Endge.compiler.buildComposition(composition)
    const consumer = valid.payload.runtimes.find(runtime => runtime.name === 'consumer')
    expect(valid.status).toBe('valid')
    expect(consumer?.props.direct).toEqual({
      kind: 'outputs',
      runtime: 'filters',
      outputs: ['request', 'preview'],
    })
    expect(consumer?.props.selected).toEqual({
      kind: 'output',
      runtime: 'filters',
      output: 'request',
    })
    expect(consumer?.props.nested).toMatchObject({ kind: 'expression' })
    expect(consumer?.props.nested.kind === 'expression' ? consumer.props.nested.expression : null).toMatchObject({
      arguments: [
        { type: 'read', source: 'composition-outputs', path: '', parameters: ['filters', 'request', 'preview'] },
        { type: 'literal', value: 'request.value' },
      ],
    })
    expect(valid.payload.graph.inputs.find(input => input.targetProp === 'direct')?.source).toEqual({
      kind: 'outputs',
      runtime: 'filters',
      outputs: ['request', 'preview'],
    })
  })

  it('проверяет ссылки на вложенные Composition и отклоняет ссылку на себя', () => {
    const composition = createNestedComposition('groundhandling-default')

    const missingModel = Endge.compiler.buildComposition(composition)
    expect(missingModel.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-composition-missing' }),
    ]))

    const child = new RComposition()
    child.id = 2
    child.identity = 'groundhandling-default'
    child.name = 'Ground handling requests'
    Endge.domain.addComposition(child)
    const missingArtifact = Endge.compiler.buildComposition(composition)
    expect(missingArtifact.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-composition-artifact-missing' }),
    ]))

    const selfReference = createNestedComposition('schedule-page')
    const selfArtifact = Endge.compiler.buildComposition(selfReference)
    expect(selfArtifact.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-self-reference' }),
    ]))
  })

  it('разрешает contextSwitch по наиболее специфичному compiler context и индексирует все варианты', () => {
    for (const [id, identity] of ['default-app', 'regional-app', 'regional-web-app'].entries()) {
      const child = RComposition.fromPlain({
        id: id + 200,
        identity,
        name: identity,
        source: 'defineComposition({ runtimes: {} })',
        sourceVersion: 1,
      })
      Endge.domain.addComposition(child)
      Endge.compiler.buildComposition(child)
    }
    const composition = RComposition.fromPlain({
      id: 210,
      identity: 'startup',
      name: 'Startup',
      sourceVersion: 1,
      source: `
defineComposition({
  runtimes: {
    application: contextSwitch({
      default: composition('default-app'),
      cases: [
        { when: { region: 'eu' }, use: composition('regional-app') },
        { when: { region: 'eu', channel: 'web' }, use: composition('regional-web-app') },
      ],
    }),
  },
})
`,
    })

    const artifact = Endge.compiler.buildComposition(composition)
    const runtime = artifact.payload.runtimes.find(item => item.name === 'application')

    expect(artifact.status).toBe('valid')
    expect(runtime).toMatchObject({
      kind: 'composition',
      identity: 'regional-web-app',
      contextSwitch: { selected: 1 },
    })
    expect(artifact.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityType: 'composition', identity: 'default-app' }),
      expect.objectContaining({ entityType: 'composition', identity: 'regional-app' }),
      expect.objectContaining({ entityType: 'composition', identity: 'regional-web-app' }),
    ]))
  })

  it('отклоняет пересекающиеся contextSwitch cases одинаковой специфичности', () => {
    const composition = RComposition.fromPlain({
      id: 220,
      identity: 'ambiguous-startup',
      name: 'Ambiguous startup',
      sourceVersion: 1,
      source: `
defineComposition({
  runtimes: {
    application: contextSwitch({
      default: composition('default-app'),
      cases: [
        { when: { region: 'eu' }, use: composition('regional-app') },
        { when: { channel: 'web' }, use: composition('regional-web-app') },
      ],
    }),
  },
})
`,
    })

    expect(Endge.compiler.buildComposition(composition).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-context-switch-ambiguous' }),
    ]))
  })

  it('применяет общий call-site contract после contextSwitch и отклоняет modifiers внутри ветки', () => {
    const valid = RComposition.fromPlain({
      id: 221,
      identity: 'context-switch-call-site',
      name: 'Context switch call site',
      sourceVersion: 1,
      source: `
defineComposition({
  runtimes: {
    application: contextSwitch({
      default: composition('default-app'),
      cases: [
        { when: { region: 'eu' }, use: composition('regional-app') },
      ],
    }).activateOn(manual()),
  },
})
`,
    })
    expect(Endge.compiler.buildComposition(valid).payload.runtimes[0]).toMatchObject({
      identity: 'regional-app',
      activationOverride: { mode: 'manual' },
    })

    const invalid = RComposition.fromPlain({
      id: 222,
      identity: 'context-switch-branch-modifier',
      name: 'Context switch branch modifier',
      sourceVersion: 1,
      source: `
defineComposition({
  runtimes: {
    application: contextSwitch({
      default: composition('default-app').activateOn(manual()),
      cases: [
        { when: { region: 'eu' }, use: composition('regional-app') },
      ],
    }),
  },
})
`,
    })
    expect(Endge.compiler.buildComposition(invalid).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-context-switch-branch-modifier' }),
    ]))
  })

  it('принимает публичные outputs скомпилированной вложенной Composition', () => {
    const query = new RQuery()
    query.id = 10
    query.identity = 'groundhandling-query'
    query.name = 'Ground handling query'
    query.sourceVersion = 2
    query.source = `
defineQuery({
  kind: 'rest',
  request: {
    endpoint: 'https://example.test',
    path: '/groundhandling',
    method: 'POST',
  },
  outputs: {
    raw: output().from(response()),
  },
})
`
    const child = new RComposition()
    child.id = 11
    child.identity = 'groundhandling-default'
    child.name = 'Ground handling requests'
    child.source = `
defineComposition({
  runtimes: {
    query: query('groundhandling-query'),
  },
  outputs: {
    rows: output().fromRuntime('query').select('raw'),
  },
})
`
    Endge.domain.addQuery(query)
    Endge.domain.addComposition(child)
    const store = new RStore()
    store.id = 12
    store.identity = 'groundhandling-db'
    store.name = 'Ground handling DB'
    store.source = `defineStore({ data: { raw: value({ rows: [] }) } })`
    Endge.domain.addStore(store)
    Endge.compiler.buildQuery(query)
    Endge.compiler.buildStore(store)
    Endge.compiler.buildComposition(child)

    const parent = createNestedCompositionWithOutput('groundhandling-default', 'rows', true)
    const artifact = Endge.compiler.buildComposition(parent)
    expect(artifact.diagnostics).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-output-selection-missing' }),
    ]))
    expect(artifact.status).toBe('valid')
  })

  it('компилирует зависимости вложенной Composition до их потребителей', () => {
    const parent = createNestedComposition('groundhandling-default')
    const child = new RComposition()
    child.id = 2
    child.identity = 'groundhandling-default'
    child.name = 'Ground handling requests'
    child.source = 'defineComposition({ runtimes: {}, outputs: {} })'

    // Payload repository возвращает identity-sort: consumer идет раньше dependency.
    Endge.domain.addComposition(parent)
    Endge.domain.addComposition(child)
    Endge.compiler.build({} as any)

    const artifact = Endge.program.getCompositionArtifact('schedule-page')
    expect(artifact?.status).toBe('valid')
    expect(artifact?.diagnostics).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-composition-artifact-missing' }),
    ]))
  })

  it('запускает вложенную Composition вместе со scope activateWhen и оставляет условный runtime ручным', () => {
    const child = new RComposition()
    child.id = 31
    child.identity = 'screen-page'
    child.name = 'Screen page'
    child.source = 'defineComposition({ runtimes: {}, outputs: {} })'
    const rooted = new RComposition()
    rooted.id = 32
    rooted.identity = 'rooted-page'
    rooted.name = 'Rooted page'
    rooted.source = 'defineComposition({ activateOn: startup(), runtimes: {}, outputs: {} })'
    Endge.domain.addComposition(child)
    Endge.domain.addComposition(rooted)
    Endge.compiler.buildComposition(child)
    Endge.compiler.buildComposition(rooted)

    const parent = RComposition.fromPlain({
      id: 33,
      identity: 'screens-app',
      name: 'Screens app',
      sourceVersion: 1,
      source: `
defineComposition({
  runtimes: {
    overview: scope({
      runtimes: { page: composition('screen-page') },
    }).activateWhen(fromStore('ui.overview')),
    manualScope: scope({
      runtimes: { page: composition('screen-page') },
    }).activateOn(manual()),
    conditional: composition('rooted-page').activateWhen(fromStore('ui.details')),
  },
})
`,
    })
    const artifact = Endge.compiler.buildComposition(parent)
    expect(artifact.status).toBe('valid')
    const runtime = (path: string) => artifact.payload.runtimes.find(item => item.path === path)
    expect(runtime('overview.page')?.effectiveActivation).toEqual({ mode: 'startup' })
    expect(runtime('manualScope.page')?.effectiveActivation).toEqual({ mode: 'manual' })
    expect(runtime('conditional')?.effectiveActivation).toEqual({ mode: 'manual' })
  })

  it('записывает runtimes компонентов как зависимости component-sfc', () => {
    const component = new RComponentSFC()
    component.id = 30
    component.identity = 'groundhandling-control-table'
    component.name = 'Ground handling control table'
    component.source = '<template><div /></template>'
    Endge.domain.addComponentSFC(component)

    const composition = new RComposition()
    composition.id = 31
    composition.identity = 'groundhandling-control-page'
    composition.name = 'Ground handling control page'
    composition.source = `
defineComposition({
  runtimes: {
    table: component('groundhandling-control-table'),
  },
})
`

    const artifact = Endge.compiler.buildComposition(composition)

    expect(artifact.dependencies).toContainEqual(expect.objectContaining({
      entityType: 'component-sfc',
      identity: 'groundhandling-control-table',
      role: 'composition-runtime',
    }))
    expect(artifact.dependencies).not.toContainEqual(expect.objectContaining({
      entityType: 'component',
      identity: 'groundhandling-control-table',
    }))
  })

  it('проверяет явные bindings данных Store по контракту вложенной Composition', () => {
    const store = new RStore()
    store.id = 20
    store.identity = 'schedule-store'
    store.name = 'Schedule Store'
    store.source = 'defineStore({ data: { raw: value([]) } })'
    const child = new RComposition()
    child.id = 21
    child.identity = 'schedule-child'
    child.name = 'Schedule Child'
    child.source = `
defineComposition({
  data: { schedule: store('schedule-store') },
  runtimes: {},
})
`
    Endge.domain.addStore(store)
    Endge.domain.addComposition(child)
    Endge.compiler.buildStore(store)
    Endge.compiler.buildComposition(child)

    const valid = new RComposition()
    valid.id = 22
    valid.identity = 'schedule-parent'
    valid.name = 'Schedule Parent'
    valid.source = `
defineComposition({
  data: { shared: store('schedule-store') },
  runtimes: {
    child: composition('schedule-child').withData({ schedule: data('shared') }),
  },
})
`
    expect(Endge.compiler.buildComposition(valid).status).toBe('valid')

    valid.source = valid.source.replace('schedule: data(\'shared\')', 'missing: data(\'shared\')')
    expect(Endge.compiler.buildComposition(valid).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-with-data-target-missing' }),
    ]))
  })

  it('проверяет обязательные публичные props вложенной Composition', () => {
    const child = new RComposition()
    child.id = 25
    child.identity = 'requirements-provider'
    child.name = 'Requirements provider'
    child.source = `
defineComposition({
  props: defineProps({
    requirements: field('Object'),
  }),
  runtimes: {},
})
`
    Endge.domain.addComposition(child)
    Endge.compiler.buildComposition(child)

    const parent = new RComposition()
    parent.id = 26
    parent.identity = 'requirements-consumer'
    parent.name = 'Requirements consumer'
    parent.source = `
defineComposition({
  runtimes: {
    requests: composition('requirements-provider'),
  },
})
`
    expect(Endge.compiler.buildComposition(parent).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-with-props-required' }),
    ]))

    parent.source = parent.source.replace(
      'composition(\'requirements-provider\')',
      'composition(\'requirements-provider\').withProps({ requirements: {} })',
    )
    expect(Endge.compiler.buildComposition(parent).status).toBe('valid')
  })

  it('связывает hooks изменения публичных props как явные Updates Query', () => {
    const query = new RQuery()
    query.id = 28
    query.identity = 'arrival-pairs'
    query.name = 'Arrival pairs'
    query.sourceVersion = 2
    query.source = `
defineQuery({
  kind: 'rest',
  request: {
    endpoint: 'https://example.test',
    path: '/arrival-pairs',
    method: 'POST',
  },
})
`
    Endge.domain.addQuery(query)
    Endge.compiler.buildQuery(query)

    const composition = new RComposition()
    composition.id = 29
    composition.identity = 'groundhandling-query-general'
    composition.name = 'Ground handling queries'
    composition.source = `
defineComposition({
  props: defineProps({
    filter: field('Object'),
  }),
  runtimes: {
    arrivalPairs: query('arrival-pairs'),
  },
  hooks: [
    onChange(prop('filter.arrival')).run('arrivalPairs'),
  ],
})
`

    const artifact = Endge.compiler.buildComposition(composition)

    expect(artifact.status).toBe('valid')
    expect(artifact.payload.graph.updates).toEqual([
      expect.objectContaining({
        source: { kind: 'prop', path: 'filter.arrival' },
        targetRuntime: 'arrivalPairs',
        updateKind: 'run',
        debounceMs: 200,
      }),
    ])
  })

  it('проверяет объявление корневого поля Store для onChange при связывании документов', () => {
    const query = new RQuery()
    query.id = 28
    query.identity = 'schedule'
    query.name = 'Schedule'
    query.sourceVersion = 2
    query.source = `defineQuery({
      kind: 'rest',
      request: { endpoint: 'https://example.test', path: '/schedule', method: 'GET' },
    })`
    Endge.domain.addQuery(query)
    Endge.compiler.buildQuery(query)

    const store = new RStore()
    store.id = 30
    store.identity = 'schedule-selection'
    store.name = 'Schedule selection'
    store.source = `defineStore({ data: { filter: value({ season: 'summer' }) } })`
    Endge.domain.addStore(store)
    Endge.compiler.buildStore(store)

    const composition = createComposition()
    composition.source = `defineComposition({
      data: { selection: store('schedule-selection') },
      runtimes: { request: query('schedule') },
      hooks: [onChange(fromData('selection.filter.season')).run('request')],
    })`

    expect(Endge.compiler.buildComposition(composition).status).toBe('valid')
    composition.source = composition.source.replace('selection.filter.season', 'selection.missing.season')
    expect(Endge.compiler.buildComposition(composition).diagnostics).toContainEqual(expect.objectContaining({
      code: 'composition-hook-data-field-missing',
      sourcePath: 'hooks.selection.missing.season',
    }))
  })

  it('оставляет ошибки preview fixtures неблокирующими и индексирует зависимости RMock', () => {
    const stringType = new RType('String')
    stringType.identity = 'String'
    stringType.displayName = 'String'
    stringType.isPrimitive = true
    const requirementsType = new RType('GroundHandlingQueryRequirements')
    requirementsType.identity = 'GroundHandlingQueryRequirements'
    requirementsType.displayName = requirementsType.identity
    requirementsType.source = `
defineType({
  arrival: field(objectOf({
    attributes: field('String').array(),
  })),
  departure: field(objectOf({
    attributes: field('String').array(),
  })),
})
`
    Endge.domain.addType(stringType)
    Endge.domain.addType(requirementsType)
    Endge.compiler.buildType(stringType)
    Endge.compiler.buildType(requirementsType)

    const composition = new RComposition()
    composition.id = 27
    composition.identity = 'requirements-preview'
    composition.name = 'Requirements preview'
    composition.source = `
defineComposition({
  props: defineProps({
    inlineRequirements: field('GroundHandlingQueryRequirements'),
    mockRequirements: field('GroundHandlingQueryRequirements'),
  }),
  previewProps: definePreviewProps({
    inlineRequirements: {
      arrival: { attributes: ['LegStatus'] },
    },
    mockRequirements: mock('groundhandling-query-requirements'),
  }),
  runtimes: {},
})
`

    const artifact = Endge.compiler.buildComposition(composition)

    expect(artifact.status).toBe('warning')
    expect(artifact.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: 'composition-preview-prop-type-mismatch',
        sourcePath: 'previewProps.inlineRequirements.departure',
      }),
      expect.objectContaining({
        code: 'composition-preview-mock-document-missing',
        sourcePath: 'previewProps.mockRequirements',
      }),
    ]))
    expect(artifact.dependencies).toContainEqual(expect.objectContaining({
      entityType: 'mock-data',
      identity: 'groundhandling-query-requirements',
      role: 'composition-preview:mockRequirements',
    }))
  })

  it('сообщает о транзитивных циклах зависимостей Composition во время компиляции', () => {
    const first = createNestedComposition('second')
    first.identity = 'first'
    first.name = 'First'
    const second = createNestedComposition('first')
    second.id = 2
    second.identity = 'second'
    second.name = 'Second'
    Endge.domain.addComposition(first)
    Endge.domain.addComposition(second)

    Endge.compiler.build({} as any)

    expect(Endge.program.getCompositionArtifact('first')?.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-reference-cycle' }),
    ]))
    expect(Endge.program.getCompositionArtifact('second')?.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'composition-reference-cycle' }),
    ]))
  })
})

function prepareCompilerContext(): void {
  prepareTestCompilerContext()
}

function createComposition(): RComposition {
  const composition = new RComposition()
  composition.id = 1
  composition.identity = 'schedule-page'
  composition.name = 'Schedule page'
  composition.source = `
defineComposition({
  runtimes: {
    query: query('schedule').withProps({}),
  },
  outputs: {
    query: output().fromRuntime('query'),
  },
})
`
  return composition
}

function createNestedComposition(identity: string): RComposition {
  const composition = new RComposition()
  composition.id = 1
  composition.identity = 'schedule-page'
  composition.name = 'Schedule page'
  composition.source = `
defineComposition({
  runtimes: {
    requests: composition('${identity}'),
  },
})
`
  return composition
}

function createNestedCompositionWithOutput(identity: string, output: string, storeTo = false): RComposition {
  const composition = createNestedComposition(identity)
  composition.source = `
defineComposition({
  ${storeTo
    ? `data: {
    db: store('groundhandling-db'),
  },`
    : ''}
  runtimes: {
    requests: composition('${identity}')${storeTo
      ? `
      .storeTo(data('db'), {
        'raw.rows': output('${output}'),
      })`
      : ''},
  },
  outputs: {
    rows: output().fromRuntime('requests').select('${output}'),
  },
})
`
  return composition
}
