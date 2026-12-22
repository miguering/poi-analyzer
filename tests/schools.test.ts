import { describe, expect, it } from 'vitest';
import { SCHOOL_WHY, toCandidate } from '../src/analysis';
import { parseSchools, SchoolIndex, type RawArea } from '../src/schools';

const M = 1 / 111_000;
const at = (x: number, y: number) => ({ lat: 36.75 + y * M, lng: -3.52 + x * M });
const pt = (x: number, y: number) => ({ lat: 36.75 + y * M, lon: -3.52 + x * M });
const box = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1), pt(x0, y0)];
const way = (id: number, tags: Record<string, string>, geometry = box(0, 0, 100, 100)): RawArea => ({ type: 'way', id, tags, geometry });
const place = (x: number, y: number, tags: Record<string, string>) => ({ id: `node/${x}`, ...at(x, y), tags });
const index = (elements: RawArea[], places: ReturnType<typeof place>[] = []) => {
  const i = new SchoolIndex();
  i.add(parseSchools(elements, places));
  return i;
};

describe('school grounds', () => {
  it('makes what is inside not eligible, fence included, and leaves the street alone', () => {
    const i = index([way(1, { amenity: 'school', name: 'CEIP' })]);
    expect(toCandidate(place(50, 50, { leisure: 'pitch' }), i)).toMatchObject({ school: 'CEIP', verdict: { level: 'no', why: SCHOOL_WHY, category: 'sport' } });
    expect(i.at(at(101, 50))?.name).toBe('CEIP');
    expect(toCandidate(place(110, 50, { leisure: 'playground' }), i).verdict.level).toBe('high');
  });

  it('joins relations drawn in pieces and respects their holes', () => {
    const side = (a: [number, number], b: [number, number], role = 'outer') => ({ type: 'way', role, geometry: [pt(...a), pt(...b)] });
    const members = [side([0, 0], [100, 0]), side([100, 100], [100, 0]), side([100, 100], [0, 100]), side([0, 0], [0, 100]), { type: 'way', role: 'inner', geometry: box(40, 40, 60, 60) }];
    const grounds = index([{ type: 'relation', id: 1, tags: { amenity: 'school' }, members }]);
    expect([grounds.at(at(20, 50)), grounds.at(at(50, 50))].map(Boolean)).toEqual([true, false]);
    const building = index([{ type: 'relation', id: 1, tags: { building: 'school' }, members }]);
    expect(building.at(at(50, 50))).toBeDefined();
  });

  it('ignores universities, academies and campuses with no school for minors', () => {
    const campus = way(1, { landuse: 'education' });
    expect(index([way(1, { amenity: 'university', building: 'school' })]).at(at(50, 50))).toBeUndefined();
    expect(index([way(1, { building: 'school' })], [place(20, 20, { amenity: 'music_school' })]).at(at(50, 50))).toBeUndefined();
    expect(index([campus]).at(at(50, 50))).toBeUndefined();
    expect(index([campus], [place(20, 20, { amenity: 'school' })]).at(at(50, 50))).toBeDefined();
    expect(index([campus], [place(20, 20, { amenity: 'school' }), place(30, 30, { amenity: 'university' })]).at(at(50, 50))).toBeUndefined();
  });

  it('skips lines that enclose nothing', () => {
    expect(parseSchools([way(1, { amenity: 'school' }, [pt(0, 0), pt(9, 9)])], [])).toEqual([]);
  });
});
