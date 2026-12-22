/** IndexedDB cache. If it is not available (private mode), the app carries on without it. */
const STORE = 'tiles';
let db: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    // Tiles saved before school grounds existed are in the old database. A new name, not a new
    // version: an old tab still open would block the upgrade.
    indexedDB.deleteDatabase('poi-analyzer');
    const req = indexedDB.open('poi-analyzer-tiles', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}

export async function cacheGet<T>(key: string, ttl: number): Promise<T | undefined> {
  try {
    const store = (await open()).transaction(STORE).objectStore(STORE);
    const hit = await new Promise<{ at: number; value: T } | undefined>((resolve, reject) => {
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return hit && Date.now() - hit.at < ttl ? hit.value : undefined;
  } catch {
    return undefined;
  }
}

export async function cacheSet(key: string, value: unknown): Promise<void> {
  try {
    (await open()).transaction(STORE, 'readwrite').objectStore(STORE).put({ at: Date.now(), value }, key);
  } catch {
    /* no cache */
  }
}
