import { distance, type LatLng } from './s2';

/** A place chosen to visit. Keeps its own data so that it works without coverage. */
export interface Stop extends LatLng {
  id: string;
  title: string;
  /** It already has a draft in Wayfarer. */
  draft?: boolean;
}

/** Placed by the user, not taken from OpenStreetMap. The first ones were saved as “punto”. */
export const OWN_ID = 'own/';
export const isOwn = (s: Pick<Stop, 'id'>) => s.id.startsWith(OWN_ID) || s.id.startsWith('punto/');

/** Google allows 9 waypoints plus the destination. */
export const GOOGLE_MAX = 10;
const TITLE_MAX = 200;

export function parseStop(v: unknown): Stop | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { id, title, lat, lng, draft } = v as Record<string, unknown>;
  if (typeof id !== 'string' || !id || typeof title !== 'string') return undefined;
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return undefined;
  return { id, title: title.slice(0, TITLE_MAX), lat, lng, ...(draft === true ? { draft } : {}) };
}

export const length = (stops: LatLng[]) =>
  stops.reduce((sum, p, i) => (i ? sum + distance(stops[i - 1], p) : 0), 0);

/** Short walking route: nearest neighbour first, then crossings are undone (2-opt). */
export function sortRoute<T extends LatLng>(stops: T[], from: LatLng): T[] {
  const left = [...stops];
  const out: T[] = [];
  let at = from;
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) if (distance(at, left[i]) < distance(at, left[best])) best = i;
    [at] = left.splice(best, 1);
    out.push(at as T);
  }
  const d = (a: LatLng, b: LatLng | undefined) => (b ? distance(a, b) : 0);
  for (let better = true, rounds = 0; better && rounds < 20; rounds++) {
    better = false;
    for (let i = 0; i < out.length - 1; i++) {
      const before = i ? out[i - 1] : from;
      for (let j = i + 1; j < out.length; j++) {
        const gain = d(before, out[i]) + d(out[j], out[j + 1]) - d(before, out[j]) - d(out[i], out[j + 1]);
        if (gain < 0.01) continue;
        out.splice(i, j - i + 1, ...out.slice(i, j + 1).reverse());
        better = true;
      }
    }
  }
  return out;
}

const at = (p: LatLng) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;

export const directionsUrl = (p: LatLng) => `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${at(p)}`;

/** Without an origin, Google Maps starts from wherever you are. */
export function googleRouteUrl(stops: LatLng[]): string {
  const some = stops.slice(0, GOOGLE_MAX);
  const via = some.slice(0, -1).map(at).join('|');
  return directionsUrl(some[some.length - 1]) + (via ? `&waypoints=${encodeURIComponent(via)}` : '');
}

const xml = (s: string) =>
  s
    // XML 1.0 does not allow control characters, not even escaped.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** KML for Google My Maps, Google Earth, Organic Maps or OsmAnd. */
export function toKml(stops: Stop[], name: string): string {
  const marks = stops.map(
    (s, i) =>
      `<Placemark><name>${xml(`${i + 1}. ${s.title}`)}</name><description>${xml(at(s))}</description>` +
      `<Point><coordinates>${s.lng.toFixed(6)},${s.lat.toFixed(6)}</coordinates></Point></Placemark>`,
  );
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    `<name>${xml(name)}</name>\n${marks.join('\n')}\n</Document></kml>\n`
  );
}

// ---------- Link to send the route to a phone ----------

async function pipe(data: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer());
}

/** The route travels after the hash of the URL, which the browser never sends to the server. */
export async function encodeRoute(stops: Stop[]): Promise<string> {
  const rows = stops.map((s) => [s.id, s.title, Number(s.lat.toFixed(6)), Number(s.lng.toFixed(6)), s.draft ? 1 : 0]);
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify(rows)), new CompressionStream('deflate-raw'));
  let raw = '';
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function decodeRoute(code: string): Promise<Stop[]> {
  try {
    const raw = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = await pipe(Uint8Array.from(raw, (c) => c.charCodeAt(0)), new DecompressionStream('deflate-raw'));
    const rows: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => (Array.isArray(r) ? parseStop({ id: r[0], title: r[1], lat: r[2], lng: r[3], draft: r[4] === 1 }) : undefined))
      .filter((s): s is Stop => s !== undefined);
  } catch {
    return [];
  }
}
