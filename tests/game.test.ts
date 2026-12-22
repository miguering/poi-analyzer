import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameSource, loadArea } from '../src/game';
import { cellAt, cellId, cellKey, cellToken, children, parent } from '../src/s2';
import { l14Of, l17Of, Store, type Poi } from '../src/store';

const spot = { lat: 36.7466, lng: -3.5205 };
const area = cellKey(parent(cellAt(spot, 17), 12));
const l14 = l14Of(l17Of(spot));
type Req = { variables: { input: { sourcesByS2Cells: { s2CellId: string }[] } } };
const idsOf = (init: RequestInit) => (JSON.parse(String(init.body)) as Req).variables.input.sourcesByS2Cells.map((c) => c.s2CellId);
const reply = (ids: string[], places: object[] = []) =>
  Response.json({
    data: { realityChannelMapObjectsByS2Cells: { mapObjectsByS2CellsAndTypes: ids.map((s2CellId, i) => ({ s2CellId, mapObjectsByType: i ? [] : [{ mapObjects: places }] })) } },
  });
const stop = { pgoPokestop: { name: 'Fuente', location: { latitude: spot.lat, longitude: spot.lng } } };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the public map of the game', () => {
  it('uses standard cell ids', () => {
    const c = cellAt(spot, 15);
    expect(cellId(c).toString(16).padStart(16, '0').replace(/0+$/, '')).toBe(cellToken(c));
    expect(children(parent(c, 14), 15).map(cellKey)).toContain(cellKey(c));
  });
  it('asks for an area in one request, without credentials', async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => (calls.push(init), reply(idsOf(init), [stop])));
    const got = await loadArea(area);
    expect(calls).toHaveLength(1);
    expect(calls[0].credentials).toBe('omit');
    expect(idsOf(calls[0])).toHaveLength(64);
    expect(got.cells).toHaveLength(16);
    expect(got.pois).toEqual([{ id: 'game-36.746600,-3.520500', title: 'Fuente', lat: spot.lat, lng: spot.lng, type: 'stop' }]);
  });
  it('does not take an answer without data for an empty area', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ data: { realityChannelMapObjectsByS2Cells: null } }));
    await expect(loadArea(area)).rejects.toThrow();
  });
  it('splits what it rejects for being large', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      calls++;
      return idsOf(init).length > 32 ? Response.json({ errors: [{ message: 'HTTP Mapping: 400 Bad Request' }] }) : reply(idsOf(init));
    });
    expect((await loadArea(area)).cells).toHaveLength(16);
    expect(calls).toBe(3);
  });
});

describe('loading as the map moves', () => {
  const view = { south: 36.744, west: -3.524, north: 36.749, east: -3.517 };
  const saved = new Map<string, string>();
  const make = () => new GameSource({ getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) }, () => {}, () => {});
  beforeEach(() => (saved.clear(), vi.useFakeTimers()));

  it('does not repeat an area the same day, not even after reloading', async () => {
    const fetched = vi.fn(async (_: string, init: RequestInit) => reply(idsOf(init)));
    vi.stubGlobal('fetch', fetched);
    make().follow(view, 16);
    await vi.advanceTimersByTimeAsync(1000);
    const n = fetched.mock.calls.length;
    expect(n).toBeGreaterThan(0);
    make().follow(view, 16);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetched).toHaveBeenCalledTimes(n);
  });
  it('stops when rejected, until the user retries', async () => {
    const fetched = vi.fn(async () => new Response('', { status: 429 }));
    vi.stubGlobal('fetch', fetched);
    const g = make();
    g.follow(view, 16);
    await vi.advanceTimersByTimeAsync(1000);
    g.follow({ ...view, north: 36.76 }, 16);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([g.state, g.loading, fetched.mock.calls.length]).toEqual(['limit', false, 1]);
    g.retry();
    await vi.advanceTimersByTimeAsync(10);
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe('the game and Wayfarer together', () => {
  const at = (id: string, title: string, dLat: number, type: Poi['type']): Poi => ({ id, title, lat: spot.lat + dLat, lng: spot.lng, type });
  const game = at('game-a', 'Fuente', 0, 'stop');
  const make = () => new Store({ getItem: () => null, setItem: () => {} });
  const summary = (s: Store) => [...s.pois.values()].map((p) => [p.id, p.type]);

  it('the game rules, and Wayfarer only adds what is not in it', () => {
    const s = make();
    s.applyCapture([at('w1', 'Fuente', 0, 'stop'), at('w2', 'Flor multicolor', 0.0005, 'stop'), at('w3', 'Mural', 0.0003, 'powerspot')], [l14]);
    s.applyGame([game], [l14]);
    const expected = [['w2', 'wayspot'], ['w3', 'powerspot'], ['game-a', 'stop']];
    expect(summary(s)).toEqual(expected);
    expect(s.count(l14)).toBe(1);
    s.applyCapture([at('w1', 'Fuente', 0, 'stop'), at('w2', 'Flor multicolor', 0.0005, 'stop'), at('w3', 'Mural', 0.0003, 'powerspot')], [l14]);
    expect(summary(s)).toEqual(expected);
    expect(s.count(l14)).toBe(1);
  });
  it('what leaves the game is removed', () => {
    const s = make();
    s.applyGame([game], [l14]);
    s.applyGame([], [l14]);
    expect(s.pois.size).toBe(0);
    expect(s.reviewed.has(l14)).toBe(true);
  });
});
