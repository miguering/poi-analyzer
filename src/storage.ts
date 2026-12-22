/** Opened inside Wayfarer by the script, instead of in a tab of its own. */
export const embedded = typeof window !== 'undefined' && window.parent !== window && new URLSearchParams(location.search).has('embedded');
export const WAYFARER = 'https://wayfarer.scopely.com';

type Simple = Pick<Storage, 'getItem' | 'setItem'>;

let changed: (key: string | null) => void = () => {};
/** Another tab has saved something. */
export const onStored = (run: (key: string | null) => void): void => {
  changed = run;
};

/**
 * Inside another site browsers may block or wipe this app's own storage, so the script
 * keeps the data on the Wayfarer side. Everything is read once, before the app starts.
 */
async function parentStorage(): Promise<Simple> {
  const post = (message: object) => window.parent.postMessage(message, WAYFARER);
  const data = await new Promise<Record<string, string>>((done) => {
    window.addEventListener('message', (e) => {
      if (e.origin !== WAYFARER || e.source !== window.parent) return;
      const { type, key, value } = e.data ?? {};
      if (type === 'poi-analyzer:stored-all') done(e.data.data ?? {});
      if (type === 'poi-analyzer:stored' && typeof key === 'string' && typeof value === 'string') {
        items.set(key, value);
        changed(key);
      }
    });
    // Without an answer it does not start: an empty start could overwrite what is saved.
    post({ type: 'poi-analyzer:frame-ready' });
  });
  for (const [key, value] of Object.entries(data)) if (typeof value === 'string') items.set(key, value);

  const waiting = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const key of waiting) post({ type: 'poi-analyzer:store', key, value: items.get(key) });
    waiting.clear();
  };
  document.addEventListener('visibilitychange', flush);
  window.addEventListener('pagehide', flush);
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
      waiting.add(key);
      timer ??= setTimeout(flush, 150);
    },
  };
}
const items = new Map<string, string>();

function ownStorage(): Simple {
  window.addEventListener('storage', (e) => changed(e.key));
  return localStorage;
}

export const storage: Simple =
  typeof window === 'undefined' ? { getItem: () => null, setItem: () => {} } : embedded ? await parentStorage() : ownStorage();
