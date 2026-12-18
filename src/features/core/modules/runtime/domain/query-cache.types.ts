// Политика кэша HTTP-ответа для одного запуска Query.
// Выбирается местом запуска (Composition `.cache(...)` или опции `Endge.runtime.query.run`),
// а не документом Query: один Query может работать с разной политикой.
export type QueryCacheStorage = 'indexeddb' | 'memory'

// Первая версия: каждый запуск делает GET, при наличии снимка — условный (If-None-Match).
export type QueryCacheStrategy = 'network-first'

export interface QueryCachePolicy {
  storage: QueryCacheStorage
  strategy: QueryCacheStrategy
}

// Итог обращения к кэшу в одном выполнении; виден наблюдателю запроса (Preview).
// not-modified — сервер ответил 304, outputs получили сохранённое тело;
// stored — 200 сохранён снимком; not-stored — 200 без ETag, с no-store или непригодным телом;
// invalidated — 401/403 удалил снимок; bypass — кэш не применён (неподтверждённая identity).
export type QueryCacheOutcome = 'not-modified' | 'stored' | 'not-stored' | 'invalidated' | 'bypass'

export const QUERY_CACHE_POLICY_FIELDS = ['storage', 'strategy'] as const
export const QUERY_CACHE_STORAGES: readonly QueryCacheStorage[] = ['indexeddb', 'memory']
export const QUERY_CACHE_STRATEGIES: readonly QueryCacheStrategy[] = ['network-first']

export type QueryCachePolicyErrorCode
  = | 'shape'
    | 'property'
    | 'storage-required'
    | 'storage'
    | 'strategy'

// Ошибка нормализации политики: compiler превращает её в diagnostic, runtime — в TypeError.
export class QueryCachePolicyError extends TypeError {
  public constructor(
    public readonly code: QueryCachePolicyErrorCode,
    message: string,
    public readonly field?: string,
  ) {
    super(message)
    this.name = 'QueryCachePolicyError'
  }
}

/**
 * Проверяет и нормализует политику кэша. Общая для Source compiler и программного запуска.
 * `storage` обязателен, `strategy` по умолчанию `network-first`.
 */
export function normalizeQueryCachePolicy(value: unknown): QueryCachePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new QueryCachePolicyError('shape', 'Политика кэша Query задаётся объектом { storage, strategy }.')
  }
  const input = value as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!(QUERY_CACHE_POLICY_FIELDS as readonly string[]).includes(key)) {
      throw new QueryCachePolicyError('property', `Поле "${key}" не поддерживается политикой кэша Query; допустимы storage и strategy.`, key)
    }
  }
  if (input.storage === undefined) {
    throw new QueryCachePolicyError('storage-required', 'Политика кэша Query требует storage: \'indexeddb\' или \'memory\'.', 'storage')
  }
  if (!QUERY_CACHE_STORAGES.includes(input.storage as QueryCacheStorage)) {
    throw new QueryCachePolicyError('storage', `storage "${String(input.storage)}" не поддерживается; допустимы 'indexeddb' и 'memory'.`, 'storage')
  }
  const strategy = input.strategy ?? 'network-first'
  if (!QUERY_CACHE_STRATEGIES.includes(strategy as QueryCacheStrategy)) {
    throw new QueryCachePolicyError('strategy', `strategy "${String(strategy)}" не поддерживается; в этой версии доступна только 'network-first'.`, 'strategy')
  }
  return { storage: input.storage as QueryCacheStorage, strategy: strategy as QueryCacheStrategy }
}
