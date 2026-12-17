import type { ComponentSFCProgramPayload, ProgramArtifact } from '@/features/core/modules/program/domain/types/program.types'
import type { ComponentSFCRenderPort } from '@/features/core/modules/runtime/domain/component-sfc-render-port.types'
import type { RuntimeArtifactReader } from '@/features/core/modules/runtime/domain/runtime-host.types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compileComponentSFC } from '@/features/core/modules/compiler/services/component-sfc/component-sfc-compile'
import { EndgeUIJsonRenderer } from '@/features/core/modules/ui/adapters/json/EndgeUIJsonRenderer'
import { prepareTestCompilerContext, resetTestCompilerContext } from '@/test/helpers/compiler-context'

function makeCompiledArtifact(identity: string, source: string): ProgramArtifact<ComponentSFCProgramPayload> {
  const compiled = compileComponentSFC(source, { identity })
  expect(compiled.diagnostics.filter(item => item.severity === 'error')).toEqual([])
  return {
    ref: { entityType: 'component-sfc', id: identity, identity },
    sourceHash: `hash-${identity}`,
    compilerVersion: 'test',
    status: 'valid',
    diagnostics: [],
    dependencies: [],
    capabilities: ['compilable', 'renderable'],
    metadata: compiled.metadata,
    payload: {
      ir: compiled.ir!,
      contract: compiled.contract,
      dependencies: compiled.dependencies,
      runtimeDependencies: compiled.runtimeDependencies,
    } as ComponentSFCProgramPayload,
  }
}

describe('кеширование getArtifact в рамках одного прохода EndgeUIJsonRenderer', () => {
  beforeEach(prepareTestCompilerContext)
  afterEach(resetTestCompilerContext)

  it('читает artifact вложенного Component один раз за render pass и перечитывает на следующем проходе', () => {
    const childV1 = makeCompiledArtifact('cell-badge', `
      <script setup lang="ts">
      defineProps<{ label: string }>()
      </script>
      <template><Text>{{ label }}</Text></template>
    `)
    const childV2 = makeCompiledArtifact('cell-badge', `
      <script setup lang="ts">
      defineProps<{ label: string }>()
      </script>
      <template><Text>v2:{{ label }}</Text></template>
    `)
    const parent = makeCompiledArtifact('cell-list', `
      <script setup lang="ts">
      defineProps<{ items: Array<{ id: string, label: string }> }>()
      </script>
      <template>
        <Box v-for="item in items" :key="item.id">
          <Component is="cell-badge" :label="item.label" />
        </Box>
      </template>
    `)

    let currentChild = childV1
    const getArtifact = vi.fn((entityType: string, idOrIdentity: string | number) => {
      if (entityType === 'component-sfc' && idOrIdentity === 'cell-badge') {
        return currentChild
      }
      return null
    })
    const reader: RuntimeArtifactReader = {
      getArtifact: getArtifact as RuntimeArtifactReader['getArtifact'],
    }
    const host = {
      id: 'json-cache-host',
      entityIdentity: 'cell-list',
      readonly: true,
      styleArtifacts: [],
      runtimeScopeIds: [],
      runtimeState: null,
      getIr: () => parent.payload.ir,
      getArtifact: () => parent,
      getArtifactReader: () => reader,
      getEditSession: () => null,
    } as unknown as ComponentSFCRenderPort

    const items = Array.from({ length: 20 }, (_, index) => ({ id: String(index), label: `row-${index}` }))
    const options = { tableWindows: new Map(), tableRowLimit: 100 }

    const first = new EndgeUIJsonRenderer(host, options).render({ items })
    expect(first.snapshot.roots).toHaveLength(20)
    expect(getArtifact).toHaveBeenCalledTimes(1)

    currentChild = childV2
    const second = new EndgeUIJsonRenderer(host, options).render({ items })
    const secondText = (second.snapshot.roots[0]?.children[0]?.children[0]?.children ?? [])
      .map(node => node.text ?? '')
      .join('')
    expect(secondText).toBe('v2:row-0')
    expect(getArtifact).toHaveBeenCalledTimes(2)
  })
})
