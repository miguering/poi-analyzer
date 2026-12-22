import { classify, titleOf, type Category, type Level, type Tags, type Verdict } from './classify';
import { t } from './i18n';
import type { OsmPlace } from './overpass';
import { gymsFor, toNextGym } from './rules';
import type { LatLng } from './s2';
import { l14Of, l17Of, type Store } from './store';

export interface Candidate extends LatLng {
  id: string;
  title: string;
  tags: Tags;
  verdict: Verdict;
  l17: string;
  l14: string;
}

export interface Filters {
  levels: Set<Level>;
  /** Vacío significa todas. */
  categories: Set<Category>;
  onlyFree: boolean;
  onlyGym: boolean;
  text: string;
}

export function toCandidate(p: OsmPlace): Candidate {
  const verdict = classify(p.tags);
  const l17 = l17Of(p);
  return { ...p, verdict, title: titleOf(p.tags, verdict), l17, l14: l14Of(l17) };
}

const LEVEL_SCORE: Record<Level, number> = { alta: 30, media: 20, baja: 10, no: 0 };

export interface CellSummary {
  l14: string;
  count: number;
  gyms: number;
  missing: number;
  reviewed: boolean;
  /** Celdas L17 libres con al menos un candidato bueno o posible. */
  freeWithCandidates: number;
}

export function matches(c: Candidate, f: Filters, store: Store): boolean {
  if (!f.levels.has(c.verdict.level)) return false;
  if (f.categories.size && !f.categories.has(c.verdict.category)) return false;
  if ((f.onlyFree || f.onlyGym) && store.isOccupied(c.l17)) return false;
  if (f.onlyGym && toNextGym(store.count(c.l14)) !== 1) return false;
  return !f.text || `${c.title} ${t(c.verdict.label)}`.toLowerCase().includes(f.text.toLowerCase());
}

/** Primero lo más aceptable; a igualdad, lo que abre celda y acerca un gimnasio. */
export function score(c: Candidate, store: Store): number {
  const mark = store.marks.get(c.id);
  if (mark === 'descartado') return -100;
  let s = LEVEL_SCORE[c.verdict.level];
  if (c.tags.name) s += 3;
  if (!store.isOccupied(c.l17)) {
    s += 5;
    if (toNextGym(store.count(c.l14)) === 1) s += 4;
  }
  return s;
}

export function summarize(l14s: string[], candidates: Iterable<Candidate>, store: Store): CellSummary[] {
  const free = new Map<string, Set<string>>(l14s.map((k) => [k, new Set()]));
  for (const c of candidates) {
    if (c.verdict.level !== 'alta' && c.verdict.level !== 'media') continue;
    if (store.marks.get(c.id) === 'descartado' || store.isOccupied(c.l17)) continue;
    free.get(c.l14)?.add(c.l17);
  }
  return l14s.map((l14) => {
    const count = store.count(l14);
    return {
      l14,
      count,
      gyms: gymsFor(count),
      missing: toNextGym(count),
      reviewed: store.reviewed.has(l14),
      freeWithCandidates: free.get(l14)!.size,
    };
  });
}

/** Un gimnasio es viable si hay candidatos en suficientes celdas libres distintas. */
export const gymReachable = (s: CellSummary) => s.missing > 0 && s.freeWithCandidates >= s.missing;
