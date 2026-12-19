import type { ModuleReference } from './module-reference'
import type { CompositionRuntimeDescriptor, CompositionScopeDescriptor } from '@/features/core/modules/source/domain/types/composition-source.types'

import { Endge } from '@/features/core/kernel/endge'
import { sharedResourceReference } from '@/features/core/modules/domain/shared-modules/shared-modules'
import { parseModuleResourceSelection } from './module-reference'

/**
 * Resolves `module:export` to the implementation delivered with the current
 * domain: the published commit of a connected module in live mode or the
 * embedded copy of an autonomous bundle. Connecting a module never calls this;
 * only an explicit resource reference in a scope does.
 */
export async function resolveSharedResourceReference(reference: string): Promise<ModuleReference> {
  const found = Endge.domain.sharedModules.resource(reference)
  if (!found) {
    throw new Error(`Shared module resource "${reference}" is unavailable. Connect the module to the workspace and publish the export.`)
  }
  return sharedResourceReference(found.module.identity, found.resource)
}

// Shared renderer resources assigned with withRenderers to component runtimes of one scope.
export function scopeRendererResources(
  descriptor: Pick<CompositionScopeDescriptor, 'path'>,
  payload: { runtimes: ReadonlyArray<Pick<CompositionRuntimeDescriptor, 'scopePath' | 'renderers'>> },
): string[] {
  const references = new Set<string>()
  for (const runtime of payload.runtimes) {
    if (runtime.scopePath !== descriptor.path) {
      continue
    }
    for (const value of Object.values(runtime.renderers ?? {})) {
      const reference = parseModuleResourceSelection(value)
      if (reference) {
        references.add(reference)
      }
    }
  }
  return [...references]
}
