import type { ProgramArtifact, ProgramDependency } from '../domain/types/program.types'
import type { CompositionProgramPayload } from '@/features/core/modules/source/domain/types/composition-source.types'
import type { EndgeDataMode } from '@/features/core/modules/workspace/domain/workspace.types'

export interface CompositionMockUsage {
  // Дерево исполняется в mock хотя бы на одном узле либо явно требует Mock-данные.
  required: boolean
  // Mock-документы, которые читают исполняемые узлы дерева.
  identities: string[]
}

export const COMPOSITION_PREVIEW_ROLE = 'composition-preview:'

/**
 * Определяет, нужны ли дереву Composition Mock-данные, и какие документы оно читает.
 * Решение одно на всё дерево: contextual Store может принадлежать другой ветке,
 * поэтому отбор документов по отдельным веткам ненадёжен.
 *
 * `forcedMode` повторяет приоритет Simulation: он заменяет режимы всех узлов.
 */
export function collectCompositionMocks(
  root: ProgramArtifact,
  inheritedMode: EndgeDataMode,
  resolve: (dependency: ProgramDependency) => ProgramArtifact | null | undefined,
  forcedMode?: EndgeDataMode | null,
): CompositionMockUsage {
  const identities = new Set<string>()
  const visited = new Set<string>()
  const pending: Array<[ProgramArtifact, EndgeDataMode]> = [[root, forcedMode ?? inheritedMode]]
  let required = false
  while (pending.length > 0) {
    const [artifact, parentMode] = pending.pop()!
    let mode = parentMode
    if (artifact.ref.entityType === 'composition') {
      const { dataMode, includeMocks } = artifact.payload as CompositionProgramPayload
      mode = forcedMode ?? dataMode ?? parentMode
      required ||= mode === 'mock' || includeMocks === true
    }
    const key = `${artifact.ref.entityType}:${artifact.ref.id}:${mode}`
    if (visited.has(key)) {
      continue
    }
    visited.add(key)
    const owned: ProgramArtifact[] = [artifact]
    while (owned.length > 0) {
      const current = owned.pop()!
      owned.push(...current.children ?? [])
      for (const dependency of current.dependencies) {
        if (dependency.validationOnly || dependency.role?.startsWith(COMPOSITION_PREVIEW_ROLE)) {
          continue
        }
        if (dependency.entityType === 'mock' || dependency.entityType === 'mock-data') {
          identities.add(String(dependency.identity ?? dependency.id))
          continue
        }
        const target = resolve(dependency)
        if (target) {
          pending.push([target, mode])
        }
      }
    }
  }
  return { required, identities: [...identities] }
}
