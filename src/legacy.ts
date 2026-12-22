import { embedded } from './storage';
/**
 * Names used to be in Spanish, in the URL and in the browser's storage. This keeps
 * old links, QR codes, backups and saved data working. It must be imported first:
 * other modules read storage as they load.
 */
const KEYS = { datos: 'data', ajustes: 'settings', vista: 'view', captura: 'capture' };
const MARKS: Record<string, string> = { pendiente: 'pending', propuesto: 'proposed', descartado: 'discarded' };

type Json = Record<string, unknown>;
const rec = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

export const upgradeMarks = <M extends string>(marks: unknown): Record<string, M> =>
  Object.fromEntries(Object.entries(rec(marks)).map(([id, m]) => [id, MARKS[String(m)] ?? String(m)])) as Record<string, M>;

/** A tab still running the old version may save again after the move, so both copies are joined. */
export function joinData(current: string, old: string): string {
  const a = rec(JSON.parse(current));
  const b = rec(JSON.parse(old));
  const list = (k: string) => [...((a[k] as unknown[]) ?? []), ...((b[k] as unknown[]) ?? [])];
  return JSON.stringify({
    version: 1,
    pois: list('pois'),
    occupied: list('occupied'),
    reviewed: list('reviewed'),
    marks: { ...upgradeMarks(b.marks), ...upgradeMarks(a.marks) },
    route: list('route'),
  });
}

export function upgradeStorage(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): void {
  for (const [from, to] of Object.entries(KEYS)) {
    try {
      const old = storage.getItem(`poi-analyzer.${from}`);
      if (old === null) continue;
      const current = storage.getItem(`poi-analyzer.${to}`);
      if (current === null) storage.setItem(`poi-analyzer.${to}`, old);
      else if (to === 'data') storage.setItem(`poi-analyzer.${to}`, joinData(current, old));
      storage.removeItem(`poi-analyzer.${from}`);
    } catch {
      /* no space or blocked storage: the old copy stays where it was */
    }
  }
}

export const upgradedHash = (hash: string) => hash.replace(/([#&])mapa=/, '$1map=').replace(/([#&])ruta=/, '$1route=');

export function upgradeHash(): void {
  const next = upgradedHash(location.hash);
  if (next !== location.hash) history.replaceState(history.state, '', next);
}

if (typeof window !== 'undefined') {
  if (!embedded) upgradeStorage(localStorage);
  upgradeHash();
}
