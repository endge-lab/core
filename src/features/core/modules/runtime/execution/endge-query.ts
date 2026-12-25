import type { RQuery } from '@/features/core/modules/domain/entities/RQuery'

import type { QueryProgramPayload } from '@/features/core/modules/program/domain/types/program.types'
import type { GraphQLResponseError } from '@/features/core/modules/runtime/domain/graphql-query-error'
import type { QueryCachePolicy } from '@/features/core/modules/runtime/domain/query-cache.types'
import type { QueryExecutionContext, QueryExecutionObserver } from '@/features/core/modules/runtime/domain/query-execution.types'

import type { RuntimeParentRef } from '@/features/core/modules/runtime/domain/runtime-execute.type'
import type { QueryRuntimeHost } from '@/features/core/modules/runtime/hosts/QueryRuntimeHost'
import { Endge } from '@/features/core/kernel/endge'
import { QueryExecutor_Adapter } from '@/features/core/modules/runtime/adapters/QueryExecutor_Adapter'
import { formatGraphQLResponseErrors } from '@/features/core/modules/runtime/domain/graphql-query-error'
import { normalizeQueryCachePolicy } from '@/features/core/modules/runtime/domain/query-cache.types'
import { QueryResponseCacheService } from '@/features/core/modules/runtime/services/query-cache/QueryResponseCacheService'

/**
 * Модуль выполнения доменных query: custom executor, mock data и REST.
 */
export class EndgeQuery {
  private readonly _executor: QueryExecutor_Adapter
  // Runtime-owned кэш HTTP-ответов REST GET; политику выбирает место запуска Query.
  public readonly responseCache: QueryResponseCacheService

  /**
   * Создаёт query module с явным transport adapter.
   */
  public constructor(
    executor?: QueryExecutor_Adapter,
    responseCache: QueryResponseCacheService = createQueryResponseCache(),
  ) {
    this.responseCache = responseCache
    this._executor = executor ?? createQueryExecutor(responseCache)
  }

  /**
   * Выполняет query через compiled artifact и сохраняет результат в Raph.
   * observer видит итоговый HTTP-запрос и ответ (например, для панели запуска в IDE).
   * options.cache — политика кэша HTTP-ответа этого запуска (только REST GET), тот же механизм,
   * что `.cache(...)` Query-ноды Composition.
   */
  async run(
    query: RQuery,
    params: Record<string, unknown> = {},
    parent?: RuntimeParentRef | null,
    options: {
      observer?: QueryExecutionObserver
      signal?: AbortSignal
      artifactReader?: import('../domain/runtime-host.types').RuntimeArtifactReader
      cache?: QueryCachePolicy
    } = {},
  ): Promise<any> {
    const cache = options.cache ? normalizeQueryCachePolicy(options.cache) : undefined
    const idOrIdentity = query.id ?? query.identity
    const artifact = idOrIdentity != null
      ? options.artifactReader?.getArtifact<QueryProgramPayload>('query', idOrIdentity) ?? Endge.program.getQueryArtifact(idOrIdentity)
      : null
    if (!artifact) {
      throw new Error(`Query artifact is missing for "${query.identity ?? query.name ?? query.id}". Compile domain before running query.`)
    }
    if (artifact.status === 'error') {
      throw new Error(`Query artifact has compile errors for "${query.identity ?? query.name ?? query.id}".`)
    }

    // Файлы живут только в вызове run, не в meta, Raph, снимках или кеше.
    const props = { ...params }
    const files: Record<string, unknown> = {}
    for (const prop of artifact.payload.props) {
      if (prop.file) {
        files[prop.key] = props[prop.key]
        delete props[prop.key]
      }
    }
    const host = Endge.runtime.execute(query, {
      parent,
      artifactReader: options.artifactReader,
      persistence: 'disabled',
      meta: { props },
    }) as QueryRuntimeHost | null
    if (!host) {
      throw new Error(`Query runtime cannot be created for "${query.identity}".`)
    }

    try {
      return await host.run(Object.keys(files).length ? files : undefined, { observer: options.observer, signal: options.signal, cache })
    }
    finally {
      await Endge.runtime.destroyRuntimeTreeAsync(host.id)
    }
  }

  /**
   * Выполняет artifact для QueryRuntimeHost без преждевременной записи stores.
   */
  public executeArtifact(input: {
    payload: QueryProgramPayload
    props: Record<string, unknown>
    signal?: AbortSignal
    onGraphQLErrors?: QueryExecutionContext['onGraphQLErrors']
    observer?: QueryExecutionObserver
    cache?: QueryCachePolicy
  }): Promise<any> {
    return this._executor.execute({
      payload: input.payload,
      vars: input.props,
      signal: input.signal,
      onGraphQLErrors: input.onGraphQLErrors,
      onRequest: input.observer?.onRequest,
      onResponse: input.observer?.onResponse,
      onCache: input.observer?.onCache,
      cache: input.cache,
    })
  }

  /**
   * Удаляет снимки ответов текущего рабочего контекста (workspace, фасеты, пользователь).
   * Снимки других контекстов и остальные базы IndexedDB не затрагиваются.
   */
  public clearCache(): Promise<void> {
    return this.responseCache.clearScope()
  }

  /**
   * Reset Runtime: освобождает память кэша и отклоняет поздние записи; IndexedDB сохраняется.
   */
  public resetCache(): void {
    this.responseCache.resetMemory()
  }

  /**
   * Ответ mockRequest Simulation для GraphQL Query: errors сценария по errorPolicy Query.
   */
  public applySimulatedGraphQLErrors(input: {
    payload: QueryProgramPayload
    data: unknown
    errors: readonly unknown[] | undefined
    props: Record<string, unknown>
    onGraphQLErrors?: QueryExecutionContext['onGraphQLErrors']
  }): unknown {
    return this._executor.applySimulatedGraphQLErrors(input.payload, input.data, input.errors, input.props, input.onGraphQLErrors)
  }

  /**
   * Извлекает response-backed output для атомарного commit в QueryRuntimeHost.
   */
  public readResponseOutput(
    output: QueryProgramPayload['outputs'][number],
    response: unknown,
    graphQLErrors: readonly GraphQLResponseError[] = [],
    httpStatus?: number,
  ): unknown {
    return this._executor.readResponseOutput(output, response, graphQLErrors, httpStatus)
  }
}

function createQueryResponseCache(): QueryResponseCacheService {
  return new QueryResponseCacheService({
    readContext: () => {
      if (!Endge.isConfigured) {
        return null
      }
      try {
        const context = Endge.context.serialize()
        return {
          workspace: context.workspace ?? null,
          facets: context.facets ?? {},
          user: Endge.context.getCurrentUser() ?? null,
          locale: context.locale ?? null,
        }
      }
      catch {
        return null
      }
    },
  })
}

function createQueryExecutor(responseCache: QueryResponseCacheService): QueryExecutor_Adapter {
  return new QueryExecutor_Adapter({
    responseCache,
    resolveVariable: source => Endge.workspace.variables.resolve(source) || source,
    resolveAuth: (policy, options) => Endge.auth.requests.resolve(policy, options),
    reportWarning: (message) => {
      if (!Endge.isConfigured) {
        return
      }
      Endge.diagnostics.warn(`[Query] ${message}`, {
        scope: { name: 'endge.runtime.query' },
        phase: 'runtime',
        eventName: 'endge.expression.warning',
      })
    },
    reportGraphQLErrors: ({ url, operationName, errors }) => {
      if (!Endge.isConfigured) {
        return
      }
      Endge.diagnostics.warn(`[Query] GraphQL${operationName ? ` ${operationName}` : ''} returned ${errors.length} error(s) at ${url}: ${formatGraphQLResponseErrors(errors)}`, {
        scope: { name: 'endge.runtime.query' },
        phase: 'runtime',
        eventName: 'endge.query.graphql-errors',
      })
    },
  })
}
