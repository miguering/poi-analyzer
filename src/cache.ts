/** IndexedDB cache. If it is not available (private mode), the app carries on without it. */
const STORE = 'tiles';
let db: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('poi-analyzer', 2);
    req.onupgradeneeded = () => {
      // Tiles saved by earlier versions lack the school grounds: they are requested again.
      if (req.result.objectStoreNames.contains(STORE)) req.result.deleteObjectStore(STORE);
      req.result.createObjectStore(STORE);
    };
    // An old tab still open would block the upgrade: it can go on without a cache.
    req.onblocked = () => reject(new Error('blocked'));
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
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
