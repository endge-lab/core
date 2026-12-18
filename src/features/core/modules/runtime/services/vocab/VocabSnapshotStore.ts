import type { IDBPDatabase } from 'idb'
import { openDB } from 'idb'

// Валидный снимок REST-словаря. Содержит только результат pipeline и сведения о свежести, без credentials.
export interface VocabSnapshotRecord {
  // Digest scope: рабочий контекст, пользователь/профиль, locale, режим, запрос и fingerprint Source.
  key: string
  // Identity Vocab: позволяет явному invalidate удалить все снимки словаря.
  vocab: string
  items: unknown[]
  etag: string | null
  // Время последнего подтверждения свежести сервером (200 или 304).
  validatedAt: number
  storedAt: number
  version: 1
}

// Порт постоянного хранилища снимков. По умолчанию — IndexedDB; тесты и host могут передать свой.
export interface VocabSnapshotStorage {
  get: (key: string) => Promise<VocabSnapshotRecord | undefined>
  put: (record: VocabSnapshotRecord) => Promise<void>
  delete: (key: string) => Promise<void>
  deleteVocab: (vocab: string) => Promise<void>
  close?: () => void
}

export type VocabSnapshotStorageFactory = () => VocabSnapshotStorage | null

export const VOCAB_SNAPSHOT_DATABASE = 'endge-vocab-snapshots'
const SNAPSHOT_STORE = 'snapshots'

/**
 * IndexedDB-хранилище снимков: одна запись на scope key, индекс по identity Vocab.
 */
export class IndexedDbVocabSnapshotStorage implements VocabSnapshotStorage {
  private _database: Promise<IDBPDatabase> | null = null

  public async get(key: string): Promise<VocabSnapshotRecord | undefined> {
    const record = await (await this._open()).get(SNAPSHOT_STORE, key) as VocabSnapshotRecord | undefined
    return isSnapshotRecord(record) ? record : undefined
  }

  public async put(record: VocabSnapshotRecord): Promise<void> {
    // Один put: items, ETag и время подтверждения меняются согласованно.
    await (await this._open()).put(SNAPSHOT_STORE, record)
  }

  public async delete(key: string): Promise<void> {
    await (await this._open()).delete(SNAPSHOT_STORE, key)
  }

  public async deleteVocab(vocab: string): Promise<void> {
    const db = await this._open()
    const transaction = db.transaction(SNAPSHOT_STORE, 'readwrite')
    const keys = await transaction.store.index('vocab').getAllKeys(vocab)
    await Promise.all([...keys.map(key => transaction.store.delete(key)), transaction.done])
  }

  public close(): void {
    void this._database?.then(db => db.close()).catch(() => {})
    this._database = null
  }

  private _open(): Promise<IDBPDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('indexeddb-unavailable'))
    }
    this._database ??= openDB(VOCAB_SNAPSHOT_DATABASE, 1, {
      upgrade(db) {
        const store = db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' })
        store.createIndex('vocab', 'vocab')
      },
      blocking: () => this.close(),
      terminated: () => { this._database = null },
    })
    // Неудачное открытие не фиксируется: следующая операция повторит попытку.
    this._database.catch(() => {
      this._database = null
    })
    return this._database
  }
}

/**
 * Двухуровневый кэш снимков Vocab: память runtime и необязательное постоянное хранилище.
 * Операции постоянного хранилища выполняются строго по очереди, поэтому чтение после invalidate
 * не может вернуть удалённую запись. Ошибка хранилища не прерывает загрузку: остаётся память.
 */
export class VocabSnapshotStore {
  private readonly _memory = new Map<string, VocabSnapshotRecord>()
  private _factory: VocabSnapshotStorageFactory
  private _storage: VocabSnapshotStorage | null | undefined
  private _queue: Promise<unknown> = Promise.resolve()
  private _warned = false
  public lastError: string | null = null

  public constructor(factory: VocabSnapshotStorageFactory = createDefaultVocabSnapshotStorage) {
    this._factory = factory
  }

  /**
   * Заменяет постоянное хранилище (host/test port). Память runtime сбрасывается.
   */
  public useStorage(factory: VocabSnapshotStorageFactory): void {
    this._storage?.close?.()
    this._storage = undefined
    this._factory = factory
    this._memory.clear()
    this._queue = Promise.resolve()
    this.lastError = null
  }

  public async read(key: string, persistent: boolean): Promise<VocabSnapshotRecord | undefined> {
    const cached = this._memory.get(key)
    if (cached || !persistent) {
      return cached
    }
    const record = await this._enqueue(storage => storage.get(key), true)
    // Запись могла появиться в памяти, пока ждали очередь, — более новая версия важнее.
    const current = this._memory.get(key)
    if (current) {
      return current
    }
    if (isSnapshotRecord(record)) {
      this._memory.set(key, record)
      return record
    }
    return undefined
  }

  // Память обновляется синхронно, постоянная запись ставится в очередь до первого await.
  public write(record: VocabSnapshotRecord, persistent: boolean): Promise<void> {
    this._memory.set(record.key, record)
    if (!persistent) {
      return Promise.resolve()
    }
    return this._enqueue(storage => storage.put(record), true).then(() => undefined)
  }

  // Явный invalidate: снимки словаря удаляются и из памяти, и из постоянного хранилища.
  public deleteVocab(vocab: string): Promise<void> {
    for (const [key, record] of this._memory) {
      if (record.vocab === vocab) {
        this._memory.delete(key)
      }
    }
    return this._enqueue(storage => storage.deleteVocab(vocab), false).then(() => undefined)
  }

  // Пересоздание runtime очищает только память: валидный снимок можно перечитать из IndexedDB.
  public resetMemory(): void {
    this._memory.clear()
  }

  // Удаление снимка конкретного scope после 401/403: защищённые данные не переживают отказ доступа.
  public deleteKey(key: string): Promise<void> {
    this._memory.delete(key)
    return this._enqueue(storage => storage.delete(key), false).then(() => undefined)
  }

  public flush(): Promise<void> {
    return this._queue.then(() => undefined, () => undefined)
  }

  // `required` означает, что Source явно выбрал постоянное хранилище и его отсутствие нужно сообщить.
  private _enqueue<T>(operation: (storage: VocabSnapshotStorage) => Promise<T>, required: boolean): Promise<T | undefined> {
    const run = this._queue.then(async () => {
      const storage = this._resolveStorage(required)
      if (!storage) {
        return undefined
      }
      try {
        return await operation(storage)
      }
      catch (error) {
        this._reportFailure(error)
        return undefined
      }
    })
    this._queue = run.catch(() => undefined)
    return run
  }

  private _resolveStorage(required: boolean): VocabSnapshotStorage | null {
    if (this._storage === undefined) {
      try {
        this._storage = this._factory()
      }
      catch (error) {
        this._storage = null
        this._reportFailure(error)
      }
    }
    if (this._storage === null && required && !this.lastError) {
      this._reportFailure(new Error('indexeddb-unavailable'))
    }
    return this._storage
  }

  private _reportFailure(error: unknown): void {
    this.lastError = error instanceof Error ? error.message : String(error)
    if (!this._warned) {
      this._warned = true
      console.warn(`[EndgeVocabs] Постоянный кэш снимков недоступен, используется память: ${this.lastError}`)
    }
  }
}

function createDefaultVocabSnapshotStorage(): VocabSnapshotStorage | null {
  return typeof indexedDB === 'undefined' ? null : new IndexedDbVocabSnapshotStorage()
}

function isSnapshotRecord(value: unknown): value is VocabSnapshotRecord {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as Partial<VocabSnapshotRecord>
  return record.version === 1
    && typeof record.key === 'string'
    && typeof record.vocab === 'string'
    && Array.isArray(record.items)
    && (record.etag === null || typeof record.etag === 'string')
    && typeof record.validatedAt === 'number'
}
