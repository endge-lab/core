import type { BundleDelivery, DeliveryModule, DeliveryReportEntry, DeliverySharedArtifact, DeliverySharedResource } from '../types/endge-bundle.types'
import type { EndgeLiveSharedModule } from '@/features/core/modules/domain/shared-modules/shared-modules'
import type { RComponentSFC_IR_Node } from '@/features/core/modules/domain/types/component/sfc/ir.types'
import type { ExecutionBundle } from '@/features/core/modules/program/domain/types/execution-bundle.types'
import type { ComponentSFCProgramPayload, ProgramArtifact } from '@/features/core/modules/program/domain/types/program.types'
import type { ModuleManifest } from '@/features/core/modules/runtime/module/module-artifact'
import type { ModuleReference } from '@/features/core/modules/runtime/module/module-reference'
import type { CompositionProgramPayload } from '@/features/core/modules/source/domain/types/composition-source.types'
import { isSharedResourceSelection } from '@/features/core/modules/configuration/domain/types/configuration.type'
import { readExecutionBundle } from '@/features/core/modules/program/tools/execution-bundle'
import { selectStartupBundle } from '@/features/core/modules/program/tools/startup-bundle'
import { moduleReferenceKey } from '@/features/core/modules/runtime/module/module-artifact'
import { isModuleReference, parseModuleResourceReference, parseModuleResourceSelection } from '@/features/core/modules/runtime/module/module-reference'
import { readTimelinePresetDefinitions } from '@/features/core/modules/runtime/module/timeline-preset-definition'
import { bundleObject } from './bundle-json'
import { validateDeliveryDocuments } from './delivery-domain'

export function selectDeliveryRenderers(bundle: ExecutionBundle): ExecutionBundle['context']['configuration']['defaultRenderers'] {
  const renderers = bundle.context.configuration.defaultRenderers
  if (!renderers) {
    return undefined
  }
  const tags = new Set<string>()
  const pending: ProgramArtifact[] = [...Object.values(bundle.artifacts)]
  while (pending.length > 0) {
    const artifact = pending.pop()!
    pending.push(...artifact.children ?? [])
    if (artifact.ref.entityType === 'component-sfc') {
      const payload = artifact.payload as ComponentSFCProgramPayload
      const nodes: RComponentSFC_IR_Node[] = [...payload.ir?.template.roots ?? []]
      while (nodes.length > 0) {
        const node = nodes.pop()!
        if (node.kind === 'element') {
          tags.add(node.tag)
          nodes.push(...node.children)
        }
      }
    }
  }
  return Object.fromEntries(Object.entries(renderers).filter(([tag]) => tags.has(tag)))
}

export function collectDeliveryModules(bundle: ExecutionBundle): ModuleReference[] {
  const references = new Map<string, ModuleReference>()
  const add = ({ identity, version }: ModuleReference) => {
    if (!isModuleReference(identity, version)) {
      throw new Error('[Bundle] Invalid module reference')
    }
    references.set(moduleReferenceKey({ identity, version }), { identity, version })
  }
  for (const reference of Object.values(bundle.context.configuration.defaultRenderers ?? {})) {
    if (!isSharedResourceSelection(reference)) {
      add(reference)
    }
  }
  for (const reference of bundle.context.configuration.timelinePresets ?? []) {
    if (!isSharedResourceSelection(reference)) {
      add(reference)
    }
  }
  for (const artifact of Object.values(bundle.artifacts)) {
    if (artifact.ref.entityType === 'composition') {
      for (const resource of (artifact.payload as unknown as CompositionProgramPayload).resources) {
        if (resource.kind === 'module') {
          add(resource)
        }
      }
    }
  }
  return [...references.values()]
}

function facetKey(facets: Readonly<Record<string, string>>): string {
  return JSON.stringify(Object.entries(facets).sort(([left], [right]) => left.localeCompare(right)))
}

export function readBundleDelivery(bundle: ExecutionBundle, input: unknown): BundleDelivery {
  const { variants, modules } = bundleObject(input, 'delivery')
  if (!Array.isArray(variants) || (modules !== undefined && !Array.isArray(modules))) {
    throw new Error('[Bundle] Invalid delivery')
  }
  const alternatives = variants.map(readExecutionBundle)
  const expected = new Set<string>()
  const keys = new Set<string>()
  for (const variant of [bundle, ...alternatives]) {
    validateDeliveryDocuments(variant)
    const key = facetKey(variant.context.facets ?? {})
    if (variant.exportScope !== 'startup-composition' || !variant.catalog.workspace?.startupCompositionIdentity
      || variant.catalog.workspace.identity !== bundle.catalog.workspace?.identity
      || variant.context.workspace !== variant.catalog.workspace.identity
      || variant.context.facets?.tenant !== bundle.context.facets?.tenant
      || Object.keys(variant.context.facets).sort().join('\n') !== Object.keys(bundle.context.facets).sort().join('\n')
      || keys.has(key)) {
      throw new Error('[Bundle] Invalid or duplicate delivery context')
    }
    const projected = selectStartupBundle(variant, variant.programId)
    if (Object.keys(projected.artifacts).length !== Object.keys(variant.artifacts).length
      || Object.keys(projected.catalog.documents).length !== Object.keys(variant.catalog.documents).length
      || Object.keys(variant.catalog.folders).length !== 0) {
      throw new Error('[Bundle] Unreachable documents or artifacts in delivery')
    }
    keys.add(key)
    for (const reference of collectDeliveryModules(variant)) {
      expected.add(moduleReferenceKey(reference))
    }
  }
  const shared = readDeliverySharedResources(input, [bundle, ...alternatives])
  if (!modules) {
    return { variants: alternatives, ...shared }
  }
  const assets: DeliveryModule[] = modules.map((entry) => {
    const { manifest, js, css, timelinePresets } = bundleObject(entry, 'delivery module')
    const descriptor = bundleObject(manifest, 'module manifest')
    const { identity, version, formatVersion, hostApi } = descriptor
    if (typeof identity !== 'string' || typeof version !== 'string'
      || !isModuleReference(identity, version) || (formatVersion !== 1 && formatVersion !== 2) || hostApi !== 1
      || (descriptor.moduleCode !== undefined && typeof descriptor.moduleCode !== 'boolean')
      || (js !== undefined && (typeof js !== 'string' || !js))
      || (css !== undefined && (typeof css !== 'string' || !js))
      || (formatVersion === 1 && (!js || timelinePresets !== undefined || descriptor.moduleCode === true))
      || (formatVersion === 2 && Boolean(js) !== (descriptor.moduleCode === true))
      || !expected.delete(moduleReferenceKey({ identity, version }))) {
      throw new Error('[Bundle] Invalid, duplicate or unrelated delivery module')
    }
    const moduleManifest = descriptor as unknown as ModuleManifest
    const definitions = formatVersion === 2 ? readTimelinePresetDefinitions(timelinePresets, moduleManifest) : undefined
    return {
      manifest: moduleManifest,
      ...(js === undefined ? {} : { js }),
      ...(css === undefined ? {} : { css }),
      ...(definitions === undefined ? {} : { timelinePresets: definitions }),
    }
  })
  if (expected.size) {
    throw new Error(`[Bundle] Missing delivery modules: ${[...expected].join(', ')}`)
  }
  return { variants: alternatives, modules: assets, ...shared }
}

// Validates embedded shared resources: exactly the reachable resources of all
// variants, each code artifact once, no unrelated entries.
function readDeliverySharedResources(input: unknown, variants: readonly ExecutionBundle[]): Pick<BundleDelivery, 'sharedResources' | 'sharedArtifacts' | 'report'> {
  const { sharedResources, sharedArtifacts, report } = bundleObject(input, 'delivery')
  const expected = new Set(variants.flatMap(variant => collectDeliverySharedResources(variant).map(use => use.reference)))
  if (sharedResources === undefined && sharedArtifacts === undefined) {
    if (expected.size) {
      throw new Error(`[Bundle] Missing shared module resources: ${[...expected].join(', ')}`)
    }
    return report === undefined ? {} : { report: report as DeliveryReportEntry[] }
  }
  if (!Array.isArray(sharedResources) || !Array.isArray(sharedArtifacts) || (report !== undefined && !Array.isArray(report))) {
    throw new Error('[Bundle] Invalid shared module delivery')
  }
  const artifacts = new Map<string, DeliverySharedArtifact>()
  for (const entry of sharedArtifacts) {
    const { sha256, js, css } = bundleObject(entry, 'shared artifact')
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || typeof js !== 'string' || !js
      || (css !== undefined && typeof css !== 'string') || artifacts.has(sha256)) {
      throw new Error('[Bundle] Invalid or duplicate shared artifact')
    }
    artifacts.set(sha256, { sha256, js, ...(css === undefined ? {} : { css }) })
  }
  const used = new Set<string>()
  const resources = sharedResources.map((entry) => {
    const value = bundleObject(entry, 'shared resource')
    const { reference, kind, contract, label, entrypoint, definition, artifact } = value
    if (typeof reference !== 'string' || !parseModuleResourceReference(reference) || !expected.delete(reference)
      || (kind !== 'renderer' && kind !== 'timeline-preset') || typeof contract !== 'string' || typeof label !== 'string'
      || (artifact !== undefined && (typeof artifact !== 'string' || !artifacts.has(artifact) || typeof entrypoint !== 'string'))
      || (artifact === undefined && (kind !== 'timeline-preset' || !definition || typeof definition !== 'object'))) {
      throw new Error('[Bundle] Invalid, duplicate or unrelated shared module resource')
    }
    if (typeof artifact === 'string') {
      used.add(artifact)
    }
    return value as unknown as DeliverySharedResource
  })
  if (expected.size) {
    throw new Error(`[Bundle] Missing shared module resources: ${[...expected].join(', ')}`)
  }
  if (used.size !== artifacts.size) {
    throw new Error('[Bundle] Unrelated shared artifact in delivery')
  }
  return { sharedResources: resources, sharedArtifacts: [...artifacts.values()], ...(report === undefined ? {} : { report: report as DeliveryReportEntry[] }) }
}

/**
 * Shared module state reconstructed from an autonomous bundle: only embedded
 * resources with inline code. The bundle never calls the live module.
 */
export function deliverySharedModules(delivery: BundleDelivery | undefined): EndgeLiveSharedModule[] {
  const modules = new Map<string, EndgeLiveSharedModule>()
  const artifacts = new Map(delivery?.sharedArtifacts?.map(artifact => [artifact.sha256, artifact]))
  for (const resource of delivery?.sharedResources ?? []) {
    const parsed = parseModuleResourceReference(resource.reference)!
    let module = modules.get(parsed.module)
    if (!module) {
      module = { identity: parsed.module, name: parsed.module, archived: false, commit: null, folders: [], documents: {}, resources: [] }
      modules.set(parsed.module, module)
    }
    const code = resource.artifact ? artifacts.get(resource.artifact) : undefined
    module.resources.push({
      id: parsed.export,
      reference: resource.reference,
      kind: resource.kind,
      contract: resource.contract,
      label: resource.label,
      entrypoint: resource.entrypoint ?? null,
      definition: resource.definition ?? null,
      artifact: code ? { id: code.sha256, sha256: code.sha256, hasCss: !!code.css, js: '', code: { js: code.js, css: code.css } } : null,
    })
  }
  return [...modules.values()]
}

export function selectDeliveryProgram(bundle: ExecutionBundle, delivery: BundleDelivery, facets: Readonly<Record<string, string>>): ExecutionBundle {
  const selected = [bundle, ...delivery.variants].find(variant => facetKey(variant.context.facets ?? {}) === facetKey(facets))
  if (!selected) {
    throw new Error('[Bundle] No program for the requested facet selections')
  }
  return selected
}

// Why a shared resource is part of an execution bundle.
export interface DeliverySharedResourceUse {
  reference: string
  reason: string
}

/**
 * Shared module resources reachable from the selected program: workspace UI
 * defaults for tags rendered by the program, named Composition resources and
 * renderers assigned with withRenderers. Connected but unused modules,
 * unselected contextSwitch branches and editor-only data are never included.
 */
export function collectDeliverySharedResources(bundle: ExecutionBundle): DeliverySharedResourceUse[] {
  const uses = new Map<string, DeliverySharedResourceUse>()
  const add = (reference: string, reason: string): void => {
    if (!uses.has(reference)) {
      uses.set(reference, { reference, reason })
    }
  }
  for (const [tag, reference] of Object.entries(bundle.context.configuration.defaultRenderers ?? {})) {
    if (isSharedResourceSelection(reference)) {
      add(reference.resource, `workspace UI default renderer ${tag}`)
    }
  }
  for (const reference of bundle.context.configuration.timelinePresets ?? []) {
    if (isSharedResourceSelection(reference)) {
      add(reference.resource, `workspace TimelineChart preset ${reference.name}`)
    }
  }
  for (const artifact of Object.values(bundle.artifacts)) {
    if (artifact.ref.entityType !== 'composition') {
      continue
    }
    const payload = artifact.payload as unknown as CompositionProgramPayload
    const owner = String(artifact.ref.identity ?? artifact.ref.id)
    for (const resource of payload.resources) {
      if (resource.kind === 'module-resource') {
        add(resource.reference, `composition ${owner} resource ${resource.path}`)
      }
    }
    for (const runtime of payload.runtimes) {
      for (const [tag, selection] of Object.entries(runtime.renderers ?? {})) {
        const reference = parseModuleResourceSelection(selection)
        if (reference) {
          add(reference, `composition ${owner} runtime ${runtime.name} withRenderers ${tag}`)
        }
      }
    }
  }
  return [...uses.values()]
}

/**
 * Embeds the shared module resources reachable from the delivery variants.
 * Each indivisible code artifact is fetched and stored once, even when it
 * implements several resources. The report explains every included item.
 */
export async function assembleSharedDelivery(
  variants: readonly ExecutionBundle[],
  registry: { resource: (reference: string) => { module: EndgeLiveSharedModule, resource: EndgeLiveSharedModule['resources'][number] } | undefined },
  readArtifactFile: (module: string, artifact: { id: string, sha256: string }, file: 'module.js' | 'module.css') => Promise<string>,
): Promise<Pick<BundleDelivery, 'sharedResources' | 'sharedArtifacts' | 'report'>> {
  const uses = new Map<string, DeliverySharedResourceUse>()
  for (const variant of variants) {
    for (const use of collectDeliverySharedResources(variant)) {
      if (!uses.has(use.reference)) {
        uses.set(use.reference, use)
      }
    }
  }
  const report: DeliveryReportEntry[] = []
  for (const variant of variants) {
    for (const document of Object.values(variant.catalog?.documents ?? {})) {
      const identity = String((document as { identity?: unknown }).identity ?? '')
      if (parseModuleResourceReference(identity) || /^[a-z0-9]+(?:-[a-z0-9]+)*:/.test(identity)) {
        report.push({ item: identity, kind: 'module', reason: `reachable module document in context ${JSON.stringify(variant.context.facets ?? {})}` })
      }
    }
  }
  const sharedResources: DeliverySharedResource[] = []
  const sharedArtifacts = new Map<string, DeliverySharedArtifact>()
  for (const use of uses.values()) {
    const found = registry.resource(use.reference)
    if (!found) {
      throw new Error(`[Bundle] Shared module resource "${use.reference}" is unavailable`)
    }
    const { module, resource } = found
    const artifact = resource.artifact
    sharedResources.push({
      reference: use.reference,
      kind: resource.kind,
      contract: resource.contract,
      label: resource.label,
      ...(resource.entrypoint ? { entrypoint: resource.entrypoint } : {}),
      ...(resource.definition ? { definition: resource.definition } : {}),
      ...(artifact ? { artifact: artifact.sha256 } : {}),
    })
    report.push({ item: use.reference, kind: 'resource', reason: use.reason })
    if (artifact && !sharedArtifacts.has(artifact.sha256)) {
      const [js, css] = await Promise.all([
        artifact.code?.js ?? readArtifactFile(module.identity, artifact, 'module.js'),
        artifact.hasCss ? artifact.code?.css ?? readArtifactFile(module.identity, artifact, 'module.css') : undefined,
      ])
      sharedArtifacts.set(artifact.sha256, { sha256: artifact.sha256, js, ...(css ? { css } : {}) })
      report.push({ item: `artifact:${artifact.sha256}`, kind: 'artifact', reason: `implements ${use.reference}` })
    }
    else if (artifact) {
      report.push({ item: `artifact:${artifact.sha256}`, kind: 'artifact', reason: `also implements ${use.reference} (stored once)` })
    }
  }
  if (sharedResources.length) {
    return { sharedResources, sharedArtifacts: [...sharedArtifacts.values()], report }
  }
  // Без общих ресурсов контейнер остаётся прежним; отчёт о документах модулей добавляется только при их наличии.
  return report.length ? { report } : {}
}
