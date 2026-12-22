/**
 * Minimal S2 geometry: just enough to draw and count cells.
 * A cell is identified by face, i, j at its own level, so its parent is
 * obtained by shifting bits. The tests compare it with nodes2ts.
 */
export interface Cell {
  face: number;
  i: number;
  j: number;
  level: number;
}
export interface LatLng {
  lat: number;
  lng: number;
}
export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

type Vec3 = [number, number, number];
const RAD = Math.PI / 180;

function toXYZ({ lat, lng }: LatLng): Vec3 {
  const c = Math.cos(lat * RAD);
  return [c * Math.cos(lng * RAD), c * Math.sin(lng * RAD), Math.sin(lat * RAD)];
}

function fromXYZ([x, y, z]: Vec3): LatLng {
  return { lat: Math.atan2(z, Math.hypot(x, y)) / RAD, lng: Math.atan2(y, x) / RAD };
}

function xyzToFaceUV([x, y, z]: Vec3): [number, number, number] {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (ax >= ay && ax >= az) return x > 0 ? [0, y / x, z / x] : [3, z / x, y / x];
  if (ay >= az) return y > 0 ? [1, -x / y, z / y] : [4, z / y, -x / y];
  return z > 0 ? [2, -x / z, -y / z] : [5, -y / z, -x / z];
}

function faceUVToXYZ(face: number, u: number, v: number): Vec3 {
  switch (face) {
    case 0:
      return [1, u, v];
    case 1:
      return [-u, 1, v];
    case 2:
      return [-u, -v, 1];
    case 3:
      return [-1, -v, -u];
    case 4:
      return [v, -1, -u];
    default:
      return [v, u, -1];
  }
}

const uvToST = (u: number) => (u >= 0 ? 0.5 * Math.sqrt(1 + 3 * u) : 1 - 0.5 * Math.sqrt(1 - 3 * u));
const stToUV = (s: number) => (s >= 0.5 ? (4 * s * s - 1) / 3 : (1 - 4 * (1 - s) * (1 - s)) / 3);

export function cellAt(p: LatLng, level: number): Cell {
  const [face, u, v] = xyzToFaceUV(toXYZ(p));
  const size = 2 ** level;
  const idx = (t: number) => Math.min(size - 1, Math.max(0, Math.floor(uvToST(t) * size)));
  return { face, i: idx(u), j: idx(v), level };
}

export function parent(c: Cell, level: number): Cell {
  const f = 2 ** (c.level - level);
  return { face: c.face, i: Math.floor(c.i / f), j: Math.floor(c.j / f), level };
}

export const cellKey = (c: Cell) => `${c.level}/${c.face}/${c.i}/${c.j}`;

export function parseKey(key: string): Cell {
  const [level, face, i, j] = key.split('/').map(Number);
  return { level, face, i, j };
}

function pointST(c: Cell, di: number, dj: number): LatLng {
  const size = 2 ** c.level;
  return fromXYZ(faceUVToXYZ(c.face, stToUV((c.i + di) / size), stToUV((c.j + dj) / size)));
}

export const cellCenter = (c: Cell) => pointST(c, 0.5, 0.5);

/** Closed ring [lng, lat], continuous even if the cell crosses the antimeridian. */
export function cellRing(c: Cell): [number, number][] {
  const base = cellCenter(c).lng;
  return [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ].map(([a, b]) => {
    const p = pointST(c, a, b);
    let lng = p.lng;
    if (lng - base > 180) lng -= 360;
    if (lng - base < -180) lng += 360;
    return [lng, p.lat];
  });
}

/** The eight neighbours. At the edge of a face, the outer point falls on the adjacent face. */
function neighbours(c: Cell): Cell[] {
  const out: Cell[] = [];
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      if (di || dj) out.push(cellAt(pointST(c, di + 0.5, dj + 0.5), c.level));
    }
  }
  return out;
}

const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;

/** Cells touching the rectangle, or null if there would be more than `max`. */
export function cover(b: Bounds, level: number, max: number): Cell[] | null {
  const mid = { lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 };
  const start = cellAt({ lat: mid.lat, lng: wrap(mid.lng) }, level);
  const seen = new Set([cellKey(start)]);
  const queue = [start];
  const out: Cell[] = [];
  while (queue.length) {
    const c = queue.pop()!;
    const ring = cellRing(c);
    const lats = ring.map((p) => p[1]);
    const shift = Math.round((mid.lng - ring[0][0]) / 360) * 360;
    const lngs = ring.map((p) => p[0] + shift);
    const touches =
      Math.max(...lats) >= b.south &&
      Math.min(...lats) <= b.north &&
      Math.max(...lngs) >= b.west &&
      Math.min(...lngs) <= b.east;
    if (!touches) continue;
    out.push(c);
    if (out.length > max) return null;
    for (const n of neighbours(c)) {
      const k = cellKey(n);
      if (!seen.has(k)) {
        seen.add(k);
        queue.push(n);
      }
    }
  }
  return out;
}

const IJ_TO_POS = [
  [0, 1, 3, 2],
  [0, 3, 1, 2],
  [2, 3, 1, 0],
  [2, 1, 3, 0],
];
const POS_TO_ORIENTATION = [1, 0, 0, 3];

/** Cells of a finer level inside this one. */
export function children(c: Cell, level: number): Cell[] {
  const f = 2 ** (level - c.level);
  return Array.from({ length: f * f }, (_, n) => ({ face: c.face, level, i: c.i * f + Math.floor(n / f), j: c.j * f + (n % f) }));
}

/** Standard 64-bit S2 id. */
export function cellId(c: Cell): bigint {
  let orientation = c.face & 1;
  let pos = 0n;
  for (let k = c.level - 1; k >= 0; k--) {
    const ij = (((c.i >> k) & 1) << 1) | ((c.j >> k) & 1);
    const p = IJ_TO_POS[orientation][ij];
    pos = (pos << 2n) | BigInt(p);
    orientation ^= POS_TO_ORIENTATION[p];
  }
  const lsb = 1n << BigInt(2 * (30 - c.level));
  return (BigInt(c.face) << 61n) + pos * lsb * 2n + lsb;
}

/** Standard S2 token in hexadecimal, the one other tools use. */
export const cellToken = (c: Cell): string => cellId(c).toString(16).padStart(16, '0').replace(/0+$/, '');

/** Distance in metres. */
export function distance(a: LatLng, b: LatLng): number {
  const s1 = Math.sin(((b.lat - a.lat) * RAD) / 2);
  const s2 = Math.sin(((b.lng - a.lng) * RAD) / 2);
  const h = s1 * s1 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * s2 * s2;
  return 12742017.6 * Math.asin(Math.sqrt(h));
}
