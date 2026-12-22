import { parseCapture, type Capture } from './importer';
import { cellKey, cellRing, cover, parseKey, type Bounds } from './s2';

const WAYFARER = 'https://wayfarer.scopely.com';
/** Turned on by the user, once told about the risk. */
const CONSENT_KEY = 'poi-analyzer.extras';
/** What is already loaded is not asked for again until the next day. */
const FRESH_MS = 24 * 3600_000;
const PARTIAL_MS = 10 * 60_000;
/** Below this zoom too much would have to be asked for. */
export const SOURCE_ZOOM = 14;
/** Level of the areas asked for: about 2.5 km across, whole L14 cells, close to what the Wayfarer map asks for. */
const AREA_LEVEL = 12;
const MAX_AREAS = 12;
/** Waits for the map to stay still. */
const STILL_MS = 500;
/** The script answers one request at a time, with a pause, and gives up after 20 s. */
const ANSWER_MS = 30_000;
const SCRIPT_MIN = '0.7.0';

/**
 * missing: no script. old: it cannot ask for POIs. consent: the user has not agreed yet.
 * login: Wayfarer does not see the session. limit: it wants no more requests for now.
 */
export type SourceState = 'starting' | 'missing' | 'old' | 'consent' | 'ready' | 'login' | 'limit' | 'failed';

export const areaBox = (key: string): Bounds => {
  const ring = cellRing(parseKey(key));
  const lats = ring.map(([, lat]) => lat);
  const lngs = ring.map(([lng]) => lng);
  // Rounded outwards, so that the cells on the edge stay whole.
  const down = (v: number) => Math.floor(v * 1e5 - 1) / 1e5;
  const up = (v: number) => Math.ceil(v * 1e5 + 1) / 1e5;
  return { south: down(Math.min(...lats)), west: down(Math.min(...lngs)), north: up(Math.max(...lats)), east: up(Math.max(...lngs)) };
};

/** Areas needed to fill a view, from the centre outwards. */
export function areasFor(view: Bounds): string[] {
  const lat = (view.south + view.north) / 2;
  const lng = (view.west + view.east) / 2;
  const far = (key: string) => {
    const b = areaBox(key);
    return Math.hypot((b.south + b.north) / 2 - lat, ((b.west + b.east) / 2 - lng) * Math.cos((lat * Math.PI) / 180));
  };
  return (cover(view, AREA_LEVEL, 200) ?? []).map(cellKey).sort((a, b) => far(a) - far(b)).slice(0, MAX_AREAS);
}

/** Areas loaded in the last day, remembered between visits. */
export class Loaded {
  private readonly at = new Map<string, number>();
  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>,
    private readonly name: string,
  ) {
    try {
      const saved = JSON.parse(storage.getItem(name) ?? '{}') as Record<string, number>;
      for (const [k, at] of Object.entries(saved)) if (Date.now() - at < FRESH_MS) this.at.set(k, at);
    } catch {
      /* unreadable: everything is asked for again */
    }
  }
  has(key: string): boolean {
    return Date.now() - (this.at.get(key) ?? 0) < FRESH_MS;
  }
  /** Incomplete answers count for a while, so as not to insist with every movement. */
  add(keys: string[], whole = true): void {
    for (const k of keys) this.at.set(k, whole ? Date.now() : Date.now() - FRESH_MS + PARTIAL_MS);
    this.save();
  }
  clear(): void {
    this.at.clear();
    this.save();
  }
  private save(): void {
    try {
      this.storage.setItem(this.name, JSON.stringify(Object.fromEntries(this.at)));
    } catch {
      /* no space left: the store already warns about it */
    }
  }
}

/**
 * Optional: what the game map does not give, Power Spots and Wayspots outside the game.
 * Asks Wayfarer, through the script and with the user's own session, for the POIs of the area
 * on screen. The session is added by the browser: it never gets here nor to any server of ours.
 */
export class WayfarerSource {
  state: SourceState = 'starting';
  detail = '';
  script = '';
  private readonly loaded: Loaded;
  private wanted: string[] = [];
  private asking: { key: string; request: number; timer: ReturnType<typeof setTimeout> } | undefined;
  private count = 0;
  private still: ReturnType<typeof setTimeout> | undefined;
  private tab: Window | null = null;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>,
    private readonly onPois: (c: Capture) => void,
    private readonly onChange: () => void,
  ) {
    this.loaded = new Loaded(storage, 'poi-analyzer.loaded');
    window.addEventListener('message', (e) => this.heard(e));
    window.postMessage({ type: 'poi-analyzer:hello' }, location.origin);
    setTimeout(() => this.state === 'starting' && this.set('missing'), 1500);
    // Back from signing in on another tab.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.state === 'login') this.retry();
    });
  }

  get loading(): boolean {
    return !!this.asking;
  }
  follow(view: Bounds, zoom: number): void {
    this.wanted = zoom < SOURCE_ZOOM ? [] : areasFor(view).filter((k) => !this.loaded.has(k));
    clearTimeout(this.still);
    this.still = setTimeout(() => this.next(), STILL_MS);
  }
  agree(): void {
    this.storage.setItem(CONSENT_KEY, new Date().toISOString());
    this.set('ready');
    this.next();
  }
  /** The user no longer wants it. */
  stop(): void {
    this.storage.setItem(CONSENT_KEY, '');
    this.set('consent');
  }
  /** Only when the user asks for it or comes back from signing in: never by itself. */
  retry(): void {
    this.set('ready');
    this.next();
  }
  /** The user has deleted the data. */
  forget(): void {
    this.loaded.clear();
  }
  /**
   * Opens Wayfarer to sign in. If there is a session already and it is just that the browser does
   * not add it from here, that tab brings the POIs and closes by itself. Only after a click.
   */
  openWayfarer(): boolean {
    const areas = this.wanted.map((k) => {
      const b = areaBox(k);
      return [b.south, b.west, b.north, b.east].join(',');
    });
    this.tab = window.open(`${WAYFARER}/#${new URLSearchParams({ 'poi-analyzer': 'load', areas: areas.join(';') })}`, 'poi-analyzer-load');
    return !!this.tab;
  }

  private next(): void {
    if (this.state !== 'ready' || this.asking) return;
    this.wanted = this.wanted.filter((k) => !this.loaded.has(k));
    const key = this.wanted.shift();
    if (key === undefined) return this.onChange();
    const request = ++this.count;
    this.asking = {
      key,
      request,
      timer: setTimeout(() => {
        this.wanted.unshift(key);
        this.asking = undefined;
        this.set('failed', 'no answer');
      }, ANSWER_MS),
    };
    window.postMessage({ type: 'poi-analyzer:get', request, box: areaBox(key) }, location.origin);
    this.onChange();
  }

  private heard(e: MessageEvent): void {
    const m = e.data ?? {};
    const own = e.origin === location.origin;
    if (own && m.type === 'poi-analyzer:here') {
      this.script = String(m.script ?? '');
      const old = this.script.localeCompare(SCRIPT_MIN, 'en', { numeric: true }) < 0;
      if (this.state === 'starting' || this.state === 'missing') this.set(old ? 'old' : this.storage.getItem(CONSENT_KEY) ? 'ready' : 'consent');
      return this.next();
    }
    if (m.type !== 'poi-analyzer:got') return;
    if (own && this.asking && m.request === this.asking.request) {
      const { key, timer } = this.asking;
      clearTimeout(timer);
      this.asking = undefined;
      if (m.state === 'ok') this.take(m, [key]);
      else {
        this.wanted.unshift(key);
        return this.set(m.state === 'login' || m.state === 'limit' ? m.state : 'failed', String(m.detail ?? ''));
      }
      return this.next();
    }
    if (e.origin !== WAYFARER || e.source !== this.tab) return;
    if (m.state !== 'ok') return this.set(m.state === 'limit' || m.state === 'login' ? m.state : 'failed', String(m.detail ?? ''));
    this.take(m, this.wanted.filter((k) => Math.abs(areaBox(k).south - m.box.south) < 1e-6 && Math.abs(areaBox(k).west - m.box.west) < 1e-6));
    this.wanted = this.wanted.filter((k) => !this.loaded.has(k));
    if (this.wanted.length) this.onChange();
    else this.set('ready');
  }

  private take(m: { pois: unknown; box: unknown; whole?: boolean; script?: string }, keys: string[]): void {
    const capture = parseCapture({ pois: m.pois, views: m.whole ? [m.box] : [], script: m.script });
    if (!capture) return;
    this.onPois(capture);
    this.loaded.add(keys, !!m.whole);
  }
  private set(state: SourceState, detail = ''): void {
    this.state = state;
    this.detail = detail;
    this.onChange();
  }
}
