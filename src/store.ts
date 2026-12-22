import { cellAt, cellKey, distance, parent, parseKey, type LatLng } from './s2';

export type PoiType = 'stop' | 'gym' | 'powerspot' | 'wayspot';
export interface Poi extends LatLng {
  id: string;
  title: string;
  type: PoiType;
}
export type Mark = 'pendiente' | 'propuesto' | 'descartado';

export const POI_TYPES: Record<PoiType, string> = {
  stop: 'Poképarada',
  gym: 'Gimnasio',
  powerspot: 'Power spot',
  wayspot: 'Wayspot fuera de Pokémon GO',
};
export const MARKS: Record<Mark, string> = {
  pendiente: 'Quiero ir',
  propuesto: 'Ya propuesto',
  descartado: 'Descartar',
};

export interface Snapshot {
  version: 1;
  pois: Poi[];
  occupied: string[];
  reviewed: string[];
  marks: Record<string, Mark>;
}

/** Solo paradas y gimnasios gastan celda L17; el resto convive con ellos. */
export const occupies = (p: Poi) => p.type === 'stop' || p.type === 'gym';

const KEY = 'poi-analyzer.datos';
export const l17Of = (p: LatLng) => cellKey(cellAt(p, 17));
export const l14Of = (l17: string) => cellKey(parent(parseKey(l17), 14));

export class Store {
  pois = new Map<string, Poi>();
  occupied = new Set<string>();
  reviewed = new Set<string>();
  marks = new Map<string, Mark>();
  /** L14 → celdas L17 ocupadas, derivado de los POIs y de las marcas a mano. */
  private byL14 = new Map<string, Set<string>>();
  private byL17 = new Map<string, Poi[]>();

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>,
    private readonly onChange: () => void = () => {},
    private readonly onSaveError: () => void = () => {},
  ) {
    try {
      const raw = storage.getItem(KEY);
      if (raw) this.merge(JSON.parse(raw) as Snapshot);
    } catch {
      /* datos ilegibles o almacenamiento bloqueado: se empieza de cero */
    }
    this.index();
  }

  isOccupied(l17: string): boolean {
    return this.byL14.get(l14Of(l17))?.has(l17) ?? false;
  }
  count(l14: string): number {
    return this.byL14.get(l14)?.size ?? 0;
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
    for (const p of pois) this.pois.set(p.id, p);
    for (const k of reviewed) this.reviewed.add(k);
    this.commit();
    return this.pois.size - before;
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
  setMark(id: string, mark: Mark | undefined): void {
    if (mark) this.marks.set(id, mark);
    else this.marks.delete(id);
    this.commit();
  }
  import(s: Snapshot): void {
    this.merge(s);
    this.commit();
  }
  clear(): void {
    this.pois.clear();
    this.occupied.clear();
    this.reviewed.clear();
    this.marks.clear();
    this.commit();
  }

  snapshot(): Snapshot {
    return {
      version: 1,
      pois: [...this.pois.values()],
      occupied: [...this.occupied],
      reviewed: [...this.reviewed],
      marks: Object.fromEntries(this.marks),
    };
  }

  private merge(s: Snapshot): void {
    for (const p of s.pois ?? []) this.pois.set(p.id, p);
    for (const k of s.occupied ?? []) this.occupied.add(k);
    for (const k of s.reviewed ?? []) this.reviewed.add(k);
    for (const [id, m] of Object.entries(s.marks ?? {})) this.marks.set(id, m);
  }

  private index(): void {
    this.byL14.clear();
    this.byL17.clear();
    const use = (l17: string) => {
      const l14 = l14Of(l17);
      const set = this.byL14.get(l14) ?? new Set<string>();
      set.add(l17);
      this.byL14.set(l14, set);
    };
    this.occupied.forEach(use);
    for (const p of this.pois.values()) {
      const l17 = l17Of(p);
      this.byL17.set(l17, [...(this.byL17.get(l17) ?? []), p]);
      if (occupies(p)) use(l17);
    }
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
