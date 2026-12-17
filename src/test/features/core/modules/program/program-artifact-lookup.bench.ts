import { bench, describe } from 'vitest'
import { Endge } from '@/features/core/kernel/endge'
import { RComponentSFC } from '@/features/core/modules/domain/entities/RComponentSFC'
import { EndgeProgram_Module } from '@/features/core/modules/program/EndgeProgram_Module'
import { prepareTestCompilerContext, resetTestCompilerContext } from '@/test/helpers/compiler-context'

describe('program getArtifact lookup with shared diamond dependencies', () => {
  let installedProgram: EndgeProgram_Module | null = null
  const cellIdentities = Array.from({ length: 12 }, (_, index) => `bench-cell-${index}`)

  const setup = () => {
    prepareTestCompilerContext()

    const leafBadge = Object.assign(new RComponentSFC(), {
      id: 7100,
      identity: 'bench-leaf-badge',
      name: 'BenchLeafBadge',
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: `
        <script setup lang="ts">
        defineProps<{ code: string }>()
        </script>
        <template><Text>{{ code }}</Text></template>
      `,
    })
    const midLeft = Object.assign(new RComponentSFC(), {
      id: 7101,
      identity: 'bench-mid-left',
      name: 'BenchMidLeft',
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: `
        <script setup lang="ts">
        defineProps<{ code: string }>()
        </script>
        <template>
          <Box>
            <Component is="bench-leaf-badge" :code="code" />
          </Box>
        </template>
      `,
    })
    const midRight = Object.assign(new RComponentSFC(), {
      id: 7102,
      identity: 'bench-mid-right',
      name: 'BenchMidRight',
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: `
        <script setup lang="ts">
        defineProps<{ code: string }>()
        </script>
        <template>
          <Box>
            <Component is="bench-leaf-badge" :code="code" />
          </Box>
        </template>
      `,
    })
    Endge.domain.addComponentSFC(leafBadge)
    Endge.domain.addComponentSFC(midLeft)
    Endge.domain.addComponentSFC(midRight)

    for (const [index, identity] of cellIdentities.entries()) {
      const cell = Object.assign(new RComponentSFC(), {
        id: 7200 + index,
        identity,
        name: `BenchCell${index}`,
        updatedAt: '2026-01-01T00:00:00.000Z',
        source: `
          <script setup lang="ts">
          defineProps<{ code: string }>()
          </script>
          <template>
            <Box>
              <Component is="bench-mid-left" :code="code" />
              <Component is="bench-mid-right" :code="code" />
              <Component is="bench-leaf-badge" :code="code" />
            </Box>
          </template>
        `,
      })
      Endge.domain.addComponentSFC(cell)
    }

    Endge.compiler.build({} as any)
    const bundle = Endge.program.exportBundle()
    installedProgram = new EndgeProgram_Module()
    installedProgram.installBundle(installedProgram.prepareInstall(bundle))
  }

  const teardown = () => {
    installedProgram = null
    resetTestCompilerContext()
  }

  bench('compiled Endge.program: 300 nested component lookups (live freshness checks)', () => {
    for (let iteration = 0; iteration < 25; iteration += 1) {
      for (const identity of cellIdentities) {
        Endge.program.getArtifact('component-sfc', identity)
      }
    }
  }, { time: 500, warmupTime: 100, setup, teardown })

  bench('installed ExecutionBundle: 300 nested component lookups (immutable fast-path)', () => {
    for (let iteration = 0; iteration < 25; iteration += 1) {
      for (const identity of cellIdentities) {
        installedProgram!.getArtifact('component-sfc', identity)
      }
    }
  }, { time: 500, warmupTime: 100, setup, teardown })
})
