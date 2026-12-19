import type { InspectionRecording } from '@/features/core/modules/inspection/types/inspection.types'
import type { ExecutionBundle } from '@/features/core/modules/program/domain/types/execution-bundle.types'
import type { ModuleManifest } from '@/features/core/modules/runtime/module/module-artifact'
import type { TimelinePresetDefinition } from '@/features/core/modules/runtime/module/timeline-preset-definition'

export type DeliveryFacetSelection = Readonly<Record<string, { mode: 'one', identity: string } | { mode: 'all' }>>

export interface DeliveryModule {
  manifest: ModuleManifest
  js?: string
  timelinePresets?: TimelinePresetDefinition[]
  css?: string
}

// Exported shared module resource embedded into an autonomous bundle.
export interface DeliverySharedResource {
  reference: string
  kind: 'renderer' | 'timeline-preset'
  contract: string
  label: string
  entrypoint?: string
  definition?: Record<string, unknown>
  artifact?: string
}

// Indivisible code artifact (by SHA-256 of its ZIP); stored once per bundle.
export interface DeliverySharedArtifact {
  sha256: string
  js: string
  css?: string
}

// Why an item is part of the delivery.
export interface DeliveryReportEntry {
  item: string
  kind: 'module' | 'resource' | 'artifact'
  reason: string
}

export interface BundleDelivery {
  variants: ExecutionBundle[]
  modules?: DeliveryModule[]
  sharedResources?: DeliverySharedResource[]
  sharedArtifacts?: DeliverySharedArtifact[]
  report?: DeliveryReportEntry[]
}

// Один контракт для сборки, записи и продолжения записи; codec не владеет состоянием.
export interface EndgeBundle {
  format: 'endge-bundle'
  version: 1 | 2
  bundle?: ExecutionBundle
  inspection?: InspectionRecording
  delivery?: BundleDelivery
}

export type EndgeBundleFileFormat = 'gzip' | 'json'
export type BundleJsonValue = null | boolean | number | string | BundleJsonValue[] | { [key: string]: BundleJsonValue }
