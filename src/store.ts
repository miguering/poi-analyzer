import { upgradeMarks } from './legacy';
import { isOwn, OWN_ID, parseStop, type Stop } from './route';
import { cellAt, cellKey, distance, parent, parseKey, type LatLng } from './s2';

export type PoiType = 'stop' | 'gym' | 'powerspot' | 'wayspot';
export interface Poi extends LatLng {
  id: string;
  title: string;
  type: PoiType;
  /** What Wayfarer says about it in Pokémon GO, verbatim, to check counts. */
  game?: string;
  /** The user has checked that it is not in the game: it is kept but not counted. */
  absent?: boolean;
}
export type Mark = 'pending' | 'proposed' | 'discarded';

export const POI_TYPES: Record<PoiType, string> = {
  stop: 'PokéStop',
  gym: 'Gym',
  powerspot: 'Power Spot',
  wayspot: 'Wayspot not in Pokémon GO',
};
export const MARKS: Record<Mark, string> = {
  pending: 'Favourite',
  proposed: 'Already submitted',
  discarded: 'Discard',
};

export interface Snapshot {
  version: 1;
  pois: Poi[];
  occupied: string[];
  reviewed: string[];
  /** L14 cells loaded from the game map. */
  game?: string[];
  marks: Record<string, Mark>;
  /** Favourites, drafts and what is already proposed, in visiting order. */
  route: Stop[];
}

/** Only stops and gyms use up an L17 cell; everything else coexists with them. */
export const occupies = (p: Poi) => !p.absent && (p.type === 'stop' || p.type === 'gym');

/** A stop or gym that Wayfarer knows about but the game does not show. */
export const isInactive = (p: Poi) => p.type === 'wayspot' && /(STOP|GYM) INACTIVE/.test(p.game ?? '');
/** From the public map of the game, which rules on what there is in it. */
export const GAME_ID = 'game-';
export const isGame = (p: Poi) => p.id.startsWith(GAME_ID);
export const isManual = (p: Poi) => p.id.startsWith('manual-');

/** The same place told by two sources. */
const same = (a: Poi, b: Poi) => {
  if (Math.abs(a.lat - b.lat) > 0.001) return false;
  const m = distance(a, b);
  return m < 2 || (m < 30 && a.title === b.title);
};

export const KEY = 'poi-analyzer.data';
export const l17Of = (p: LatLng) => cellKey(cellAt(p, 17));
export const l14Of = (l17: string) => cellKey(parent(parseKey(l17), 14));

export class Store {
  pois = new Map<string, Poi>();
  occupied = new Set<string>();
  reviewed = new Set<string>();
  game = new Set<string>();
  marks = new Map<string, Mark>();
  /**
   * Stops and gyms per L14. Every POI counts: one per L17 is the norm, but if
   * Wayfarer says there are two in the same cell, they are two. A cell marked by
   * hand adds just one, and only while no POI explains it.
   */
  private counts = new Map<string, number>();
  private occupiedL17 = new Set<string>();
  route: Stop[] = [];
  private byL17 = new Map<string, Poi[]>();

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>,
    private readonly onChange: () => void = () => {},
    private readonly onSaveError: () => void = () => {},
  ) {
    this.load();
  }

  /** Reads the saved data again: another tab of the app may have received a capture. */
  reload(): void {
    this.empty();
    this.load();
    this.onChange();
  }
  private load(): void {
    try {
      const raw = this.storage.getItem(KEY);
      if (raw) this.merge(JSON.parse(raw) as Snapshot);
    } catch {
      /* unreadable data or blocked storage: start from scratch */
    }
    this.index();
  }
  private empty(): void {
    this.pois.clear();
    this.occupied.clear();
    this.reviewed.clear();
    this.game.clear();
    this.marks.clear();
    this.route = [];
  }

  isOccupied(l17: string): boolean {
    return this.occupiedL17.has(l17);
  }
  count(l14: string): number {
    return this.counts.get(l14) ?? 0;
  }
  poisIn(l17: string): Poi[] {
    return this.byL17.get(l17) ?? [];
  }

  nearest(p: LatLng, filter: (p: Poi) => boolean = () => true): { poi: Poi; meters: number } | undefined {
    let best: { poi: Poi; meters: number } | undefined;
    for (const poi of this.pois.values()) {
      if (Math.abs(poi.lat - p.lat) > 0.002 || !filter(poi)) continue;
      const meters = distance(p, poi);
      if (!best || meters < best.meters) best = { poi, meters };
    }
    return best && best.meters < 200 ? best : undefined;
  }

  addPois(pois: Poi[], reviewed: string[] = []): number {
    const before = this.pois.size;
    for (const p of pois) this.put(p);
    for (const k of reviewed) this.reviewed.add(k);
    this.commit();
    return this.pois.size - before;
  }
  /**
   * The game rules in these L14 cells. What only Wayfarer knows is kept, to avoid
   * proposing it again, but it does not count as a stop or gym.
   */
  applyGame(pois: Poi[], cells: string[]): void {
    const fresh = new Set(pois.map((p) => p.id));
    const seen = new Set(cells);
    for (const p of this.pois.values()) {
      if (fresh.has(p.id) || !seen.has(l14Of(l17Of(p)))) continue;
      if (isGame(p) || pois.some((g) => same(g, p))) this.pois.delete(p.id);
      else if (occupies(p) && !isManual(p)) this.pois.set(p.id, { ...p, type: 'wayspot' });
    }
    for (const l17 of this.occupied) if (seen.has(l14Of(l17))) this.occupied.delete(l17);
    for (const k of cells) this.game.add(k);
    this.addPois(pois, cells);
  }
  /**
   * Wayfarer rules in the L14 cells the capture has seen whole, unless the game has: POIs that no
   * longer appear there are removed, and so are the hand marks standing in for them.
   * POIs added by hand are respected.
   */
  applyCapture(captured: Poi[], reviewed: string[]): { added: number; removed: number } {
    const inGame = [...this.pois.values()].filter(isGame);
    const pois = captured.flatMap((p): Poi[] => {
      if (!this.game.has(l14Of(l17Of(p)))) return [p];
      if (inGame.some((g) => same(g, p))) return [];
      return [occupies(p) ? { ...p, type: 'wayspot' } : p];
    });
    const fresh = new Set(pois.map((p) => p.id));
    const seen = new Set(reviewed);
    let removed = 0;
    for (const p of this.pois.values()) {
      if (fresh.has(p.id) || isManual(p) || isGame(p) || !seen.has(l14Of(l17Of(p)))) continue;
      this.pois.delete(p.id);
      removed++;
    }
    for (const l17 of this.occupied) if (seen.has(l14Of(l17))) this.occupied.delete(l17);
    return { added: this.addPois(pois, reviewed), removed };
  }
  /** Everything that adds up in an L14: its stops and gyms, and the cells marked by hand. */
  counted(l14: string): { pois: Poi[]; byHand: string[] } {
    return {
      pois: [...this.pois.values()].filter((p) => occupies(p) && l14Of(l17Of(p)) === l14),
      byHand: [...this.occupied].filter((k) => l14Of(k) === l14 && !this.poisIn(k).some(occupies)),
    };
  }
  toggleAbsent(id: string): void {
    const p = this.pois.get(id);
    if (!p) return;
    this.pois.set(id, { ...p, absent: !p.absent });
    this.commit();
  }
  removePoi(id: string): void {
    this.pois.delete(id);
    this.commit();
  }
  toggleOccupied(l17: string): void {
    if (!this.occupied.delete(l17)) this.occupied.add(l17);
    this.commit();
  }
  toggleReviewed(l14: string): void {
    if (!this.reviewed.delete(l14)) this.reviewed.add(l14);
    this.commit();
  }
  /** `place` is needed the first time a place joins the route. */
  setMark(id: string, mark: Mark | undefined, place?: Stop): void {
    if (mark) this.marks.set(id, mark);
    else this.marks.delete(id);
    if (place) this.addStop(place);
    this.route = this.route.filter((s) => this.inRoute(s));
    this.commit();
  }
  stops(mark: Mark): Stop[] {
    return this.route.filter((s) => this.marks.get(s.id) === mark);
  }
  updateStop(id: string, patch: Partial<Pick<Stop, 'title'>>): void {
    this.route = this.route.map((s) => (s.id === id ? { ...s, ...patch } : s));
    this.commit();
  }
  /** Sending to Wayfarer does not depend on it being a favourite. */
  setDraft(place: Stop, draft: boolean): void {
    this.addStop(place);
    this.route = this.route.map((s) => (s.id === place.id ? { ...s, draft } : s)).filter((s) => this.inRoute(s));
    this.commit();
  }
  /** Drafts still to be submitted, favourite or not. */
  drafts(): Stop[] {
    return this.route.filter((s) => s.draft && this.marks.get(s.id) !== 'proposed');
  }
  /** What the user has placed on the map stays until deleted, favourite or not. */
  own(): Stop[] {
    return this.route.filter(isOwn);
  }
  addOwn(title: string, { lat, lng }: LatLng): Stop {
    const stop = { id: `${OWN_ID}${Date.now().toString(36)}`, title, lat, lng };
    this.addStop(stop);
    this.commit();
    return stop;
  }
  moveOwn(id: string, { lat, lng }: LatLng): void {
    this.route = this.route.map((s) => (s.id === id ? { ...s, lat, lng } : s));
    this.commit();
  }
  removeStop(id: string): void {
    this.marks.delete(id);
    this.route = this.route.filter((s) => s.id !== id);
    this.commit();
  }
  /** Puts these stops first and in this order. */
  reorder(first: Stop[]): void {
    const ids = new Set(first.map((s) => s.id));
    this.route = [...first, ...this.route.filter((s) => !ids.has(s.id))];
    this.commit();
  }
  /** Route arriving through a link from another device. */
  receive(stops: Stop[]): void {
    for (const s of stops) {
      if (this.marks.get(s.id) !== 'proposed') this.marks.set(s.id, 'pending');
      this.route = this.route.filter((x) => x.id !== s.id);
      this.route.push(s);
    }
    this.commit();
  }
  /** Gives a name and position to marks saved before the route existed. */
  adopt(places: Iterable<Stop>): void {
    const known = new Set(this.route.map((s) => s.id));
    const missing = [...places].filter((p) => !known.has(p.id) && this.inRoute(p));
    if (!missing.length) return;
    missing.forEach((p) => this.addStop(p));
    this.commit();
  }
  import(s: Snapshot): void {
    this.merge(s);
    this.commit();
  }
  clear(): void {
    this.empty();
    this.commit();
  }

  snapshot(): Snapshot {
    return {
      version: 1,
      pois: [...this.pois.values()],
      occupied: [...this.occupied],
      reviewed: [...this.reviewed],
      game: [...this.game],
      marks: Object.fromEntries(this.marks),
      route: this.route,
    };
  }

  private merge(s: Snapshot): void {
    for (const p of s.pois ?? []) this.put(p);
    for (const k of s.occupied ?? []) this.occupied.add(k);
    for (const k of s.reviewed ?? []) this.reviewed.add(k);
    for (const k of s.game ?? []) this.game.add(k);
    for (const [id, m] of Object.entries(upgradeMarks<Mark>(s.marks))) this.marks.set(id, m);
    for (const v of s.route ?? []) {
      const stop = parseStop(v);
      if (stop && this.inRoute(stop)) this.addStop(stop);
    }
  }

  /**
   * Importing a POI again does not erase what the user checked in the game, nor
   * does data without a status overwrite the one already known.
   */
  private put(p: Poi): void {
    const old = this.pois.get(p.id);
    const known = p.game === undefined && old?.game !== undefined ? { type: old.type, game: old.game } : {};
    const absent = p.absent ?? old?.absent;
    this.pois.set(p.id, { ...p, ...known, ...(absent === undefined ? {} : { absent }) });
  }
  private inRoute(s: Stop): boolean {
    const mark = this.marks.get(s.id);
    return mark === 'pending' || mark === 'proposed' || !!s.draft || isOwn(s);
  }
  private addStop({ id, title, lat, lng, draft }: Stop): void {
    if (this.route.some((s) => s.id === id)) return;
    this.route.push({ id, title, lat, lng, ...(draft ? { draft } : {}) });
  }

  private index(): void {
    this.counts.clear();
    this.occupiedL17.clear();
    this.byL17.clear();
    const add = (l17: string) => {
      const l14 = l14Of(l17);
      this.occupiedL17.add(l17);
      this.counts.set(l14, this.count(l14) + 1);
    };
    for (const p of this.pois.values()) {
      const l17 = l17Of(p);
      const here = this.byL17.get(l17);
      if (here) here.push(p);
      else this.byL17.set(l17, [p]);
      if (occupies(p)) add(l17);
    }
    for (const l17 of this.occupied) if (!this.occupiedL17.has(l17)) add(l17);
  }

  private commit(): void {
    this.index();
    try {
      this.storage.setItem(KEY, JSON.stringify(this.snapshot()));
    } catch {
      this.onSaveError();
    }
    this.onChange();
  }
}
