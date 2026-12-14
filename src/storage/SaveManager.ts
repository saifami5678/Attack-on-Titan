/**
 * Saves data in IndexedDB, a small database built into the browser.
 *
 * The rest of the app only sees the `StorageBackend` interface, so a later phase
 * can swap in something bigger without touching other code.
 */
export interface StorageBackend {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

const DATABASE_NAME = 'titan-world';
const DATABASE_VERSION = 1;
const STORE_NAME = 'records';

export class IndexedDbBackend implements StorageBackend {
  private constructor(private readonly database: IDBDatabase) {}

  static open(): Promise<IndexedDbBackend> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        // Let a newer version of the app in another tab upgrade the database.
        request.result.onversionchange = () => request.result.close();
        resolve(new IndexedDbBackend(request.result));
      };
      request.onerror = () => reject(request.error ?? new Error('Could not open the database'));
      request.onblocked = () => reject(new Error('The database is in use by another tab'));
    });
  }

  get(key: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const request = this.database
        .transaction(STORE_NAME, 'readonly')
        .objectStore(STORE_NAME)
        .get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(`Could not read "${key}"`));
    });
  }

  set(key: string, value: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const transaction = this.database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error(`Could not save "${key}"`));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error(`Saving "${key}" was cancelled`));
    });
  }
}

/** Used when the browser refuses storage (e.g. some private windows). Nothing survives a restart. */
export class MemoryBackend implements StorageBackend {
  private readonly records = new Map<string, unknown>();

  get(key: string): Promise<unknown> {
    return Promise.resolve(this.records.get(key));
  }

  set(key: string, value: unknown): Promise<void> {
    this.records.set(key, structuredClone(value));
    return Promise.resolve();
  }
}

const SETTINGS_KEY = 'settings';

export class SaveManager {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiting: unknown = null;

  constructor(
    private readonly backend: StorageBackend,
    private readonly onError: (error: unknown) => void,
  ) {}

  loadSettings(): Promise<unknown> {
    return this.backend.get(SETTINGS_KEY);
  }

  /** Saves shortly after the last change, so dragging a slider writes only once. */
  scheduleSettingsSave(settings: object, delayMilliseconds = 250): void {
    this.waiting = { ...settings };
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delayMilliseconds);
  }

  /** Writes any waiting change immediately. */
  async flush(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.waiting === null) return;
    const value = this.waiting;
    this.waiting = null;
    try {
      await this.backend.set(SETTINGS_KEY, value);
    } catch (error) {
      this.onError(error);
    }
  }
}
