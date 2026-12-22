import { cellId, cellKey, children, parseKey, type Bounds } from './s2';
import { areasFor, Loaded, SOURCE_ZOOM } from './source';
import { GAME_ID, type Poi } from './store';

/**
 * The public map of Pokémon GO: stops and gyms as the game shows them, without an account.
 * The approach comes from github.com/topi314/campfire-map (Apache 2.0).
 */
const API = 'https://niantic-social-api.nianticlabs.com/graphql';
const CHANNEL = 'da83476a-c4da-4312-a610-a4f2fc2c37f0';
/** The level at which it gives names. An area (L12) is 64 of these cells: one request. */
const LEVEL = 15;
const TYPES = ['PGO_GYM', 'PGO_POKESTOP'];
const STILL_MS = 300;
const ANSWER_MS = 25_000;
/** Now and then it rejects a large request: it is split, but not below this. */
const MIN_BATCH = 16;

const QUERY = `query PoiAnalyzerMap($input: RealityChannelMapObjectsByS2CellsInput!) {
  realityChannelMapObjectsByS2Cells(input: $input) {
    mapObjectsByS2CellsAndTypes {
      mapObjectsByType {
        mapObjects {
          pgoGym { name location { latitude longitude } }
          pgoPokestop { name location { latitude longitude } }
        }
      }
    }
  }
}`;

interface Place {
  name?: string;
  location?: { latitude?: number; longitude?: number };
}
interface Answer {
  data?: {
    realityChannelMapObjectsByS2Cells?: {
      mapObjectsByS2CellsAndTypes?: { mapObjectsByType?: { mapObjects?: { pgoGym?: Place | null; pgoPokestop?: Place | null }[] }[] }[];
    } | null;
  } | null;
  errors?: { message?: string }[];
}

export interface GameArea {
  pois: Poi[];
  /** L14 cells it covers. */
  cells: string[];
}

function toPoi(type: 'gym' | 'stop', p: Place): Poi | undefined {
  const { latitude: lat, longitude: lng } = p.location ?? {};
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  return { id: `${GAME_ID}${lat.toFixed(6)},${lng.toFixed(6)}`, title: (p.name || '?').slice(0, 200), lat, lng, type };
}

/** The stops and gyms in an answer. Cells with nothing in them are left out of it. */
export function readAnswer(a: Answer): Poi[] {
  const cells = a.data?.realityChannelMapObjectsByS2Cells?.mapObjectsByS2CellsAndTypes;
  if (!cells) throw new Error('unexpected answer');
  return cells
    .flatMap((c) => c.mapObjectsByType ?? [])
    .flatMap((g) => g.mapObjects ?? [])
    .map((o) => (o.pgoGym ? toPoi('gym', o.pgoGym) : o.pgoPokestop ? toPoi('stop', o.pgoPokestop) : undefined))
    .filter((p) => p !== undefined);
}

class Limited extends Error {}

async function ask(ids: string[]): Promise<Poi[]> {
  const res = await fetch(API, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(ANSWER_MS),
    body: JSON.stringify({
      query: QUERY,
      variables: {
        input: {
          realityChannelId: CHANNEL,
          s2CellLevel: LEVEL,
          sourcesByS2Cells: ids.map((s2CellId) => ({ s2CellId, sources: [{ name: 'PGO', dropTypes: TYPES }] })),
        },
      },
    }),
  });
  if (res.status === 429 || res.status === 403 || res.status === 401) throw new Limited(`HTTP ${res.status}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const answer = (await res.json()) as Answer;
  const errors = (answer.errors ?? []).map((e) => e.message ?? '').join('; ');
  if (!errors) return readAnswer(answer);
  if (!errors.includes('400 Bad Request') || ids.length <= MIN_BATCH) throw new Error(errors.slice(0, 200));
  const half = ids.length / 2;
  return [...(await ask(ids.slice(0, half))), ...(await ask(ids.slice(half)))];
}

export async function loadArea(key: string): Promise<GameArea> {
  const area = parseKey(key);
  const pois = await ask(children(area, LEVEL).map((c) => cellId(c).toString()));
  return { pois, cells: children(area, 14).map(cellKey) };
}

/** Keeps the area on screen loaded, one request at a time. */
export class GameSource {
  /** limit: it wants no more requests for now. */
  state: 'ready' | 'limit' | 'failed' = 'ready';
  detail = '';
  loading = false;
  private readonly loaded: Loaded;
  private wanted: string[] = [];
  private still: ReturnType<typeof setTimeout> | undefined;

  constructor(
    storage: Pick<Storage, 'getItem' | 'setItem'>,
    private readonly onArea: (a: GameArea) => void,
    private readonly onChange: () => void,
  ) {
    this.loaded = new Loaded(storage, 'poi-analyzer.game');
  }

  follow(view: Bounds, zoom: number): void {
    this.wanted = zoom < SOURCE_ZOOM ? [] : areasFor(view).filter((k) => !this.loaded.has(k));
    clearTimeout(this.still);
    this.still = setTimeout(() => void this.next(), STILL_MS);
  }
  /** Only when the user asks for it. */
  retry(): void {
    this.state = 'ready';
    void this.next();
  }
  forget(): void {
    this.loaded.clear();
  }

  private async next(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    while (this.state === 'ready') {
      const key = this.wanted.shift();
      if (key === undefined) break;
      this.onChange();
      try {
        const area = await loadArea(key);
        this.onArea(area);
        this.loaded.add([key]);
      } catch (e) {
        this.wanted.unshift(key);
        this.state = e instanceof Limited ? 'limit' : 'failed';
        this.detail = e instanceof Error ? e.message : '';
      }
    }
    this.loading = false;
    this.onChange();
  }
}
