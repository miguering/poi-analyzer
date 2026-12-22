import { afterEach, describe, expect, it, vi } from 'vitest';
import { gymReachable, summarize, toCandidate } from '../src/analysis';
import { classify } from '../src/classify';
import { parseCapture, parseFile, reviewedCells } from '../src/importer';
import { download, endpointsFor, parseElements, tileBounds, tilesFor } from '../src/overpass';
import { gymsFor, toNextGym } from '../src/rules';
import { cellAt, cellCenter, cellKey, parseKey } from '../src/s2';
import { l14Of, l17Of, Store, type Poi, type PoiType } from '../src/store';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const L14 = cellKey(cellAt({ lat: 36.7507, lng: -3.5179 }, 14));
/** Centre of the nth L17 inside the test L14. */
const inCell = (n: number) => {
  const c = parseKey(L14);
  return cellCenter({ level: 17, face: c.face, i: c.i * 8 + (n % 8), j: c.j * 8 + Math.floor(n / 8) });
};
const poi = (n: number, type: PoiType = 'stop', id = `p${n}-${type}`): Poi => ({ id, title: id, type, ...inCell(n) });

describe('rules', () => {
  it.each([[0, 0, 2], [1, 0, 1], [2, 1, 4], [5, 1, 1], [6, 2, 14], [19, 2, 1], [20, 3, 0], [40, 3, 0]])(
    '%i taken means %i gyms and %i missing',
    (n, gyms, missing) => {
      expect(gymsFor(n)).toBe(gyms);
      expect(toNextGym(n)).toBe(missing);
    },
  );
});

describe('store', () => {
  it('counts every stop and gym, and ignores Power Spots and Wayspots', () => {
    const s = new Store(memory());
    s.addPois([poi(0), poi(1), poi(2, 'powerspot'), poi(3, 'wayspot')]);
    expect(s.count(L14)).toBe(2);
    expect(s.isOccupied(l17Of(inCell(2)))).toBe(false);
  });

  it('two different POIs in the same L17 cell count as two', () => {
    const s = new Store(memory());
    s.addPois([...Array.from({ length: 13 }, (_, n) => poi(n)), poi(20, 'stop', 'a'), poi(20, 'gym', 'b')]);
    expect(s.count(L14)).toBe(15);
  });

  it('a cell marked by hand adds nothing if a POI already explains it', () => {
    const s = new Store(memory());
    s.toggleOccupied(l17Of(inCell(1)));
    s.toggleOccupied(l17Of(inCell(9)));
    expect(s.count(L14)).toBe(2);
    s.addPois([poi(1)]);
    expect(s.count(L14)).toBe(2);
  });

  it('a capture removes what is gone, only where it has looked', () => {
    const s = new Store(memory());
    const far = { ...poi(0, 'stop', 'far'), lat: 40 };
    s.addPois([poi(0, 'stop', 'stays'), poi(1, 'stop', 'gone'), poi(2, 'stop', 'manual-1'), far]);
    s.toggleOccupied(l17Of(inCell(5)));
    expect(s.count(L14)).toBe(4);
    expect(s.applyCapture([poi(0, 'gym', 'stays')], [L14])).toEqual({ added: 0, removed: 1 });
    expect([...s.pois.keys()]).toEqual(['stays', 'manual-1', 'far']);
    expect(s.count(L14)).toBe(2);
    expect(s.applyCapture([], [])).toEqual({ added: 0, removed: 0 });
    expect(s.pois.size).toBe(3);
  });

  it('what is marked as not in the game does not count, and importing again respects it', () => {
    const m = memory();
    const s = new Store(m);
    s.addPois([poi(0, 'stop', 'a'), poi(0, 'stop', 'b')]);
    s.toggleAbsent('b');
    expect(s.count(L14)).toBe(1);
    s.applyCapture([poi(0, 'stop', 'a'), poi(0, 'stop', 'b')], [L14]);
    expect(s.count(L14)).toBe(1);
    expect(new Store(m).count(L14)).toBe(1);
    s.toggleAbsent('b');
    expect(s.count(L14)).toBe(2);
  });

  it('data without a status does not overwrite a known one, and another tab catches up', () => {
    const m = memory();
    const s = new Store(m);
    const other = new Store(m);
    s.addPois([{ ...poi(0, 'wayspot', 'a'), game: 'POKESTOP INACTIVE' }]);
    s.addPois([poi(0, 'stop', 'a')]);
    expect(s.count(L14)).toBe(0);
    s.addPois([poi(1, 'stop', 'b')]);
    other.reload();
    expect(other.count(L14)).toBe(1);
  });

  it('the breakdown of a cell adds up to its count', () => {
    const s = new Store(memory());
    s.addPois([poi(0), poi(0, 'gym'), poi(1, 'powerspot'), poi(3, 'wayspot')]);
    s.toggleOccupied(l17Of(inCell(1)));
    s.toggleOccupied(l17Of(inCell(0)));
    const { pois, byHand } = s.counted(L14);
    expect([pois.length, byHand.length, s.count(L14)]).toEqual([2, 1, 3]);
  });

  it('restores what was saved and imports its own backup', () => {
    const disk = memory();
    const s = new Store(disk);
    s.addPois([poi(4)], [L14]);
    s.setMark('node/1', 'proposed');
    expect(new Store(disk).snapshot()).toEqual(s.snapshot());
    expect(parseFile(JSON.stringify(s.snapshot()))).toEqual(s.snapshot());
  });

  it('the route follows the marks and keeps order, title and draft', () => {
    const disk = memory();
    const s = new Store(disk);
    const at = (id: string) => ({ id, title: id, lat: 36.75, lng: -3.52 });
    for (const id of ['a', 'b', 'c']) s.setMark(id, 'pending', at(id));
    s.reorder([at('c'), at('a')]);
    s.updateStop('a', { title: 'Mural' });
    s.setDraft(at('a'), true);
    s.setMark('b', undefined);
    s.setMark('c', 'proposed');
    expect(s.stops('pending')).toEqual([{ ...at('a'), title: 'Mural', draft: true }]);
    expect(s.stops('proposed')).toEqual([at('c')]);
    expect(new Store(disk).route).toEqual(s.route);
    expect(parseFile(JSON.stringify(s.snapshot())).route).toEqual(s.route);
  });

  it('keeps drafts that are not favourites', () => {
    const disk = memory();
    const s = new Store(disk);
    s.setDraft({ id: 'a', title: 'a', lat: 36.75, lng: -3.52 }, true);
    expect([s.stops('pending').length, new Store(disk).drafts().length]).toEqual([0, 1]);
    s.setDraft(s.route[0], false);
    expect(s.route).toEqual([]);
  });

  it('keeps the spots placed by hand until they are deleted', () => {
    const disk = memory();
    const s = new Store(disk);
    const { id } = s.addOwn('Corner', { lat: 36.75, lng: -3.52 });
    s.setMark(id, 'pending');
    s.setMark(id, undefined);
    s.moveOwn(id, { lat: 36.76, lng: -3.5 });
    expect(new Store(disk).own()).toEqual([{ id, title: 'Corner', lat: 36.76, lng: -3.5 }]);
    s.removeStop(id);
    expect(new Store(disk).own()).toEqual([]);
  });

  it('adopts old marks and does not reopen what was already proposed', () => {
    const s = new Store(memory());
    const at = (id: string) => ({ id, title: id, lat: 36.75, lng: -3.52 });
    s.setMark('old', 'pending');
    s.adopt([at('old'), at('unmarked')]);
    expect(s.route).toEqual([at('old')]);
    s.setMark('old', 'proposed');
    s.receive([at('old'), at('new')]);
    expect(s.stops('pending')).toEqual([at('new')]);
  });

  it('starts even if the saved data is broken', () => {
    expect(new Store({ getItem: () => '{', setItem: () => {} }).pois.size).toBe(0);
  });
});

describe('classification', () => {
  it.each([
    [{ leisure: 'playground' }, 'high'],
    [{ amenity: 'bench' }, 'low'],
    [{ amenity: 'bench', inscription: 'A Lorca' }, 'medium'],
    [{ amenity: 'waste_basket' }, 'low'],
    [{ amenity: 'school', name: 'CEIP' }, 'no'],
    [{ leisure: 'pitch', access: 'private' }, 'medium'],
    [{ leisure: 'pitch', access: 'no' }, 'no'],
    [{ leisure: 'garden', access: 'private', 'garden:type': 'residential' }, 'no'],
    [{ leisure: 'swimming_pool', access: 'private' }, 'low'],
    [{ leisure: 'swimming_pool', access: 'customers' }, 'medium'],
    [{ leisure: 'swimming_pool', access: 'yes' }, 'high'],
    [{ amenity: 'parking', access: 'private' }, 'no'],
    [{ tourism: 'artwork', access: 'private' }, 'low'],
    [{ amenity: 'cafe' }, 'medium'],
    [{ amenity: 'fast_food' }, 'medium'],
    [{ amenity: 'restaurant', brand: "McDonald's" }, 'low'],
    [{ something: 'odd' }, 'low'],
  ])('%o is %s', (tags, level) => {
    expect(classify(tags as unknown as Record<string, string>).level).toBe(level);
  });
});

describe('pools', () => {
  it('tells shared ones by their size', () => {
    const M = 1 / 110_574;
    const pool = (id: number, side: number) => [
      { type: 'way', id, center: { lat: 0, lon: 0 }, tags: { leisure: 'swimming_pool', access: 'private' } },
      { type: 'way', id, geometry: [[0, 0], [side, 0], [side, side], [0, side], [0, 0]].map(([x, y]) => ({ lat: y * M, lon: x * M })) },
    ];
    const found = parseElements([...pool(1, 6), ...pool(2, 12)]);
    expect(found.map((p) => classify(p.tags, p.area).level)).toEqual(['low', 'medium']);
  });
});

describe('cell analysis', () => {
  it('a gym is reachable only with enough different gaps', () => {
    const s = new Store(memory());
    const place = (n: number, id: string) => toCandidate({ id, tags: { leisure: 'park' }, ...inCell(n) });
    const [same] = summarize([L14], [place(0, 'a'), place(0, 'b')], s);
    expect(same).toMatchObject({ freeWithCandidates: 1, missing: 2 });
    expect(gymReachable(same)).toBe(false);
    expect(gymReachable(summarize([L14], [place(0, 'a'), place(1, 'b')], s)[0])).toBe(true);
  });
});

describe('import', () => {
  it('reads GeoJSON, quoted CSV and lists', () => {
    const geo = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'A', type: 'gym' }, geometry: { type: 'Point', coordinates: [-3.5, 36.7] } }] };
    expect(parseFile(JSON.stringify(geo)).pois[0]).toMatchObject({ title: 'A', type: 'gym', lat: 36.7, lng: -3.5 });
    expect(parseFile('name,lat,lng\n"Plaza, la ""grande""",36.7,-3.5').pois[0]).toMatchObject({ title: 'Plaza, la "grande"', lat: 36.7 });
    expect(parseFile('nombre;lat;lng\n;36.7;-3.5').pois).toHaveLength(1);
    expect(parseFile('[{"lat":999,"lng":0}]').pois).toHaveLength(0);
  });

  it('only treats cells seen whole as reviewed', () => {
    const c = inCell(27);
    const around = (d: number) => ({ south: c.lat - d, north: c.lat + d, west: c.lng - d, east: c.lng + d });
    expect(reviewedCells([around(0.02)])).toContain(L14);
    expect(reviewedCells([around(0.001)])).toEqual([]);
  });

  it('rejects messages that are not captures', () => {
    expect(parseCapture({ pois: 'x' })).toBeUndefined();
    expect(parseCapture(null)).toBeUndefined();
  });
});

describe('Overpass', () => {
  it('tiles contain the requested point', () => {
    const p = { lat: 36.7507, lng: -3.5179 };
    const [t] = tilesFor({ south: p.lat, north: p.lat, west: p.lng, east: p.lng });
    const b = tileBounds(t);
    expect(p.lat > b.south && p.lat < b.north && p.lng > b.west && p.lng < b.east).toBe(true);
  });
  it('uses the centre of ways and relations and skips what has no position', () => {
    const out = parseElements([
      { type: 'way', id: 1, center: { lat: 1, lon: 2 }, tags: { a: 'b' } },
      { type: 'node', id: 2, tags: { a: 'b' } },
    ]);
    expect(out).toEqual([{ id: 'way/1', lat: 1, lng: 2, tags: { a: 'b' } }]);
    expect(l14Of(l17Of(out[0]))).toMatch(/^14\//);
  });

  it.each([
    ['Motril', 36.75, -3.52, 'api/'],
    ['Canary Islands', 28.1, -15.4, 'api-af/'],
    ['New York', 40.7, -74, 'api-na/'],
    ['Buenos Aires', -34.6, -58.4, 'api-sa/'],
    ['Tokyo', 35.7, 139.7, 'api-as/'],
    ['Sydney', -33.9, 151.2, 'api-oc/'],
  ])('picks the region of %s', (_, lat, lng, path) => {
    expect(endpointsFor({ lat, lng })[0]).toContain(`/${path}`);
  });

  describe('with failing servers', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const [tile] = tilesFor({ south: 36.75, north: 36.75, west: -3.52, east: -3.52 });
    const serve = (reply: (url: string) => Response) => vi.stubGlobal('fetch', vi.fn(async (u: string) => reply(u)));
    const data = '{"elements":[{"type":"node","id":1,"lat":1,"lon":2,"tags":{"a":"b"}}]}';

    it('moves on if one answers HTML with status 200', async () => {
      serve((u) => new Response(u.includes('private.coffee') ? data : '<html>error</html>'));
      expect((await download(tile)).places).toHaveLength(1);
    });
    it('does not treat an area as empty when nobody reliable has answered', async () => {
      vi.useFakeTimers();
      serve((u) => (u.includes('api-af') ? new Response('{"elements":[]}') : new Response('', { status: 504 })));
      const result = expect(download(tile)).rejects.toThrow('504');
      await vi.runAllTimersAsync();
      await result;
    });
  });
});
