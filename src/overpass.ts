import type { Tags } from './classify';
import type { Bounds, LatLng } from './s2';
import { cacheGet, cacheSet } from './cache';
import { parseSchools, SCHOOLS_QUERY, type RawArea, type School } from './schools';

export interface OsmPlace extends LatLng {
  id: string;
  tags: Tags;
  /** In m², only for pools: it is what tells shared ones from those of a house. */
  area?: number;
}
export interface Area {
  places: OsmPlace[];
  schools: School[];
}

/** Fixed tiles make each area be requested once and reused. */
const TILE_ZOOM = 14;
const TTL = 14 * 24 * 3600 * 1000;
const CACHE_VERSION = 'v4';
/**
 * The main server (overpass-api.de) asks websites and apps not to use it, so
 * open instances are used. Dresel splits the world by continent and returns
 * nothing outside its own; private.coffee is worldwide and stays as a fallback.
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

/** Instances to try, most likely first. Border areas carry several. */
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
  // Single parking spaces are left out: there are thousands and they are never a place.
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
    `);out center tags qt;way[leisure=swimming_pool];out skel geom qt;${SCHOOLS_QUERY}`
  );
}

interface RawElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  geometry?: { lat: number; lon: number }[];
  tags?: Tags;
}

function areaOf(ring: { lat: number; lon: number }[]): number {
  const ky = 110_574;
  const kx = 111_320 * Math.cos((ring[0].lat * Math.PI) / 180);
  let twice = 0;
  for (let i = 1; i < ring.length; i++) {
    const [a, b] = [ring[i - 1], ring[i]].map((p) => [(p.lon - ring[0].lon) * kx, (p.lat - ring[0].lat) * ky]);
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return Math.round(Math.abs(twice) / 2);
}

export function parseElements(elements: RawElement[]): OsmPlace[] {
  const out: OsmPlace[] = [];
  const areas = new Map(elements.filter((e) => e.type === 'way' && !e.tags && e.geometry?.length).map((e) => [e.id, areaOf(e.geometry!)]));
  for (const e of elements) {
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    if (lat === undefined || lng === undefined || !e.tags) continue;
    const area = e.type === 'way' ? areas.get(e.id) : undefined;
    out.push({ id: `${e.type}/${e.id}`, lat, lng, tags: e.tags, ...(area === undefined ? {} : { area }) });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(endpoint: string, t: Tile): Promise<Area> {
  const res = await fetch(endpoint, {
    method: 'POST',
    body: new URLSearchParams({ data: query(t) }),
    signal: AbortSignal.timeout(75_000),
  });
  if (!res.ok) throw new Error(`Overpass answered ${res.status}`);
  // Some failures arrive as 200: as HTML (json() throws) or as partial data with a remark.
  const json = (await res.json()) as { elements: (RawElement & RawArea)[]; remark?: string };
  if (json.remark && /error|timed out/i.test(json.remark)) throw new Error(json.remark);
  const places = parseElements(json.elements);
  return { places, schools: parseSchools(json.elements, places) };
}

export async function download(t: Tile): Promise<Area> {
  const b = tileBounds(t);
  const endpoints = endpointsFor({ lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 });
  let error: unknown;
  for (let round = 0; round < 2; round++) {
    const failed = new Set<string>();
    for (const endpoint of endpoints) {
      try {
        const area = await ask(endpoint, t);
        if (area.places.length) return area;
      } catch (e) {
        error = e;
        failed.add(endpoint);
      }
    }
    // An empty result is only trusted if the most likely region or the worldwide instance confirms it.
    if (!failed.has(endpoints[0]) || !failed.has(GLOBAL)) return { places: [], schools: [] };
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
    private readonly onArea: (area: Area) => void,
    private readonly onState: (s: LoaderState) => void,
  ) {}

  /** Replaces the queue: whatever left the view is no longer requested. */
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
      const cached = await cacheGet<Area>(k, TTL);
      const area = cached ?? (await download(t));
      if (!cached) void cacheSet(k, area);
      this.done.add(k);
      this.onArea(area);
    } catch (e) {
      console.warn('Could not load the area', k, e);
      this.failed.add(k);
    } finally {
      this.running.delete(k);
      this.pump();
    }
  }
}
