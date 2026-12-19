export interface ModuleReference {
  identity: string
  /**
   * Exact SemVer of a legacy catalog version. For a shared module resource it is
   * the service identity of the delivered implementation (`artifact:<sha256>` or
   * `preset:<sha256>`), never a version chosen by a consumer.
   */
  version: string
  /** Export id of a shared module resource (`module:export`). */
  resource?: string
}

const identityPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Prefix of a renderer selection that points to a shared module resource: `@module:export`. */
export const MODULE_RESOURCE_SELECTION_PREFIX = '@'

const resourceReferencePattern = /^([a-z0-9]+(?:-[a-z0-9]+)*):([a-z0-9]+(?:-[a-z0-9]+)*)$/
const qualifiedEntityPattern = /^([a-z0-9]+(?:-[a-z0-9]+)*):([^:\s]+)$/

/** Parses `module:export` of a resource. */
export function parseModuleResourceReference(value: unknown): { module: string, export: string } | undefined {
  if (typeof value !== 'string' || value.length > 300) {
    return undefined
  }
  const match = resourceReferencePattern.exec(value)
  return match ? { module: match[1]!, export: match[2]! } : undefined
}

/** Parses a stable `module-identity:entity-identity` reference of a document. */
export function parseQualifiedReference(value: unknown): { module: string, entity: string } | undefined {
  if (typeof value !== 'string' || value.length > 300) {
    return undefined
  }
  const match = qualifiedEntityPattern.exec(value)
  return match ? { module: match[1]!, entity: match[2]! } : undefined
}

/** Reads a renderer selection created by `resource('module:export')` in withRenderers. */
export function parseModuleResourceSelection(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith(MODULE_RESOURCE_SELECTION_PREFIX)) {
    return undefined
  }
  const reference = value.slice(MODULE_RESOURCE_SELECTION_PREFIX.length)
  return parseModuleResourceReference(reference) ? reference : undefined
}

const deliveryVersionPattern = /^(?:artifact|preset):[0-9a-f]{64}$/

/** Checks the service identity of a shared module resource implementation. */
export function isModuleResourceReference(reference: ModuleReference): boolean {
  return !!reference.resource && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(reference.resource)
    && identityPattern.test(reference.identity) && deliveryVersionPattern.test(reference.version)
}

export interface ModuleRendererReference extends ModuleReference {
  rendererId: string
}

export interface ModuleTimelinePresetReference extends ModuleReference {
  name: string
}

export function isTimelinePresetName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && new TextEncoder().encode(value).length <= 128
}

export const ADAPTER_RENDERER_SELECTION = 'adapter:default'

export function isModuleRendererId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 128
}

export function parseModuleRendererSelection(value: unknown): { attachment: string, rendererId: string } | undefined {
  if (typeof value !== 'string' || value === ADAPTER_RENDERER_SELECTION || value.startsWith(MODULE_RESOURCE_SELECTION_PREFIX)) {
    return undefined
  }
  const [attachment, rendererId, extra] = value.split(':')
  return attachment && isModuleRendererId(rendererId) && extra === undefined ? { attachment, rendererId } : undefined
}

const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Z-]+(?:\.[0-9A-Z-]+)*))?(?:\+[0-9A-Z-]+(?:\.[0-9A-Z-]+)*)?$/i

export function isModuleReference(identity: string, version: string): boolean {
  if (identity.length > 128 || version.length > 128 || !identityPattern.test(identity)) {
    return false
  }
  const match = versionPattern.exec(version)
  return !!match && !match[1]?.split('.').some(part => /^0\d+$/.test(part))
}
