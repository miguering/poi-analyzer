import { t } from './i18n';
import { upgradeMarks } from './legacy';
import { parseStop } from './route';
import { cellKey, cellRing, cover, type Bounds } from './s2';
import { MARKS, POI_TYPES, type Mark, type Poi, type PoiType, type Snapshot } from './store';

/** What the capture script sends from Wayfarer. */
export interface Capture {
  pois: Poi[];
  /** Areas seen up close, where the map shows every POI. */
  views: Bounds[];
  /** Script version; those before 0.4.0 do not send it. */
  script?: string;
}

/** The one in public/wayfarer.user.js; a test checks that they match. */
export const SCRIPT_VERSION = '0.8.0';
/** Older ones miss the status of each stop. Later releases that do not need reinstalling leave this alone. */
const SCRIPT_MIN = '0.4.0';
export const isOldScript = (v: string) => v.localeCompare(SCRIPT_MIN, 'en', { numeric: true }) < 0;

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function typeFrom(v: unknown): PoiType {
  const s = String(v ?? '').toLowerCase();
  if (s in POI_TYPES) return s as PoiType;
  if (/gym|gimnasio/.test(s)) return 'gym';
  if (/power/.test(s)) return 'powerspot';
  return 'stop';
}

function toPoi(o: Record<string, unknown>, lat: number, lng: number): Poi | undefined {
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return undefined;
  const id = o.id ?? o.guid ?? o.poiId ?? `${lat.toFixed(6)},${lng.toFixed(6)}`;
  const title = o.title ?? o.name ?? o.nombre ?? o.titulo ?? t('Unnamed');
  const poi: Poi = { id: String(id), title: String(title).slice(0, 200), lat, lng, type: typeFrom(o.type ?? o.tipo) };
  if (typeof o.game === 'string') poi.game = o.game.slice(0, 200);
  if (typeof o.absent === 'boolean') poi.absent = o.absent;
  return poi;
}

function fromObject(v: unknown): Poi | undefined {
  const o = rec(v);
  if (o.type === 'Feature') {
    const g = rec(o.geometry);
    if (g.type !== 'Point' || !Array.isArray(g.coordinates)) return undefined;
    return toPoi({ ...rec(o.properties), id: o.id ?? rec(o.properties).id }, num(g.coordinates[1]), num(g.coordinates[0]));
  }
  return toPoi(o, num(o.lat ?? o.latitude ?? o.latitud), num(o.lng ?? o.lon ?? o.longitude ?? o.longitud));
}

const clean = <T>(xs: (T | undefined)[]) => xs.filter((x): x is T => x !== undefined);

/** L14 cells whole inside some seen area: only there is a gap really a gap. */
export function reviewedCells(views: Bounds[]): string[] {
  const out = new Set<string>();
  for (const b of views) {
    for (const c of cover(b, 14, 200) ?? []) {
      const inside = cellRing(c).every(([lng, lat]) => lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east);
      if (inside) out.add(cellKey(c));
    }
  }
  return [...out];
}

export function parseCapture(v: unknown): Capture | undefined {
  const o = rec(v);
  if (!Array.isArray(o.pois) || !Array.isArray(o.views)) return undefined;
  const views = o.views.map((b) => {
    const r = rec(b);
    return { south: num(r.south), west: num(r.west), north: num(r.north), east: num(r.east) };
  });
  return {
    pois: clean(o.pois.map(fromObject)),
    views: views.filter((b) => Object.values(b).every(Number.isFinite)),
    ...(typeof o.script === 'string' ? { script: o.script.slice(0, 20) } : {}),
  };
}

const KEY_RE = /^(\d+)\/[0-5]\/\d+\/\d+$/;
const keysAt = (v: unknown, level: number) =>
  Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && KEY_RE.exec(k)?.[1] === String(level)) : [];

function parseSnapshot(o: Record<string, unknown>): Snapshot {
  const marks = Object.entries(upgradeMarks(o.marks)).filter((e): e is [string, Mark] => String(e[1]) in MARKS);
  return {
    version: 1,
    pois: clean((Array.isArray(o.pois) ? o.pois : []).map(fromObject)),
    occupied: keysAt(o.occupied, 17),
    reviewed: keysAt(o.reviewed, 14),
    game: keysAt(o.game, 14),
    marks: Object.fromEntries(marks),
    route: clean((Array.isArray(o.route) ? o.route : []).map(parseStop)),
  };
}

function parseCsv(text: string): Poi[] {
  const rows = text.trim().split(/\r?\n/);
  const sep = rows[0].includes(';') ? ';' : rows[0].includes('\t') ? '\t' : ',';
  const split = (line: string) => {
    const cells = [''];
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"' && quoted && line[i + 1] === '"') {
        cells[cells.length - 1] += '"';
        i++;
      } else if (c === '"') quoted = !quoted;
      else if (c === sep && !quoted) cells.push('');
      else cells[cells.length - 1] += c;
    }
    return cells.map((x) => x.trim());
  };
  const head = split(rows[0]).map((h) => h.toLowerCase());
  return clean(rows.slice(1).map((r) => fromObject(Object.fromEntries(split(r).map((v, i) => [head[i], v])))));
}

/** Accepts this app's backups, captures, GeoJSON, JSON lists and CSV with lat and lng. */
export function parseFile(text: string): Snapshot {
  const empty: Snapshot = { version: 1, pois: [], occupied: [], reviewed: [], marks: {}, route: [] };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ...empty, pois: parseCsv(text) };
  }
  const o = rec(json);
  if (Array.isArray(o.views)) {
    const c = parseCapture(json);
    return c ? { ...empty, pois: c.pois, reviewed: reviewedCells(c.views) } : empty;
  }
  if (o.version === 1) return parseSnapshot(o);
  const list = Array.isArray(json) ? json : Array.isArray(o.features) ? o.features : Array.isArray(o.pois) ? o.pois : [];
  return { ...empty, pois: clean(list.map(fromObject)) };
}

