import type { DiagnosticsProblemInput } from '@/features/core/modules/diagnostics/domain/types/diagnostics.types'
import type { DuplicateOptions } from '@/features/core/modules/domain/entities/REntity'

import type {
  RMockContentSource,
  RMockContentType,
} from '@/features/core/modules/mock/domain/types/mock-data.type'
import { Serialize } from '@endge/utils'
import { Expose } from 'class-transformer'
import { REntity } from '@/features/core/modules/domain/entities/REntity'

/**
 * Сохранённый source-first документ mock.
 */
export class RMock extends REntity {
  @Expose()
  override displayName: string = ''

  @Expose()
  override description: string | null = null

  @Expose()
  contentSource: RMockContentSource = 'document'

  @Expose()
  contentType: RMockContentType = 'application/json'

  @Expose()
  source: string = '{}'

  @Expose()
  codeRef: string | null = null

  /**
   * Источник передал документ без содержимого; его догружает Endge.mock перед чтением.
   */
  @Expose()
  contentDeferred: boolean = false

  /**
   * Создает доменную модель из portable plain source.
   */
  static fromPlain(json: any, storageMeta?: any): RMock {
    const mock = new RMock()
    mock.id = json?.id
    mock.identity = String(json?.identity ?? '').trim()
    mock.name = String(json?.name ?? json?.displayName ?? mock.identity)
    mock.displayName = String(json?.displayName ?? mock.name)
    mock.description = json?.description ?? null
    mock.contentSource = json?.contentSource === 'code-provider' ? 'code-provider' : 'document'
    mock.contentType = json?.contentType === 'text/plain' ? 'text/plain' : 'application/json'
    mock.source = typeof json?.source === 'string' ? json.source : '{}'
    mock.contentDeferred = json?.contentDeferred === true && mock.contentSource === 'document'
    mock.codeRef = String(json?.codeRef ?? '').trim() || null
    mock.folderId = json?.folderId ?? relationToId(json?.folder) ?? null
    mock.applyManagement(json)
    mock.applyEntityMeta(json)
    mock.active = json?.active !== false
    mock.deletedAt = json?.deletedAt ?? null
    mock.author = json?.author ?? null
    if (storageMeta) {
      mock.applyStorageMeta(storageMeta)
    }
    return mock
  }

  /**
   * Возвращает portable persisted representation.
   */
  toPlain(): Record<string, unknown> {
    return {
      id: this.id,
      identity: this.identity,
      name: this.name,
      displayName: this.displayName,
      description: this.description,
      contentSource: this.contentSource,
      contentType: this.contentType,
      source: this.source,
      codeRef: this.codeRef,
      ...(this.contentDeferred ? { contentDeferred: true } : {}),
      folderId: this.folderId ?? null,
      meta: this.meta ?? {},
      active: this.active !== false,
      managedBy: this.managedBy,
      managedById: this.managedById,
      deletedAt: this.deletedAt ?? null,
      author: this.author ?? null,
    }
  }

  /**
   * Возвращает validation problems mock-документа без mutable entity state.
   */
  override getDiagnosticProblems(): DiagnosticsProblemInput[] {
    const problems: DiagnosticsProblemInput[] = []
    if (!this.identity) {
      problems.push({ severity: 'warning', code: 'mock.identity.required', message: 'Mock.identity не задан' })
    }
    if (!this.displayName) {
      problems.push({ severity: 'warning', code: 'mock.display-name.required', message: 'Mock.displayName не задан' })
    }
    if (this.contentSource === 'code-provider') {
      if (!this.codeRef) {
        problems.push({ severity: 'warning', code: 'mock.code-ref.required', message: 'Mock.codeRef не задан для code-provider' })
      }
      return problems
    }
    if (this.contentType === 'application/json' && !this.contentDeferred) {
      try {
        JSON.parse(this.source)
      }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        problems.push({ severity: 'warning', code: 'mock.source.json-invalid', message: `Mock.source содержит некорректный JSON: ${message}`, sourcePath: 'source' })
      }
    }
    return problems
  }

  /**
   * Создает копию документа с новым identity.
   */
  override duplicate(options: DuplicateOptions): RMock {
    const plain = Serialize.toPlain(this) as Record<string, any>
    const name = (options.name ?? options.identity).trim() || options.identity
    plain.id = undefined
    plain.identity = options.identity
    plain.name = name
    plain.displayName = name
    plain.folderId = null
    return RMock.fromPlain(plain)
  }
}

function relationToId(value: any): string | number | null {
  if (value == null) {
    return null
  }
  if (typeof value === 'object') {
    return relationToId(value.id ?? value.value)
  }
  return value
}
