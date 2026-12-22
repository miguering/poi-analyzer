import { classify, titleOf, type Category, type Level, type Tags, type Verdict } from './classify';
import { t } from './i18n';
import type { OsmPlace } from './overpass';
import { gymsFor, toNextGym } from './rules';
import type { LatLng } from './s2';
import type { SchoolIndex } from './schools';
import { l14Of, l17Of, type Store } from './store';

export interface Candidate extends LatLng {
  id: string;
  title: string;
  tags: Tags;
  verdict: Verdict;
  l17: string;
  l14: string;
  /** School whose grounds it is in; its name may be empty. */
  school?: string;
}

export interface Filters {
  levels: Set<Level>;
  /** Empty means all of them. */
  categories: Set<Category>;
  onlyFree: boolean;
  onlyGym: boolean;
  text: string;
}

export const SCHOOL_WHY = 'It is on school grounds. Wayfarer rejects everything inside, even sports courts that open to the public.';

export function toCandidate(p: OsmPlace, schools?: SchoolIndex): Candidate {
  let verdict = classify(p.tags, p.area);
  const school = schools?.at(p);
  if (school && verdict.level !== 'no') verdict = { ...verdict, level: 'no', why: SCHOOL_WHY };
  const l17 = l17Of(p);
  return { ...p, verdict, title: titleOf(p.tags, verdict), l17, l14: l14Of(l17), ...(school ? { school: school.name } : {}) };
}

const LEVEL_SCORE: Record<Level, number> = { high: 30, medium: 20, low: 10, no: 0 };

export interface CellSummary {
  l14: string;
  count: number;
  gyms: number;
  missing: number;
  reviewed: boolean;
  /** Free L17 cells with at least one good or possible candidate. */
  freeWithCandidates: number;
}

export function matches(c: Candidate, f: Filters, store: Store): boolean {
  if (!f.levels.has(c.verdict.level)) return false;
  if (f.categories.size && !f.categories.has(c.verdict.category)) return false;
  if ((f.onlyFree || f.onlyGym) && store.isOccupied(c.l17)) return false;
  if (f.onlyGym && toNextGym(store.count(c.l14)) !== 1) return false;
  return !f.text || `${c.title} ${t(c.verdict.label)}`.toLowerCase().includes(f.text.toLowerCase());
}

/** Most acceptable first; on a tie, whatever opens a cell and brings a gym closer. */
export function score(c: Candidate, store: Store): number {
  const mark = store.marks.get(c.id);
  if (mark === 'discarded') return -100;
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
    if (c.verdict.level !== 'high' && c.verdict.level !== 'medium') continue;
    if (store.marks.get(c.id) === 'discarded' || store.isOccupied(c.l17)) continue;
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

/** A gym is reachable if there are candidates in enough different free cells. */
export const gymReachable = (s: CellSummary) => s.missing > 0 && s.freeWithCandidates >= s.missing;
