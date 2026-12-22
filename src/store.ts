import { parseStop, type Stop } from './route';
import { cellAt, cellKey, distance, parent, parseKey, type LatLng } from './s2';

export type PoiType = 'stop' | 'gym' | 'powerspot' | 'wayspot';
export interface Poi extends LatLng {
  id: string;
  title: string;
  type: PoiType;
  /** Lo que Wayfarer dice de él en Pokémon GO, tal cual, para revisar recuentos. */
  game?: string;
  /** El usuario ha comprobado que no sale en el juego: se guarda, pero no cuenta. */
  absent?: boolean;
}
export type Mark = 'pendiente' | 'propuesto' | 'descartado';

export const POI_TYPES: Record<PoiType, string> = {
  stop: 'Poképarada',
  gym: 'Gimnasio',
  powerspot: 'Nodo energético',
  wayspot: 'Wayspot fuera de Pokémon GO',
};
export const MARKS: Record<Mark, string> = {
  pendiente: 'Favorito',
  propuesto: 'Ya propuesto',
  descartado: 'Descartar',
};

export interface Snapshot {
  version: 1;
  pois: Poi[];
  occupied: string[];
  reviewed: string[];
  marks: Record<string, Mark>;
  /** Sitios marcados «Favorito» o «Ya propuesto», en el orden de visita. */
  route: Stop[];
}

/** Solo paradas y gimnasios gastan celda L17; el resto convive con ellos. */
export const occupies = (p: Poi) => !p.absent && (p.type === 'stop' || p.type === 'gym');

export const isManual = (p: Poi) => p.id.startsWith('manual-');

export const KEY = 'poi-analyzer.datos';
export const l17Of = (p: LatLng) => cellKey(cellAt(p, 17));
export const l14Of = (l17: string) => cellKey(parent(parseKey(l17), 14));

export class Store {
  pois = new Map<string, Poi>();
  occupied = new Set<string>();
  reviewed = new Set<string>();
  marks = new Map<string, Mark>();
  /**
   * Paradas y gimnasios por L14. Se cuenta cada POI: aunque lo normal es uno por
   * L17, si Wayfarer dice que hay dos en la misma celda, son dos. Una celda
   * marcada a mano suma uno solo mientras no haya ningún POI que la explique.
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

  /** Relee lo guardado: otra pestaña de la app puede haber recibido una captura. */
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
      /* datos ilegibles o almacenamiento bloqueado: se empieza de cero */
    }
    this.index();
  }
  private empty(): void {
    this.pois.clear();
    this.occupied.clear();
    this.reviewed.clear();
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
   * Wayfarer manda en las celdas L14 que la captura ha visto enteras: ahí se
   * quitan los POIs que ya no aparecen y las marcas a mano que los suplían.
   * Los POIs añadidos a mano se respetan.
   */
  applyCapture(pois: Poi[], reviewed: string[]): { added: number; removed: number } {
    const fresh = new Set(pois.map((p) => p.id));
    const seen = new Set(reviewed);
    let removed = 0;
    for (const p of this.pois.values()) {
      if (fresh.has(p.id) || isManual(p) || !seen.has(l14Of(l17Of(p)))) continue;
      this.pois.delete(p.id);
      removed++;
    }
    for (const l17 of this.occupied) if (seen.has(l14Of(l17))) this.occupied.delete(l17);
    return { added: this.addPois(pois, reviewed), removed };
  }
  /** Todo lo que suma en una L14: sus paradas y gimnasios, y las celdas marcadas a mano. */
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
  /** `place` hace falta la primera vez que un sitio entra en la ruta. */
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
  updateStop(id: string, patch: Partial<Pick<Stop, 'title' | 'draft'>>): void {
    this.route = this.route.map((s) => (s.id === id ? { ...s, ...patch } : s));
    this.commit();
  }
  /** Pone estas paradas primero y en este orden. */
  reorder(first: Stop[]): void {
    const ids = new Set(first.map((s) => s.id));
    this.route = [...first, ...this.route.filter((s) => !ids.has(s.id))];
    this.commit();
  }
  /** Ruta que llega por enlace desde otro dispositivo. */
  receive(stops: Stop[]): void {
    for (const s of stops) {
      if (this.marks.get(s.id) !== 'propuesto') this.marks.set(s.id, 'pendiente');
      this.route = this.route.filter((x) => x.id !== s.id);
      this.route.push(s);
    }
    this.commit();
  }
  /** Da nombre y posición a marcas guardadas antes de que existiera la ruta. */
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
      marks: Object.fromEntries(this.marks),
      route: this.route,
    };
  }

  private merge(s: Snapshot): void {
    for (const p of s.pois ?? []) this.put(p);
    for (const k of s.occupied ?? []) this.occupied.add(k);
    for (const k of s.reviewed ?? []) this.reviewed.add(k);
    for (const [id, m] of Object.entries(s.marks ?? {})) this.marks.set(id, m);
    for (const v of s.route ?? []) {
      const stop = parseStop(v);
      if (stop && this.inRoute(stop)) this.addStop(stop);
    }
  }

  /**
   * Volver a importar un POI no borra lo que el usuario comprobó en el juego, ni
   * cambia el estado que ya se sabía por un dato que no lo trae.
   */
  private put(p: Poi): void {
    const old = this.pois.get(p.id);
    const known = p.game === undefined && old?.game !== undefined ? { type: old.type, game: old.game } : {};
    const absent = p.absent ?? old?.absent;
    this.pois.set(p.id, { ...p, ...known, ...(absent === undefined ? {} : { absent }) });
  }
  private inRoute(s: Stop): boolean {
    const mark = this.marks.get(s.id);
    return mark === 'pendiente' || mark === 'propuesto';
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
