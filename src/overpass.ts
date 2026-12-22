import type { Tags } from './classify';
import type { Bounds, LatLng } from './s2';
import { cacheGet, cacheSet } from './cache';

export interface OsmPlace extends LatLng {
  id: string;
  tags: Tags;
}

/** Las teselas fijas hacen que cada zona se pida una vez y se reutilice. */
const TILE_ZOOM = 14;
const TTL = 14 * 24 * 3600 * 1000;
const CACHE_VERSION = 'v1';
/**
 * El servidor principal (overpass-api.de) pide que no lo usen webs ni apps, así
 * que se usan instancias abiertas. Dresel reparte el mundo por continentes y
 * devuelve vacío fuera del suyo; private.coffee es mundial y queda de reserva.
 */
const DRESEL = 'https://ovp.dresel.systems';
const GLOBAL = 'https://overpass.private.coffee/api/interpreter';
const REGIONS = {
  europe: `${DRESEL}/api/interpreter`,
  northAmerica: `${DRESEL}/api-na/interpreter`,
  centralAmerica: `${DRESEL}/api-ca/interpreter`,
  southAmerica: `${DRESEL}/api-sa/interpreter`,
  asia: `${DRESEL}/api-as/interpreter`,
  africa: `${DRESEL}/api-af/interpreter`,
  oceania: `${DRESEL}/api-oc/interpreter`,
};

/** Instancias por probar, la más probable primero. Las zonas limítrofes llevan varias. */
export function endpointsFor({ lat, lng }: LatLng): string[] {
  const r = REGIONS;
  const pick = () => {
    if (lng < -30) {
      if (lng < -130 && lat < 33) return [r.northAmerica, r.oceania];
      if (lat > 33) return [r.northAmerica];
      return lat > 13 ? [r.northAmerica, r.centralAmerica, r.southAmerica] : [r.southAmerica, r.centralAmerica];
    }
    if (lng < 60) return lat >= 35 ? [r.europe, r.asia, r.africa] : [r.africa, r.asia, r.europe];
    return lat > -11 ? [r.asia, r.oceania, r.europe] : [r.oceania, r.asia];
  };
  return [...pick(), GLOBAL];
}
const MAX_PARALLEL = 2;

export interface Tile {
  x: number;
  y: number;
}
const tileKey = (t: Tile) => `${CACHE_VERSION}/${t.x}/${t.y}`;

export function tilesFor(b: Bounds): Tile[] {
  const n = 2 ** TILE_ZOOM;
  const tx = (lng: number) => Math.floor(((lng + 180) / 360) * n);
  const ty = (lat: number) => {
    const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
    return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n);
  };
  const out: Tile[] = [];
  for (let x = tx(b.west); x <= tx(b.east); x++) {
    for (let y = ty(b.north); y <= ty(b.south); y++) out.push({ x: ((x % n) + n) % n, y });
  }
  const cx = (tx(b.west) + tx(b.east)) / 2;
  const cy = (ty(b.north) + ty(b.south)) / 2;
  return out.sort((p, q) => Math.hypot(p.x - cx, p.y - cy) - Math.hypot(q.x - cx, q.y - cy));
}

export function tileBounds(t: Tile): Bounds {
  const n = 2 ** TILE_ZOOM;
  const lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return {
    west: (t.x / n) * 360 - 180,
    east: ((t.x + 1) / n) * 360 - 180,
    north: lat(t.y),
    south: lat(t.y + 1),
  };
}

function query(t: Tile): string {
  const b = tileBounds(t);
  // Se omiten las plazas de aparcamiento sueltas: son miles y nunca son un lugar.
  const parts = [
    '[amenity][amenity!~"^(parking_space|parking_entrance)$"]',
    '[tourism]',
    '[historic]',
    '[memorial]',
    '[artwork_type]',
    '[leisure]',
    '[sport]',
    '[shop]',
    '[craft]',
    '[club]',
    '[man_made]',
    '[heritage]',
    '[ruins]',
    '[place=square]',
    '[information]',
    '[bridge][name]',
    '[waterway=waterfall]',
    '[highway=bus_stop]',
    '[railway~"^(station|halt|tram_stop|subway_entrance)$"]',
    '[building~"^(church|chapel|cathedral|mosque|synagogue|temple|shrine)$"]',
    '[natural~"^(peak|cave_entrance|arch|spring|rock|stone)$"]',
    '[natural=tree][name]',
    '[natural=tree][denotation~"^(natural_monument|landmark)$"]',
  ];
  return (
    `[out:json][timeout:60][bbox:${b.south},${b.west},${b.north},${b.east}];(` +
    parts.map((p) => `nwr${p};`).join('') +
    ');out center tags qt;'
  );
}

interface RawElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Tags;
}

export function parseElements(elements: RawElement[]): OsmPlace[] {
  const out: OsmPlace[] = [];
  for (const e of elements) {
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    if (lat === undefined || lng === undefined || !e.tags) continue;
    out.push({ id: `${e.type}/${e.id}`, lat, lng, tags: e.tags });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(endpoint: string, t: Tile): Promise<OsmPlace[]> {
  const res = await fetch(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ data: query(t) }),
    signal: AbortSignal.timeout(75_000),
  });
  if (!res.ok) throw new Error(`Overpass respondió ${res.status}`);
  // Algunos fallos llegan como 200: en HTML (json() falla) o con datos a medias y un aviso.
  const json = (await res.json()) as { elements: RawElement[]; remark?: string };
  if (json.remark && /error|timed out/i.test(json.remark)) throw new Error(json.remark);
  return parseElements(json.elements);
}

export async function download(t: Tile): Promise<OsmPlace[]> {
  const b = tileBounds(t);
  const endpoints = endpointsFor({ lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 });
  let error: unknown;
  for (let round = 0; round < 2; round++) {
    const failed = new Set<string>();
    for (const endpoint of endpoints) {
      try {
        const places = await ask(endpoint, t);
        if (places.length) return places;
      } catch (e) {
        error = e;
        failed.add(endpoint);
      }
    }
    // Un vacío solo es fiable si lo confirma la región más probable o la instancia mundial.
    if (!failed.has(endpoints[0]) || !failed.has(GLOBAL)) return [];
    await sleep(2500);
  }
  throw error;
}

export interface LoaderState {
  pending: number;
  failed: number;
}

export class PlaceLoader {
  private readonly done = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly running = new Set<string>();
  private queue: Tile[] = [];

  constructor(
    private readonly onPlaces: (places: OsmPlace[]) => void,
    private readonly onState: (s: LoaderState) => void,
  ) {}

  /** Sustituye la cola: lo que quedó fuera de la vista deja de pedirse. */
  request(b: Bounds): void {
    this.queue = tilesFor(b).filter((t) => {
      const k = tileKey(t);
      return !this.done.has(k) && !this.running.has(k) && !this.failed.has(k);
    });
    this.pump();
  }

  retry(b: Bounds): void {
    this.failed.clear();
    this.request(b);
  }

  private pump(): void {
    while (this.running.size < MAX_PARALLEL && this.queue.length) void this.load(this.queue.shift()!);
    this.onState({ pending: this.running.size + this.queue.length, failed: this.failed.size });
  }

  private async load(t: Tile): Promise<void> {
    const k = tileKey(t);
    this.running.add(k);
    try {
      const cached = await cacheGet<OsmPlace[]>(k, TTL);
      const places = cached ?? (await download(t));
      if (!cached) void cacheSet(k, places);
      this.done.add(k);
      this.onPlaces(places);
    } catch (e) {
      console.warn('No se pudo cargar la zona', k, e);
      this.failed.add(k);
    } finally {
      this.running.delete(k);
      this.pump();
    }
  }
}
