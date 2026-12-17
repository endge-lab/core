import type { ProgramArtifact } from '@/features/core/modules/program/domain/types/program.types'

import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_ENDGE_CONFIGURATION } from '@/features/core/modules/configuration/domain/endge-configuration'
import { EndgeProgram_Module } from '@/features/core/modules/program/EndgeProgram_Module'

describe('проверка Program в Endge', () => {
  it('хранит и разрешает артефакты по ID и identity', () => {
    const program = new EndgeProgram_Module()
    const artifact = makeArtifact('action', 10, 'save-order')

    program.beginCompile('test')
    program.addArtifact(artifact)

    expect(program.getArtifact('action', 10)).toBe(artifact)
    expect(program.getArtifact('action', 'save-order')).toBe(artifact)
  })

  it('clear удаляет артефакты и сбрасывает status', () => {
    const program = new EndgeProgram_Module()
    program.beginCompile('test')
    program.addArtifact(makeArtifact('query', 'q1', 'query-one', 'error'))

    expect(program.status).toBe('error')

    program.clear()

    expect(program.status).toBe('valid')
    expect(program.getArtifact('query', 'q1')).toBeNull()
    expect(program.snapshot().total).toBe(0)
  })

  it('группирует диагностику в snapshots', () => {
    const program = new EndgeProgram_Module()
    program.beginCompile('test')
    program.addArtifact(makeArtifact('action', 'a1', 'action-one', 'warning'))
    program.addArtifact(makeArtifact('query', 'q1', 'query-one'))

    const snapshot = program.snapshot()

    expect(snapshot.total).toBe(2)
    expect(snapshot.byStatus.warning).toBe(1)
    expect(snapshot.byEntityType.action).toBe(1)
    expect(snapshot.diagnostics).toHaveLength(1)
  })

  it('хранит реестр тегов компонентов только для активного цикла компиляции', () => {
    const program = new EndgeProgram_Module()
    program.beginCompile('test')
    program.setComponentTags([
      { tag: 'Tail', identity: 'aircraft-tail' },
      { tag: 'Module.SomeTag', identity: 'aircraft-type' },
    ])

    expect(program.resolveComponentTag('Tail')).toBe('aircraft-tail')
    expect(program.getComponentTags()).toEqual([
      { tag: 'Tail', identity: 'aircraft-tail' },
      { tag: 'Module.SomeTag', identity: 'aircraft-type' },
    ])

    program.clear()
    expect(program.resolveComponentTag('Tail')).toBeNull()
  })

  it('проверяет общие узлы diamond-графа зависимостей не более одного раза за вызов getArtifact', () => {
    const program = new EndgeProgram_Module()
    program.beginCompile('test')

    const leafFresh = vi.fn(() => true)
    const sharedFresh = vi.fn(() => true)
    const branchAFresh = vi.fn(() => true)
    const branchBFresh = vi.fn(() => true)
    const rootFresh = vi.fn(() => true)

    const leaf = makeArtifact('type', 'leaf', 'leaf')
    const shared = {
      ...makeArtifact('type', 'shared', 'shared'),
      dependencies: [{ entityType: 'type', id: 'leaf', identity: 'leaf', role: 'field' }],
    }
    const branchA = {
      ...makeArtifact('component-sfc', 'branch-a', 'branch-a'),
      dependencies: [{ entityType: 'type', id: 'shared', identity: 'shared', role: 'prop' }],
    }
    const branchB = {
      ...makeArtifact('component-sfc', 'branch-b', 'branch-b'),
      dependencies: [{ entityType: 'type', id: 'shared', identity: 'shared', role: 'prop' }],
    }
    const root = {
      ...makeArtifact('component-sfc', 'root', 'root'),
      dependencies: [
        { entityType: 'component-sfc', id: 'branch-a', identity: 'branch-a', role: 'component' },
        { entityType: 'component-sfc', id: 'branch-b', identity: 'branch-b', role: 'component' },
        { entityType: 'type', id: 'shared', identity: 'shared', role: 'prop' },
      ],
    }

    program.addArtifact(leaf, leafFresh)
    program.addArtifact(shared, sharedFresh)
    program.addArtifact(branchA, branchAFresh)
    program.addArtifact(branchB, branchBFresh)
    program.addArtifact(root, rootFresh)

    expect(program.getArtifact('component-sfc', 'root')).toBe(root)
    expect(rootFresh).toHaveBeenCalledTimes(1)
    expect(branchAFresh).toHaveBeenCalledTimes(1)
    expect(branchBFresh).toHaveBeenCalledTimes(1)
    expect(sharedFresh).toHaveBeenCalledTimes(1)
    expect(leafFresh).toHaveBeenCalledTimes(1)
  })

  it('пропускает рекурсивный обход зависимостей в установленном immutable bundle и возвращает проверки после addArtifact', () => {
    const sourceProgram = new EndgeProgram_Module()
    sourceProgram.beginCompile('test')
    const dep = {
      ...makeArtifact('type', 'dep', 'dep'),
      payload: { type: 'type', sourceVersion: 1, definition: null },
    }
    const root = {
      ...makeArtifact('component-sfc', 'root', 'root'),
      dependencies: [{ entityType: 'type', id: 'dep', identity: 'dep', role: 'prop' }],
      payload: {
        ir: {
          version: 2,
          script: { props: [], locals: [], portCalls: [] },
          template: { roots: [] },
        },
        contract: {},
        dependencies: {},
        runtimeDependencies: {},
      },
    }
    sourceProgram.addArtifact(dep)
    sourceProgram.addArtifact(root)
    sourceProgram.completeCompile(
      { folders: {}, documents: {} },
      {
        workspace: 'ws',
        user: null,
        locale: 'ru',
        theme: 'light',
        timezone: 'UTC',
        facets: {},
        configuration: DEFAULT_ENDGE_CONFIGURATION,
      },
    )
    const bundle = sourceProgram.exportBundle()

    const installed = new EndgeProgram_Module()
    installed.installBundle(installed.prepareInstall(bundle))
    const keySpy = vi.spyOn(installed as any, '_keyFor')

    const resolved = installed.getArtifact('component-sfc', 'root')
    expect(resolved?.ref.identity).toBe('root')
    // В immutable bundle fast-path разрешает корневой артефакт без рекурсивного обхода зависимостей.
    expect(keySpy).toHaveBeenCalledTimes(1)

    // После addArtifact проверки свежести снова активны.
    let fresh = true
    installed.addArtifact(makeArtifact('type', 'dep', 'dep'), () => fresh)
    fresh = false
    expect(installed.getArtifact('component-sfc', 'root')?.status).toBe('error')
  })

  it('обнаруживает stale-зависимость даже при циклическом графе зависимостей', () => {
    const program = new EndgeProgram_Module()
    program.beginCompile('test')

    let leafFresh = true
    const leaf = makeArtifact('type', 'leaf', 'leaf')
    const nodeC = {
      ...makeArtifact('component-sfc', 'node-c', 'node-c'),
      dependencies: [{ entityType: 'component-sfc', id: 'node-b', identity: 'node-b', role: 'component' }],
    }
    const nodeB = {
      ...makeArtifact('component-sfc', 'node-b', 'node-b'),
      dependencies: [
        { entityType: 'component-sfc', id: 'node-c', identity: 'node-c', role: 'component' },
        { entityType: 'type', id: 'leaf', identity: 'leaf', role: 'prop' },
      ],
    }
    const nodeA = {
      ...makeArtifact('component-sfc', 'node-a', 'node-a'),
      dependencies: [
        { entityType: 'component-sfc', id: 'node-b', identity: 'node-b', role: 'component' },
        { entityType: 'component-sfc', id: 'node-c', identity: 'node-c', role: 'component' },
      ],
    }

    program.addArtifact(leaf, () => leafFresh)
    program.addArtifact(nodeC, () => true)
    program.addArtifact(nodeB, () => true)
    program.addArtifact(nodeA, () => true)

    leafFresh = false
    expect(program.getArtifact('component-sfc', 'node-a')?.status).toBe('error')
    expect(program.getArtifact('component-sfc', 'node-c')?.status).toBe('error')
  })
})

function makeArtifact(
  entityType: ProgramArtifact['ref']['entityType'],
  id: string | number,
  identity: string,
  status: ProgramArtifact['status'] = 'valid',
): ProgramArtifact {
  return {
    ref: { entityType, id, identity },
    sourceHash: 'hash',
    compilerVersion: 'test',
    status,
    diagnostics: status === 'valid'
      ? []
      : [{
          severity: status === 'error' ? 'error' : 'warning',
          code: 'test',
          message: 'Test diagnostic',
        }],
    dependencies: [],
    capabilities: ['compilable'],
    metadata: { self: {}, nodes: [] },
    payload: {},
  }
}
