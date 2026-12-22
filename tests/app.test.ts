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
/** Centro de la enésima L17 dentro de la L14 de prueba. */
const inCell = (n: number) => {
  const c = parseKey(L14);
  return cellCenter({ level: 17, face: c.face, i: c.i * 8 + (n % 8), j: c.j * 8 + Math.floor(n / 8) });
};
const poi = (n: number, type: PoiType = 'stop', id = `p${n}-${type}`): Poi => ({ id, title: id, type, ...inCell(n) });

describe('reglas', () => {
  it.each([[0, 0, 2], [1, 0, 1], [2, 1, 4], [5, 1, 1], [6, 2, 14], [19, 2, 1], [20, 3, 0], [40, 3, 0]])(
    'con %i ocupadas hay %i gimnasios y faltan %i',
    (n, gyms, missing) => {
      expect(gymsFor(n)).toBe(gyms);
      expect(toNextGym(n)).toBe(missing);
    },
  );
});

describe('almacén', () => {
  it('cuenta cada parada y gimnasio, e ignora nodos energéticos y wayspots', () => {
    const s = new Store(memory());
    s.addPois([poi(0), poi(1), poi(2, 'powerspot'), poi(3, 'wayspot')]);
    expect(s.count(L14)).toBe(2);
    expect(s.isOccupied(l17Of(inCell(2)))).toBe(false);
  });

  it('dos POIs distintos en la misma celda L17 cuentan como dos', () => {
    const s = new Store(memory());
    s.addPois([...Array.from({ length: 13 }, (_, n) => poi(n)), poi(20, 'stop', 'a'), poi(20, 'gym', 'b')]);
    expect(s.count(L14)).toBe(15);
  });

  it('una celda marcada a mano no suma si ya hay un POI que la explica', () => {
    const s = new Store(memory());
    s.toggleOccupied(l17Of(inCell(1)));
    s.toggleOccupied(l17Of(inCell(9)));
    expect(s.count(L14)).toBe(2);
    s.addPois([poi(1)]);
    expect(s.count(L14)).toBe(2);
  });

  it('una captura corrige lo que ya no está, solo donde ha mirado', () => {
    const s = new Store(memory());
    const far = { ...poi(0, 'stop', 'lejos'), lat: 40 };
    s.addPois([poi(0, 'stop', 'sigue'), poi(1, 'stop', 'borrada'), poi(2, 'stop', 'manual-1'), far]);
    s.toggleOccupied(l17Of(inCell(5)));
    expect(s.count(L14)).toBe(4);
    expect(s.applyCapture([poi(0, 'gym', 'sigue')], [L14])).toEqual({ added: 0, removed: 1 });
    expect([...s.pois.keys()]).toEqual(['sigue', 'manual-1', 'lejos']);
    expect(s.count(L14)).toBe(2);
    expect(s.applyCapture([], [])).toEqual({ added: 0, removed: 0 });
    expect(s.pois.size).toBe(3);
  });

  it('lo marcado como fuera del juego no cuenta, y volver a importar lo respeta', () => {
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

  it('un dato sin estado no pisa el estado conocido, y otra pestaña se pone al día', () => {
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

  it('el desglose de una celda suma lo mismo que su recuento', () => {
    const s = new Store(memory());
    s.addPois([poi(0), poi(0, 'gym'), poi(1, 'powerspot'), poi(3, 'wayspot')]);
    s.toggleOccupied(l17Of(inCell(1)));
    s.toggleOccupied(l17Of(inCell(0)));
    const { pois, byHand } = s.counted(L14);
    expect([pois.length, byHand.length, s.count(L14)]).toEqual([2, 1, 3]);
  });

  it('recupera lo guardado y reimporta su propia copia', () => {
    const disk = memory();
    const s = new Store(disk);
    s.addPois([poi(4)], [L14]);
    s.setMark('node/1', 'propuesto');
    expect(new Store(disk).snapshot()).toEqual(s.snapshot());
    expect(parseFile(JSON.stringify(s.snapshot()))).toEqual(s.snapshot());
  });

  it('la ruta sigue a las marcas y conserva orden, título y borrador', () => {
    const disk = memory();
    const s = new Store(disk);
    const at = (id: string) => ({ id, title: id, lat: 36.75, lng: -3.52 });
    for (const id of ['a', 'b', 'c']) s.setMark(id, 'pendiente', at(id));
    s.reorder([at('c'), at('a')]);
    s.updateStop('a', { title: 'Mural', draft: true });
    s.setMark('b', undefined);
    s.setMark('c', 'propuesto');
    expect(s.stops('pendiente')).toEqual([{ ...at('a'), title: 'Mural', draft: true }]);
    expect(s.stops('propuesto')).toEqual([at('c')]);
    expect(new Store(disk).route).toEqual(s.route);
    expect(parseFile(JSON.stringify(s.snapshot())).route).toEqual(s.route);
  });

  it('recupera marcas antiguas y no reabre lo ya propuesto', () => {
    const s = new Store(memory());
    const at = (id: string) => ({ id, title: id, lat: 36.75, lng: -3.52 });
    s.setMark('vieja', 'pendiente');
    s.adopt([at('vieja'), at('sin marca')]);
    expect(s.route).toEqual([at('vieja')]);
    s.setMark('vieja', 'propuesto');
    s.receive([at('vieja'), at('nueva')]);
    expect(s.stops('pendiente')).toEqual([at('nueva')]);
  });

  it('arranca aunque los datos guardados estén rotos', () => {
    expect(new Store({ getItem: () => '{', setItem: () => {} }).pois.size).toBe(0);
  });
});

describe('clasificación', () => {
  it.each([
    [{ leisure: 'playground' }, 'alta'],
    [{ amenity: 'bench' }, 'baja'],
    [{ amenity: 'bench', inscription: 'A Lorca' }, 'media'],
    [{ amenity: 'waste_basket' }, 'baja'],
    [{ amenity: 'school', name: 'CEIP' }, 'no'],
    [{ leisure: 'pitch', access: 'private' }, 'no'],
    [{ amenity: 'restaurant', brand: "McDonald's" }, 'baja'],
    [{ something: 'raro' }, 'baja'],
  ])('%o es %s', (tags, level) => {
    expect(classify(tags as unknown as Record<string, string>).level).toBe(level);
  });
});

describe('análisis de celdas', () => {
  it('un gimnasio es viable solo con huecos distintos suficientes', () => {
    const s = new Store(memory());
    const place = (n: number, id: string) => toCandidate({ id, tags: { leisure: 'park' }, ...inCell(n) });
    const [same] = summarize([L14], [place(0, 'a'), place(0, 'b')], s);
    expect(same).toMatchObject({ freeWithCandidates: 1, missing: 2 });
    expect(gymReachable(same)).toBe(false);
    expect(gymReachable(summarize([L14], [place(0, 'a'), place(1, 'b')], s)[0])).toBe(true);
  });
});

describe('importación', () => {
  it('lee GeoJSON, CSV con comillas y listas', () => {
    const geo = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'A', type: 'gym' }, geometry: { type: 'Point', coordinates: [-3.5, 36.7] } }] };
    expect(parseFile(JSON.stringify(geo)).pois[0]).toMatchObject({ title: 'A', type: 'gym', lat: 36.7, lng: -3.5 });
    expect(parseFile('name,lat,lng\n"Plaza, la ""grande""",36.7,-3.5').pois[0]).toMatchObject({ title: 'Plaza, la "grande"', lat: 36.7 });
    expect(parseFile('nombre;lat;lng\n;36.7;-3.5').pois).toHaveLength(1);
    expect(parseFile('[{"lat":999,"lng":0}]').pois).toHaveLength(0);
  });

  it('solo da por revisadas las celdas vistas enteras', () => {
    const c = inCell(27);
    const around = (d: number) => ({ south: c.lat - d, north: c.lat + d, west: c.lng - d, east: c.lng + d });
    expect(reviewedCells([around(0.02)])).toContain(L14);
    expect(reviewedCells([around(0.001)])).toEqual([]);
  });

  it('rechaza mensajes que no son capturas', () => {
    expect(parseCapture({ pois: 'x' })).toBeUndefined();
    expect(parseCapture(null)).toBeUndefined();
  });
});

describe('Overpass', () => {
  it('las teselas contienen el punto pedido', () => {
    const p = { lat: 36.7507, lng: -3.5179 };
    const [t] = tilesFor({ south: p.lat, north: p.lat, west: p.lng, east: p.lng });
    const b = tileBounds(t);
    expect(p.lat > b.south && p.lat < b.north && p.lng > b.west && p.lng < b.east).toBe(true);
  });
  it('usa el centro en vías y relaciones y salta lo que no tiene posición', () => {
    const out = parseElements([
      { type: 'way', id: 1, center: { lat: 1, lon: 2 }, tags: { a: 'b' } },
      { type: 'node', id: 2, tags: { a: 'b' } },
    ]);
    expect(out).toEqual([{ id: 'way/1', lat: 1, lng: 2, tags: { a: 'b' } }]);
    expect(l14Of(l17Of(out[0]))).toMatch(/^14\//);
  });

  it.each([
    ['Motril', 36.75, -3.52, 'api/'],
    ['Canarias', 28.1, -15.4, 'api-af/'],
    ['Nueva York', 40.7, -74, 'api-na/'],
    ['Buenos Aires', -34.6, -58.4, 'api-sa/'],
    ['Tokio', 35.7, 139.7, 'api-as/'],
    ['Sídney', -33.9, 151.2, 'api-oc/'],
  ])('elige la región de %s', (_, lat, lng, path) => {
    expect(endpointsFor({ lat, lng })[0]).toContain(`/${path}`);
  });

  describe('con servidores que fallan', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const [tile] = tilesFor({ south: 36.75, north: 36.75, west: -3.52, east: -3.52 });
    const serve = (reply: (url: string) => Response) => vi.stubGlobal('fetch', vi.fn(async (u: string) => reply(u)));
    const data = '{"elements":[{"type":"node","id":1,"lat":1,"lon":2,"tags":{"a":"b"}}]}';

    it('pasa a otro si uno responde HTML con código 200', async () => {
      serve((u) => new Response(u.includes('private.coffee') ? data : '<html>error</html>'));
      expect(await download(tile)).toHaveLength(1);
    });
    it('no da por vacía una zona cuando nadie fiable ha contestado', async () => {
      vi.useFakeTimers();
      serve((u) => (u.includes('api-af') ? new Response('{"elements":[]}') : new Response('', { status: 504 })));
      const result = expect(download(tile)).rejects.toThrow('504');
      await vi.runAllTimersAsync();
      await result;
    });
  });
});
