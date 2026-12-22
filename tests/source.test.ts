import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reviewedCells } from '../src/importer';
import { areaBox, areasFor, WayfarerSource } from '../src/source';
import { cellAt, cellKey, parent } from '../src/s2';
import script from '../public/wayfarer.user.js?raw';

const motril = { lat: 36.7466, lng: -3.5205 };
const view = { south: 36.744, west: -3.524, north: 36.749, east: -3.517 };

describe('areas asked for', () => {
  it('cover the view, whole cells included, and stay small', () => {
    const [first] = areasFor(view);
    expect(first).toBe(cellKey(parent(cellAt(motril, 17), 12)));
    const box = areaBox(first);
    expect(box.north - box.south).toBeLessThan(0.06);
    expect(reviewedCells([box]).length).toBeGreaterThanOrEqual(16);
    expect(areasFor({ south: 30, west: -10, north: 31, east: -9 }).length).toBeLessThanOrEqual(12);
  });
});

describe('asking Wayfarer through the script', () => {
  type Sent = { type: string; request?: number; box?: unknown };
  let sent: Sent[];
  let hear: (e: { origin: string; source?: unknown; data: unknown }) => void;
  let saved: Map<string, string>;
  const app = 'https://app.example';
  const make = () => new WayfarerSource({ getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) }, () => {}, () => {});
  const asked = () => sent.filter((m) => m.type === 'poi-analyzer:get');
  const here = () => hear({ origin: app, data: { type: 'poi-analyzer:here', script: '0.7.0' } });
  const answer = (data: object) => hear({ origin: app, data: { type: 'poi-analyzer:got', request: asked().at(-1)!.request, box: asked().at(-1)!.box, pois: [], whole: true, state: 'ok', ...data } });

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    saved = new Map();
    vi.stubGlobal('location', { origin: app });
    vi.stubGlobal('document', { addEventListener: () => {} });
    vi.stubGlobal('window', { addEventListener: (_: string, run: typeof hear) => (hear = run), postMessage: (m: Sent) => sent.push(m) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for nothing until the user agrees', () => {
    const s = make();
    here();
    s.follow(view, 16);
    vi.advanceTimersByTime(1000);
    expect([s.state, asked().length]).toEqual(['consent', 0]);
    s.agree();
    expect(asked()).toHaveLength(1);
  });
  it('one at a time, and not again the same day', () => {
    saved.set('poi-analyzer.extras', 'x');
    const s = make();
    here();
    s.follow(view, 16);
    vi.advanceTimersByTime(1000);
    const areas = areasFor(view).length;
    for (let i = 0; i < areas; i++) {
      expect(asked()).toHaveLength(i + 1);
      answer({});
    }
    s.follow(view, 16);
    vi.advanceTimersByTime(1000);
    expect(asked()).toHaveLength(areas);
    vi.advanceTimersByTime(25 * 3600_000);
    s.follow(view, 16);
    vi.advanceTimersByTime(1000);
    expect(asked()).toHaveLength(areas + 1);
  });
  it.each(['login', 'limit', 'failed'])('stops at %s until the user says so', (state) => {
    saved.set('poi-analyzer.extras', 'x');
    const s = make();
    here();
    s.follow(view, 16);
    vi.advanceTimersByTime(1000);
    answer({ state });
    s.follow({ ...view, north: 36.76 }, 16);
    vi.advanceTimersByTime(60_000);
    expect([s.state, asked().length]).toEqual([state, 1]);
    s.retry();
    expect(asked()).toHaveLength(2);
  });
  it('notices that the script is missing', () => {
    const s = make();
    vi.advanceTimersByTime(2000);
    expect(s.state).toBe('missing');
  });
});

describe('the script', () => {
  const tools = new Function(`${script.slice(script.indexOf('  function mapTools()'), script.indexOf('  // ---------- In POI Analyzer'))}; return mapTools();`)() as {
    addressOf: (box: unknown) => string | undefined;
    understand: (status: number, text: string, url?: string) => { state: string; whole?: boolean; pois?: unknown[] };
  };
  it('only builds addresses of small areas', () => {
    expect(tools.addressOf(areaBox(areasFor(view)[0]))).toMatch(/^https:\/\/wayfarer\.scopely\.com\/api\/v1\/vault\/mapview\/gcs\?ne=\([\d.,-]+\)&sw=\([\d.,-]+\)&cellLevel=14$/);
    expect(tools.addressOf({ south: 1, west: 1, north: 3, east: 3 })).toBeUndefined();
    expect(tools.addressOf({ south: '1', west: 1, north: 1.01, east: 1.01 })).toBeUndefined();
  });
  it('understands what Wayfarer answers', () => {
    const ok = (more = {}) => JSON.stringify({ code: 'OK', result: { data: [{ pois: [{ poiId: 'a', latE6: 1e6, lngE6: 2e6 }] }], ...more } });
    expect(tools.understand(200, ok())).toMatchObject({ state: 'ok', whole: true, pois: [{ id: 'a', lat: 1, lng: 2, type: 'wayspot' }] });
    expect(tools.understand(200, ok({ cellsQueried: 4, cellsLoaded: 3 })).whole).toBe(false);
    expect(tools.understand(200, '<!doctype html>', 'https://wayfarer.scopely.com/login').state).toBe('login');
    expect(tools.understand(200, '{"captcha":true}').state).toBe('limit');
    expect(tools.understand(429, '').state).toBe('limit');
    expect(tools.understand(500, 'oops').state).toBe('failed');
  });
  it('leaves Wayfarer alone in tabs that the app did not open', () => {
    const touched: string[] = [];
    const spy = (name: string) => new Proxy({}, { get: (_, k) => (touched.push(`${name}.${String(k)}`), undefined), set: (_, k) => (touched.push(`${name}.${String(k)}`), true) });
    const run = (hash: string) =>
      new Function('location', 'sessionStorage', 'window', 'document', 'navigator', 'history', script)(
        { origin: 'https://wayfarer.scopely.com', hash }, { getItem: () => null }, spy('window'), spy('document'), spy('navigator'), spy('history'),
      );
    run('');
    run('#something=else');
    // Reading who loaded it, to recognise the bookmark, leaves no trace on the page.
    expect(touched.filter((x) => x !== 'document.currentScript')).toEqual([]);
  });
});
