import type { Tags } from './classify';
import type { LatLng } from './s2';

/**
 * Wayfarer rejects whatever is on the property of a school for minors, fence and
 * façade included: preschools, primary and secondary schools, and child care.
 * Universities, language schools and other adult education are not affected.
 */
const MINORS = /^(school|kindergarten|childcare)$/;
const ADULTS = /^(college|university)$/;
/** `building=school` is also used for the premises of these. */
const OTHER_TEACHING = /^(college|university|language_school|music_school|prep_school|driving_school)$/;
/** The fence belongs to the school, and hand-drawn outlines are off by a little. */
const MARGIN_M = 2;

type Point = [lng: number, lat: number];
export interface School {
  id: string;
  name: string;
  /** Pieces of the outline. They need not be joined: a ray only counts crossings. */
  lines: Point[][];
}

export interface RawArea {
  type: string;
  id: number;
  tags?: Tags;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[];
}

/** Part of an Overpass query: school grounds and buildings, plus campuses that may hold one. */
export const SCHOOLS_QUERY =
  '(wr[amenity~"^(school|kindergarten|childcare)$"];wr[building~"^(school|kindergarten)$"];wr[landuse=education];);out geom qt;';

const round = (n: number) => Number(n.toFixed(6));
const toLine = (g: { lat: number; lon: number }[] | undefined): Point[] => (g ?? []).filter(Boolean).map((p) => [round(p.lon), round(p.lat)]);
const isClosed = (l: Point[]) => l.length > 3 && l[0][0] === l[l.length - 1][0] && l[0][1] === l[l.length - 1][1];

export function isInside(p: LatLng, { lines }: Pick<School, 'lines'>): boolean {
  const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110_574;
  let inside = false;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      // Metres from the point, which sits at the origin.
      const ax = (line[i - 1][0] - p.lng) * kx;
      const ay = (line[i - 1][1] - p.lat) * ky;
      const bx = (line[i][0] - p.lng) * kx;
      const by = (line[i][1] - p.lat) * ky;
      const dx = bx - ax;
      const dy = by - ay;
      const along = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(ax + along * dx, ay + along * dy) <= MARGIN_M) return true;
      if (ay > 0 !== by > 0 && ax - (ay * dx) / dy > 0) inside = !inside;
    }
  }
  return inside;
}

/** `places` are the points already known in the same area, to tell a school campus from a university one. */
export function parseSchools(elements: RawArea[], places: (LatLng & { tags: Tags })[]): School[] {
  const schools: School[] = [];
  const campuses: School[] = [];
  const has = (area: School, test: RegExp) => places.some((p) => test.test(p.tags.amenity ?? '') && isInside(p, area));
  for (const { type, id, tags = {}, geometry, members } of elements) {
    if (!geometry && !members) continue;
    const { amenity = '', building = '' } = tags;
    const minors = MINORS.test(amenity) || (!amenity && MINORS.test(building));
    if (!minors && tags.landuse !== 'education') continue;
    let lines: Point[][];
    if (members) {
      // The courtyard of a school building is still the school; a hole in its grounds is not.
      lines = members.filter((m) => m.type === 'way' && (m.role !== 'inner' || !tags.building)).map((m) => toLine(m.geometry));
    } else {
      lines = [toLine(geometry)];
      if (!isClosed(lines[0])) continue;
    }
    lines = lines.filter((l) => l.length > 1);
    if (!lines.length) continue;
    const area = { id: `${type}/${id}`, name: tags.name ?? '', lines };
    if (!minors) campuses.push(area);
    else if (amenity || has(area, MINORS) || !has(area, OTHER_TEACHING)) schools.push(area);
  }
  for (const campus of campuses) {
    const holdsSchool = has(campus, MINORS) || schools.some(({ lines: [[[lng, lat]]] }) => isInside({ lat, lng }, campus));
    if (holdsSchool && !has(campus, ADULTS)) schools.push(campus);
  }
  return schools;
}

/** Schools seen so far. They come tile by tile, whole even if they stick out of it. */
export class SchoolIndex {
  private readonly all = new Map<string, School & { south: number; north: number; west: number; east: number }>();

  /** Returns whether any of them is new. */
  add(schools: School[]): boolean {
    const before = this.all.size;
    const pad = 0.0001;
    for (const s of schools) {
      if (this.all.has(s.id)) continue;
      const lngs = s.lines.flatMap((l) => l.map((p) => p[0]));
      const lats = s.lines.flatMap((l) => l.map((p) => p[1]));
      const box = { south: Math.min(...lats) - pad, north: Math.max(...lats) + pad, west: Math.min(...lngs) - pad, east: Math.max(...lngs) + pad };
      this.all.set(s.id, { ...s, ...box });
    }
    return this.all.size > before;
  }

  /** The school the point belongs to, preferring one with a name. */
  at(p: LatLng): School | undefined {
    let found: School | undefined;
    for (const s of this.all.values()) {
      if (p.lat < s.south || p.lat > s.north || p.lng < s.west || p.lng > s.east || !isInside(p, s)) continue;
      if (s.name) return s;
      found ??= s;
    }
    return found;
  }
}
