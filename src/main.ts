import { upgradeHash } from './legacy';
import './style.css';
import { gymReachable, matches, SCHOOL_WHY, score, summarize, toCandidate, type Candidate, type CellSummary, type Filters } from './analysis';
import { getLang, LANGS, setLang, t, type Lang } from './i18n';
import { BASEMAPS, isDark, loadSettings, onSystemTheme, saveSettings, THEMES, type BasemapId, type Theme } from './settings';
import { CATEGORIES, LEVELS, type Category, type Level } from './classify';
import { h, link } from './dom';
import { CAPTURE_KEY, createLoadView } from './loadView';
import { MapView, POI_COLORS, type Hit } from './map';
import { firstVisit, saveView, startView } from './start';
import { PlaceLoader, type LoaderState } from './overpass';
import { decodeRoute, directionsUrl } from './route';
import { createRouteView } from './routeView';
import { gymsFor, POWERSPOT_MIN_M, toNextGym } from './rules';
import { SchoolIndex } from './schools';
import { cellCenter, cellKey, cellToken, cover, parseKey, type LatLng } from './s2';
import { isInactive, isManual, KEY as DATA_KEY, l14Of, l17Of, MARKS, occupies, POI_TYPES, Store, type Mark, type Poi, type PoiType } from './store';

type Tab = 'candidates' | 'cells' | 'favourites' | 'show' | 'layer' | 'load' | 'look';
type Detail = { kind: 'candidate' | 'poi' | 'stop'; id: string } | { kind: 'cell'; l17: string; at: LatLng } | { kind: 'place'; at: LatLng; id?: string };

const MIN_LOAD_ZOOM = 14;
/** There are thousands of doubtful ones: from further away they are only noise. */
const DOUBTFUL_ZOOM = 14.5;
/** From further away the circles are too small to be of any use. */
const RANGE_ZOOM = 15.5;
const LIST_MAX = 120;
const MAX_RETRIES = 3;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const content = $('content');
const panel = $('panel');
const notice = $('notice');
const hint = $('hint');
const menu = $('menu');
const menuButton = $('open-menu');
/** With room for it, the menu is a sidebar that never closes, and lists and places open inside it. */
const wide = matchMedia('(min-width: 761px)');

const settings = loadSettings();
setLang(settings.lang);
applyTheme();

// Before creating the map, which also writes to the URL.
const incoming = new URLSearchParams(location.hash.slice(1)).get('route');

const candidates = new Map<string, Candidate>();
const schools = new SchoolIndex();
const filters: Filters = {
  levels: new Set<Level>((Object.keys(LEVELS) as Level[]).filter((l) => !settings.hide.includes(l))),
  categories: new Set<Category>(),
  onlyFree: false,
  onlyGym: false,
  text: '',
};
/** Existing POI types hidden from the map. They still count towards gyms. */
const hiddenPois = new Set<PoiType>((Object.keys(POI_TYPES) as PoiType[]).filter((k) => settings.hide.includes(k)));
/** List or form shown in the sheet when nothing on the map is selected. */
let screen: Tab | undefined;
let detail: Detail | undefined;
let loader: LoaderState = { pending: 0, failed: 0 };

const store = new Store(
  localStorage,
  () => refresh(),
  () => flash(t('The browser is out of space. Export your data so you do not lose it.')),
);
const view = new MapView(settings, startView(store.pois.values()), onMove, onHit, () => {
  flash(t('That layer is unavailable right now. Using the standard one.'));
  change({ basemap: 'auto' });
});
const places = new PlaceLoader(
  ({ places: list, schools: grounds }) => {
    // A place loaded with one tile may be in a school that only arrives with the next one.
    if (schools.add(grounds)) {
      for (const c of candidates.values()) if (c.school === undefined && schools.at(c)) candidates.set(c.id, toCandidate(c, schools));
    }
    for (const p of list) candidates.set(p.id, toCandidate(p, schools));
    refresh();
  },
  (s) => {
    loader = s;
    renderLoader();
  },
);

const routeView = createRouteView({
  store,
  center: () => view.map.getCenter().wrap(),
  open: (id) => open(id === undefined ? undefined : { kind: 'stop', id }),
  flash,
  render: () => render(),
  saveFile,
  outcome: (at) => h('div', {}, ...schoolWarning(at), outcome(at, l17Of(at))),
  hasScript: () => source.state !== 'missing' && source.state !== 'starting',
  move: (s) => startPlacing(s, s.id),
});

const loadView = createLoadView({
  store,
  flash,
  refresh,
  saveFile,
  onSource: () => {
    renderLoader();
    refresh();
  },
});
const { source, game } = loadView;

function onMove(): void {
  if (view.zoom >= MIN_LOAD_ZOOM) places.request(view.bounds);
  game.follow(view.bounds, view.zoom);
  source.follow(view.bounds, view.zoom);
  saveView(view.map);
  retries = 0;
  renderLoader();
  refresh();
}

let scheduled = false;
/** Groups updates: many arrive in a row while loading. */
function refresh(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    draw();
    renderHint();
    render();
  }, 60);
}

let cells: CellSummary[] = [];
let visible: Candidate[] = [];

function draw(): void {
  store.adopt(candidates.values());
  const b = view.bounds;
  const l14 = view.zoom >= 11.5 ? (cover(b, 14, 400) ?? []) : [];
  const l17 = view.zoom >= 14 ? (cover(b, 17, 6000) ?? []) : [];
  cells = summarize(l14.map(cellKey), candidates.values(), store);
  view.drawCells(
    cells,
    l17.map((c) => ({ key: cellKey(c), occupied: store.isOccupied(cellKey(c)) })),
  );
  const pad = 0.004;
  const near = (p: LatLng) =>
    p.lat >= b.south - pad && p.lat <= b.north + pad && p.lng >= b.west - pad && p.lng <= b.east + pad;
  const shown = view.zoom < 13 ? [] : [...candidates.values()].filter((c) => near(c) && matches(c, filters, store) && (c.verdict.level !== 'low' || view.zoom >= DOUBTFUL_ZOOM));
  view.drawCandidates(shown, store.marks, (k) => store.isOccupied(k));
  view.drawPois(view.zoom < 11.5 ? [] : [...store.pois.values()].filter((p) => near(p) && !hiddenPois.has(shownType(p))));
  view.drawRange(settings.range && view.zoom >= RANGE_ZOOM ? [...store.pois.values()].filter((p) => near(p) && occupies(p)) : [], POWERSPOT_MIN_M);
  view.drawRoute(
    store.stops('pending'),
    store.own().filter((s) => store.marks.get(s.id) !== 'pending'),
  );
  visible = shown.filter((c) => c.lat >= b.south && c.lat <= b.north && c.lng >= b.west && c.lng <= b.east);
}

let retries = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** OpenStreetMap works in the background: a thin line while it loads, and it retries by itself. */
function renderLoader(): void {
  $('progress').hidden = !loader.pending && !game.loading && !source.loading;
  const failed = !loader.pending && loader.failed > 0;
  $('retry').hidden = !failed || retries < MAX_RETRIES;
  clearTimeout(retryTimer);
  if (failed && retries < MAX_RETRIES) {
    retryTimer = setTimeout(() => {
      retries++;
      places.retry(view.bounds);
    }, 10_000 * 2 ** retries);
  }
}

let flashTimer: ReturnType<typeof setTimeout> | undefined;
/** Only to answer something the user has just done. */
function flash(text: string): void {
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (notice.hidden = true), 4500);
}

/** The one thing to do next, when the map cannot be of use yet. */
function renderHint(): void {
  const say = (id: string, text: string, action: string, run: () => void) => {
    if (hint.dataset.id !== id) {
      hint.dataset.id = id;
      hint.replaceChildren(h('p', {}, text), h('button', { type: 'button', onclick: run }, action));
    }
    hint.hidden = !wide.matches && (!panel.hidden || !menu.hidden);
  };
  $('propose').hidden = view.zoom < MIN_LOAD_ZOOM || detail?.kind === 'place' || (!wide.matches && (!panel.hidden || !menu.hidden));
  if (view.zoom < MIN_LOAD_ZOOM) return say('zoom', t('Zoom in or search for your city.'), t('Search'), () => showMenu(true, '#city'));
  if (game.state === 'limit') return say('limit', t('The game map has rejected the requests. It is best to wait a while before trying again.'), t('Retry'), () => game.retry());
  if (game.state === 'failed') return say('failed', t('The stops and gyms of this area could not be loaded.'), t('Retry'), () => game.retry());
  hint.hidden = true;
}

function onHit(hit: Hit, at: LatLng): void {
  if (detail?.kind === 'place') return view.placeAt(at);
  open(hit.kind === 'point' ? { kind: 'cell', l17: l17Of(hit.at), at: hit.at } : hit, false);
}

const stopOf = (id: string) => store.route.find((s) => s.id === id);

function open(d: Detail | undefined, move = true): void {
  if (d?.kind !== 'place') view.stopPlacing();
  detail = d;
  let at: LatLng | undefined;
  if (d?.kind === 'candidate') at = candidates.get(d.id);
  if (d?.kind === 'poi') at = store.pois.get(d.id);
  if (d?.kind === 'stop') at = stopOf(d.id);
  view.select(d?.kind === 'cell' ? d.l17 : at && l17Of(at), at);
  if (at && move) view.goTo(at);
  if (d) showMenu(false);
  panel.dataset.size = 'half';
  render();
  content.scrollTop = 0;
  renderHint();
}

function show(next: Tab | undefined): void {
  screen = next;
  lastBody = '';
  showMenu(false);
  open(undefined);
}

// ---------- Panel ----------

let lastBody = '';
function render(): void {
  const s = detail?.kind === 'stop' ? stopOf(detail.id) : undefined;
  // A favourite whose star is removed goes on being a candidate.
  const c = detail?.kind === 'candidate' || (detail?.kind === 'stop' && !s) ? candidates.get(detail.id) : undefined;
  const p = detail?.kind === 'poi' ? store.pois.get(detail.id) : undefined;
  const focused = document.activeElement?.id;
  // Repainting under the finger closes the keyboard and the disclosures, so their state is kept.
  const opened = [...content.querySelectorAll('details[open]')].map((d) => d.id);
  const scroll = content.scrollTop;
  let body: HTMLElement[];
  if (c) body = candidateDetail(c);
  else if (p) body = poiDetail(p);
  else if (s) body = routeView.detail(s);
  else if (detail?.kind === 'place') body = placeDetail(detail.at, detail.id);
  else if (detail?.kind === 'cell') body = cellDetail(detail.l17, detail.at);
  else if (screen) body = { candidates: candidatesTab, cells: cellsTab, favourites: routeView.tab, show: showTab, layer: layerTab, look: lookTab, load: loadView.tab }[screen]();
  else body = [];
  panel.hidden = !body.length;
  // On a phone the menu is behind the list; a place opened from the map has nothing behind.
  $('back').hidden = !wide.matches && !screen;
  renderMenu();

  const next = body.map((e) => e.outerHTML).join('');
  if (next === lastBody) return;
  lastBody = next;
  const field = content.querySelector<HTMLInputElement>('#filter');
  const caret = field?.selectionStart ?? null;
  content.replaceChildren(...body);
  for (const id of opened) if (id) document.getElementById(id)?.setAttribute('open', '');
  content.scrollTop = scroll;
  if (focused && content.contains(document.getElementById(focused))) {
    const el = document.getElementById(focused)!;
    el.focus({ preventScroll: true });
    if (el instanceof HTMLInputElement && el.type === 'search') el.setSelectionRange(caret, caret);
  }
}

function toggle<T>(set: Set<T>, v: T): void {
  if (!set.delete(v)) set.add(v);
  refresh();
}

const button = (id: string, text: string, onclick: () => void, extra: Record<string, string> = {}) =>
  h('button', { type: 'button', id, onclick, ...extra }, text);
/** Main actions, always in reach of the thumb at the bottom. */
const foot = (...actions: (HTMLElement | false)[]) => h('div', { class: 'foot' }, ...actions);
const directions = (p: LatLng) => link(directionsUrl(p), t('Directions'));

const check = (id: string, text: string, on: boolean, change: () => void) =>
  h('label', { class: 'check' }, h('input', { id, type: 'checkbox', checked: on, onchange: change }), text);

const shownType = (p: Poi): PoiType => (p.absent ? 'wayspot' : p.type);
function candidatesTab(): HTMLElement[] {
  const sorted = visible
    .map((c) => ({ c, s: score(c, store) }))
    .sort((a, z) => z.s - a.s || a.c.title.localeCompare(z.c.title, getLang()))
    .map((x) => x.c);

  const search = h('input', {
    id: 'filter',
    class: 'field',
    type: 'search',
    placeholder: t('Filter by name or type'),
    'aria-label': t('Filter by name or type'),
    value: filters.text,
    oninput: (e) => {
      filters.text = (e.target as HTMLInputElement).value.trim();
      refresh();
    },
  });

  return [
    h('h2', {}, t('Candidates in this area')),
    h(
      'details',
      { id: 'more' },
      h('summary', {}, filters.categories.size || filters.onlyFree || filters.onlyGym ? t('More filters (active)') : t('More filters')),
      check('only-free', t('Only in free L17 cells'), filters.onlyFree, () => {
        filters.onlyFree = !filters.onlyFree;
        refresh();
      }),
      check('only-gym', t('Only those that would complete a gym'), filters.onlyGym, () => {
        filters.onlyGym = !filters.onlyGym;
        refresh();
      }),
      h(
        'div',
        { class: 'chips' },
        ...(Object.keys(CATEGORIES) as Category[]).map((k) =>
          h(
            'button',
            {
              type: 'button',
              id: `cat-${k}`,
              class: 'chip',
              'aria-pressed': String(filters.categories.has(k)),
              onclick: () => toggle(filters.categories, k),
            },
            t(CATEGORIES[k]),
          ),
        ),
      ),
    ),
    search,
    sorted.length
      ? h('ul', { class: 'list' }, ...sorted.slice(0, LIST_MAX).map((c) => h('li', {}, candidateRow(c))))
      : h('p', { class: 'soft' }, emptyText()),
    ...(sorted.length > LIST_MAX
      ? [h('p', { class: 'soft small' }, t('Listing {n} of {m}. The map shows them all: zoom in or filter.', { n: LIST_MAX, m: sorted.length }))]
      : []),
  ];
}

function emptyText(): string {
  if (view.zoom < MIN_LOAD_ZOOM) return t('Zoom in on the map to see the candidates in this area.');
  if (loader.pending) return t('Searching for candidates in this area.');
  return t('No candidates here with these filters. Move the map or turn on more types.');
}

/** Far enough from every stop and gym, also those of the cells around. */
const spotFits = (at: LatLng) => (store.nearest(at, occupies)?.meters ?? Infinity) >= POWERSPOT_MIN_M;

function cellStatus(c: Candidate): string {
  const { l17 } = c;
  if (store.isOccupied(l17)) return spotFits(c) ? t('possible Power Spot') : t('cell taken');
  if (!store.reviewed.has(l14Of(l17))) return t('cell not reviewed');
  return toNextGym(store.count(l14Of(l17))) === 1 ? t('would add a gym') : t('free cell');
}

function candidateRow(c: Candidate): HTMLElement {
  const mark = store.marks.get(c.id);
  return h(
    'button',
    { type: 'button', onclick: () => open({ kind: 'candidate', id: c.id }) },
    h('span', { class: `dot ${c.verdict.level}` }),
    h('span', { class: 'name' }, c.title),
    h('span', { class: 'meta' }, [t(c.verdict.label), cellStatus(c), mark && t(MARKS[mark]).toLowerCase()].filter(Boolean).join(', ')),
  );
}

function cellsTab(): HTMLElement[] {
  const useful = cells
    .filter((s) => s.missing > 0)
    .sort(
      (a, b) =>
        Number(gymReachable(b)) - Number(gymReachable(a)) ||
        Number(b.reviewed) - Number(a.reviewed) ||
        a.missing - b.missing ||
        b.freeWithCandidates - a.freeWithCandidates,
    );
  if (!useful.length) return [h('h2', {}, t('Cells close to a gym')), h('p', { class: 'soft' }, t('Zoom in on the map to see the cells in this area.'))];
  return [
    h('h2', {}, t('Cells close to a gym')),
    h('p', { class: 'soft small' }, t('L14 cells on screen, closest to a new gym first.')),
    h(
      'ul',
      { class: 'list' },
      ...useful.slice(0, 60).map((s) => {
        const center = cellCenter(parseKey(s.l14));
        return h(
          'li',
          {},
          h(
            'button',
            {
              type: 'button',
              onclick: () => {
                view.goTo(center, 15.5);
                open({ kind: 'cell', l17: l17Of(center), at: center }, false);
              },
            },
            h('span', { class: `dot ${gymReachable(s) ? 'medium' : ''}` }),
            h('span', { class: 'name' }, s.reviewed ? missingText(s.missing) : t('Not reviewed, {n} stops recorded', { n: s.count })),
            h('span', { class: 'meta' }, t('{n} free cells with good or possible candidates', { n: s.freeWithCandidates })),
          ),
        );
      }),
    ),
  ];
}

const missingText = (n: number) =>
  n === 0 ? t('It already has all three possible gyms') : n === 1 ? t('1 more for another gym') : t('{n} more for another gym', { n });

function schoolWarning(at: LatLng): HTMLElement[] {
  const school = schools.at(at);
  if (!school) return [];
  return [h('div', { class: 'fact' }, h('strong', {}, school.name || t('School')), h('p', {}, t(SCHOOL_WHY)))];
}

/** What would happen in Pokémon GO if a Wayspot were accepted here. */
function outcome(at: LatLng, l17: string): HTMLElement {
  const l14 = l14Of(l17);
  const n = store.count(l14);
  const near = store.nearest(at, occupies);
  // Rounded down, so that 21.8 m does not read as the 22 that would be enough.
  const distance = near ? t('The nearest stop or gym is “{name}”, {m} m away.', { name: near.poi.title, m: Math.floor(near.meters) }) : '';
  const fact = (kind: string, title: string, text: string) =>
    h('div', { class: `fact ${kind}` }, h('strong', {}, title), h('p', {}, text), distance && h('p', { class: 'small' }, distance));
  if (store.isOccupied(l17)) {
    return spotFits(at)
      ? fact('spot', t('Could appear as a Power Spot'), t('The L17 cell is taken, so it would not be a PokéStop, but it is {m} m or more from any other. Not all of them appear: the game chooses.', { m: POWERSPOT_MIN_M }))
      : fact('', t('It would probably not appear in the game'), t('The L17 cell is taken, and a Power Spot needs about {m} m to any stop or gym.', { m: POWERSPOT_MIN_M }));
  }
  if (!store.reviewed.has(l14)) {
    return fact('', t('Cell not reviewed'), t('There is no recorded stop in this L17 cell, but you have not loaded the POIs in this area yet.'));
  }
  const gym = gymsFor(n + 1) > gymsFor(n);
  return fact(
    gym ? 'gym' : 'good',
    gym ? t('Would add a PokéStop and a new gym') : t('Would add a PokéStop'),
    `${t('The L14 cell would go from {n} to {m}.', { n, m: n + 1 })} ${gym ? '' : missingText(toNextGym(n + 1)) + '.'}`,
  );
}

function mapLinks(p: LatLng): HTMLElement {
  const q = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  return h(
    'div',
    { class: 'actions' },
    link(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${q}`, 'Street View'),
    link(`https://www.google.com/maps/search/?api=1&query=${q}`, 'Google Maps'),
    link(`https://wayfarer.scopely.com/mapview?lat=${p.lat.toFixed(6)}&lng=${p.lng.toFixed(6)}&z=17`, 'Wayfarer'),
  );
}

function candidateDetail(c: Candidate): HTMLElement[] {
  const mark = store.marks.get(c.id);
  const duplicate = store.nearest(c);
  const stop = stopOf(c.id) ?? { id: c.id, title: c.title, lat: c.lat, lng: c.lng };
  const { level, why, label } = c.verdict;
  return [
    h('h2', {}, c.title),
    h('p', { class: 'soft' }, h('span', { class: `dot ${level}` }), ` ${t(label)}, ${t(LEVELS[level].one)}`),
    ...(duplicate && duplicate.meters < 20
      ? [h('div', { class: 'fact' }, h('strong', {}, t('Possible duplicate')), h('p', {}, t('“{name}” is {m} m away.', { name: duplicate.poi.title, m: Math.floor(duplicate.meters) })))]
      : []),
    level === 'no' ? h('div', { class: 'fact' }, h('strong', {}, c.school && why === SCHOOL_WHY ? c.school : t('Wayfarer would reject it')), h('p', {}, t(why))) : outcome(c, c.l17),
    ...routeView.sendStatus(stop),
    h(
      'details',
      { id: 'info' },
      h('summary', {}, t('More information')),
      ...(level === 'no' ? [] : [h('p', {}, t(why))]),
      mapLinks(c),
      h(
        'div',
        { class: 'actions' },
        ...(['proposed', 'discarded'] as Mark[]).map((m) =>
          button(`mark-${m}`, t(MARKS[m]), () => store.setMark(c.id, mark === m ? undefined : m, c), { 'aria-pressed': String(mark === m) }),
        ),
        button('its-cell', t('View its cell'), () => open({ kind: 'cell', l17: c.l17, at: c }, false)),
      ),
      h('h3', {}, t('OpenStreetMap data')),
      h('dl', {}, ...Object.entries(c.tags).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      link(`https://www.openstreetmap.org/${c.id}`, t('View on OpenStreetMap')),
    ),
    routeView.actions(stop, level !== 'no'),
  ];
}

const poiType = (p: Poi) => (p.absent ? `${t(POI_TYPES[p.type])}, ${t('not in the game')}` : t(POI_TYPES[p.type]));

function poiDetail(p: Poi): HTMLElement[] {
  return [
    h('h2', {}, p.title),
    h('p', { class: 'soft' }, poiType(p)),
    ...(isInactive(p)
      ? [h('div', { class: 'fact' }, h('p', {}, t('Wayfarer lists it as inactive in Pokémon GO, so it no longer counts towards gyms.')))]
      : []),
    ...(p.game === undefined && !isManual(p) && occupies(p)
      ? [h('p', { class: 'soft small' }, t('It is not known whether it is active: it was loaded with an old script. The new one is in “Load POIs”.'))]
      : []),
    h(
      'details',
      { id: 'info' },
      h('summary', {}, t('More information')),
      ...(p.game ? [h('p', { class: 'soft small' }, t('Wayfarer data: {game}', { game: p.game }))] : []),
      mapLinks(p),
      h(
        'div',
        { class: 'actions' },
        (p.type === 'stop' || p.type === 'gym') && button('absent', t('Not in the game'), () => store.toggleAbsent(p.id), { 'aria-pressed': String(!!p.absent) }),
        button('remove-poi', t('Remove this POI'), () => {
          store.removePoi(p.id);
          open(undefined);
        }),
      ),
    ),
    foot(button('its-cell', t('View its cell'), () => open({ kind: 'cell', l17: l17Of(p), at: p }, false)), directions(p)),
  ];
}

function cellDetail(l17: string, at: LatLng): HTMLElement[] {
  const l14 = l14Of(l17);
  const n = store.count(l14);
  const reviewed = store.reviewed.has(l14);
  const here = [...candidates.values()].filter((c) => c.l17 === l17 && c.verdict.level !== 'no').sort((a, b) => score(b, store) - score(a, store));
  const pois = store.poisIn(l17);
  const byHand = store.occupied.has(l17);
  const name = h('input', { id: 'poi-name', class: 'field', placeholder: t('POI name'), 'aria-label': t('POI name') }) as HTMLInputElement;
  const add = (type: PoiType) => {
    store.addPois([{ id: `manual-${Date.now()}`, title: name.value.trim() || t(POI_TYPES[type]), lat: at.lat, lng: at.lng, type }]);
    flash(t('POI added.'));
  };
  return [
    h('h2', {}, reviewed || n ? missingText(toNextGym(n)) : t('Cell not reviewed')),
    h('p', { class: 'soft' }, n === 1 ? t('L14 cell with 1 stop or gym') : t('L14 cell with {n} stops and gyms', { n }), !reviewed && n > 0 && `, ${t('not reviewed')}`),
    ...schoolWarning(at),
    outcome(at, l17),
    ...(pois.length ? [h('ul', { class: 'list' }, ...pois.map((p) => h('li', {}, poiRow(p))))] : []),
    ...(here.length
      ? [h('h3', {}, t('Candidates in this cell')), h('ul', { class: 'list' }, ...here.slice(0, 40).map((c) => h('li', {}, candidateRow(c))))]
      : []),
    ...(n ? [countedList(l14)] : []),
    h(
      'details',
      { id: 'info' },
      h('summary', {}, t('More options')),
      mapLinks(at),
      h(
        'div',
        { class: 'actions' },
        button('review', reviewed ? t('Reviewed') : t('Mark L14 as reviewed'), () => store.toggleReviewed(l14), { 'aria-pressed': String(reviewed) }),
        !pois.some(occupies) && button('occupy', byHand ? t('Marked as taken') : t('Mark as taken'), () => store.toggleOccupied(l17), { 'aria-pressed': String(byHand) }),
      ),
      h('h3', {}, t('Add an existing POI at this point')),
      name,
      h('div', { class: 'actions' }, ...(Object.keys(POI_TYPES) as PoiType[]).map((k) => button(`add-${k}`, t(POI_TYPES[k]), () => add(k)))),
      h('p', { class: 'soft small' }, `S2 L17 ${cellToken(parseKey(l17))}, L14 ${cellToken(parseKey(l14))}`),
    ),
    foot(button('propose-here', t('Propose a stop here'), () => startPlacing(at), { class: 'main' }), directions(at)),
  ];
}

/** What adds up in the cell, one by one, to find the one that should not. */
function countedList(l14: string): HTMLElement {
  const { pois, byHand } = store.counted(l14);
  const gyms = pois.filter((p) => p.type === 'gym').length;
  const parts = [t('PokéStops: {n}', { n: pois.length - gyms }), t('gyms: {n}', { n: gyms })];
  if (byHand.length) parts.push(t('marked by hand: {n}', { n: byHand.length }));
  const perCell = new Map<string, number>();
  for (const p of pois) perCell.set(l17Of(p), (perCell.get(l17Of(p)) ?? 0) + 1);
  // Most suspicious first: whatever was added by hand and whatever shares a cell.
  const doubt = (p: Poi) => Number(isManual(p)) * 2 + Number(perCell.get(l17Of(p))! > 1);
  const sorted = [...pois].sort((a, b) => doubt(b) - doubt(a) || a.title.localeCompare(b.title, getLang()));
  return h(
    'details',
    { id: 'counted' },
    h('summary', {}, t('What is counted ({parts})', { parts: parts.join(', ') })),
    h(
      'ul',
      { class: 'list' },
      ...byHand.map((k) => {
        const at = cellCenter(parseKey(k));
        return h(
          'li',
          {},
          h(
            'button',
            { type: 'button', onclick: () => { view.goTo(at); open({ kind: 'cell', l17: k, at }, false); } },
            h('span', {}, '▢'),
            h('span', { class: 'name' }, t('Cell marked by hand')),
            h('span', { class: 'meta' }, t('Adds 1 without any Wayfarer POI')),
          ),
        );
      }),
      ...sorted.map((p) =>
        h('li', {}, poiRow(p, isManual(p) ? t('added by hand') : perCell.get(l17Of(p))! > 1 ? t('shares its L17 cell') : undefined)),
      ),
    ),
  );
}

/** The user chooses the exact point, for places that OpenStreetMap does not have. */
function startPlacing(at: LatLng, id?: string): void {
  const start = { lat: at.lat, lng: at.lng };
  open({ kind: 'place', at: start, id }, false);
  let waiting = false;
  view.startPlacing(start, ({ lat, lng }) => {
    if (detail?.kind !== 'place') return;
    detail.at = { lat, lng };
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      if (detail?.kind !== 'place') return;
      view.select(l17Of(detail.at));
      render();
    });
  });
  view.select(l17Of(start));
}

function placeDetail(at: LatLng, id?: string): HTMLElement[] {
  const l17 = l17Of(at);
  const n = store.count(l14Of(l17));
  const near = store.nearest(at);
  const known = store.reviewed.has(l14Of(l17));
  const done = () => {
    // Not `at`: while the texts stay the same, this button is still the one painted for an earlier point.
    if (detail?.kind !== 'place') return;
    const spot = { lat: Number(detail.at.lat.toFixed(6)), lng: Number(detail.at.lng.toFixed(6)) };
    const draft = id !== undefined && !!stopOf(id)?.draft;
    if (id !== undefined) store.moveOwn(id, spot);
    open({ kind: 'stop', id: id ?? store.addOwn(t('New spot'), spot).id }, false);
    if (draft) flash(t('Moved here. The draft in Wayfarer stays where it was.'));
    else if (id === undefined && wide.matches) document.getElementById('stop-title')?.focus();
  };
  return [
    h('h2', {}, t('Choose the exact spot')),
    h('p', { class: 'soft' }, matchMedia('(max-width: 760px), (pointer: coarse)').matches ? t('Move the map until the pin is in place.') : t('Drag the pin or click on the map.')),
    h(
      'dl',
      { id: 'place-cells' },
      h('dt', {}, t('L17 cell')),
      h('dd', {}, store.isOccupied(l17) ? t('taken') : known ? t('free') : t('not reviewed')),
      h('dt', {}, t('L14 cell')),
      h('dd', {}, `${t('PokéStops and gyms: {n}', { n })}. ${known ? `${missingText(toNextGym(n))}.` : ''}`),
    ),
    rangeRow(),
    ...schoolWarning(at),
    outcome(at, l17),
    ...(near && near.meters < 20 ? [h('div', { class: 'fact' }, h('strong', {}, t('Possible duplicate')), h('p', {}, t('“{name}” is {m} m away.', { name: near.poi.title, m: Math.floor(near.meters) })))] : []),
    foot(button('place-done', id === undefined ? t('Put it here') : t('Move it here'), done, { class: 'main' })),
  ];
}

const poiRow = (p: Poi, note?: string) =>
  h(
    'button',
    { type: 'button', onclick: () => open({ kind: 'poi', id: p.id }) },
    h('span', {}, '◆'),
    h('span', { class: 'name' }, p.title),
    h('span', { class: 'meta' }, [poiType(p), note].filter(Boolean).join(', ')),
  );

async function saveFile(file: File): Promise<void> {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------- Menu ----------

function applyTheme(): void {
  document.documentElement.dataset.theme = isDark(settings.theme) ? 'dark' : 'light';
}

function change(next: Partial<typeof settings>): void {
  Object.assign(settings, next);
  saveSettings(settings);
  // Many texts are created already translated: reloading is the safest and keeps the view.
  if (next.lang) {
    location.reload();
    return;
  }
  applyTheme();
  if (next.basemap || (next.theme && settings.basemap === 'auto')) view.setBasemap(settings);
  refresh();
}

function choices<K extends string>(id: string, names: Record<K, string>, current: K, pick: (k: K) => void): HTMLElement {
  return h(
    'div',
    { class: 'chips' },
    ...(Object.keys(names) as K[]).map((k) =>
      h('button', { type: 'button', id: `${id}-${k}`, class: 'chip', 'aria-pressed': String(k === current), onclick: () => pick(k) }, names[k]),
    ),
  );
}

const translated = <K extends string>(names: Record<K, string>) =>
  Object.fromEntries(Object.entries<string>(names).map(([k, v]) => [k, t(v)])) as Record<K, string>;

const SHOW: { id: string; name: string; dot: HTMLElement; on: () => boolean; flip: () => void }[] = [
  ...(['stop', 'gym', 'powerspot', 'wayspot'] as PoiType[]).map((k) => ({
    id: k,
    name: { stop: t('PokéStops'), gym: t('Gyms'), powerspot: t('Power Spots'), wayspot: t('Out of the game') }[k],
    dot: h('span', { class: 'dot poi', style: `background:${POI_COLORS[k]}` }),
    on: () => !hiddenPois.has(k),
    flip: () => toggle(hiddenPois, k),
  })),
  ...(Object.keys(LEVELS) as Level[]).map((l) => ({
    id: l,
    name: { high: t('Good candidates'), medium: t('Possible candidates'), low: t('Doubtful candidates'), no: t('Not eligible') }[l],
    dot: h('span', { class: `dot ${l}` }),
    on: () => filters.levels.has(l),
    flip: () => toggle(filters.levels, l),
  })),
];

const toggleRow = (id: string, name: string, dot: HTMLElement, on: boolean, change: () => void) =>
  h('label', { class: 'switch' }, dot, h('span', {}, name), h('input', { id, type: 'checkbox', role: 'switch', checked: on, onchange: change }));

const rangeRow = () =>
  toggleRow('show-range', t('{m} m circles around stops', { m: POWERSPOT_MIN_M }), h('span', { class: 'dot ring' }), settings.range, () => {
    settings.range = !settings.range;
    saveSettings(settings);
    refresh();
  });

function showTab(): HTMLElement[] {
  return [
    h('h2', {}, t('What the map shows')),
    ...SHOW.map((o) =>
      toggleRow(`show-${o.id}`, o.name, o.dot, o.on(), () => {
        o.flip();
        settings.hide = SHOW.filter((x) => !x.on()).map((x) => x.id);
        saveSettings(settings);
      }),
    ),
    rangeRow(),
    h('p', { class: 'soft small' }, t('The circles are seen up close. Outside them there is room for a Power Spot.')),
  ];
}

function layerTab(): HTMLElement[] {
  const pick = (k: BasemapId) => {
    if (k === 'pnoa') flash(t('The aerial imagery comes from IGN and only covers Spain.'));
    change({ basemap: k });
  };
  return [h('h2', {}, t('Map layer')), choices<BasemapId>('map', translated(BASEMAPS), settings.basemap, pick)];
}

function lookTab(): HTMLElement[] {
  return [
    h('h2', {}, t('Appearance and language')),
    choices<Theme>('theme', translated(THEMES), settings.theme, (theme) => change({ theme })),
    choices<Lang>('lang', LANGS, settings.lang, (lang) => change({ lang })),
  ];
}

const city = h('input', { id: 'city', type: 'search', name: 'q', placeholder: t('City or address'), 'aria-label': t('Search for a city or address'), autocomplete: 'off' });
const nav = h('nav', {});
menu.append(h('form', { id: 'search', role: 'search', onsubmit: search }, city, h('button', { type: 'submit' }, t('Search'))), nav);

let lastMenu = '';
/** Everything that is not looking at the map. Every row works the same: it opens its own page. */
function renderMenu(): void {
  const go = (to: Tab, icon: string, name: string, value = '') =>
    h(
      'button',
      { type: 'button', id: `tab-${to}`, onclick: () => show(to) },
      h('span', { class: 'glyph', 'aria-hidden': 'true' }, icon),
      h('span', { class: 'name' }, name),
      h('span', { class: 'value' }, value),
      h('span', { class: 'glyph', 'aria-hidden': 'true' }, '›'),
    );
  const places = new Set([...store.stops('pending'), ...store.drafts(), ...store.own()].map((s) => s.id)).size;
  const rows = [
    h('h3', {}, t('Places')),
    go('favourites', '★', t('Favourites and drafts'), places ? String(places) : ''),
    go('candidates', '●', t('Candidates in this area'), visible.length ? String(visible.length) : ''),
    go('cells', '▦', t('Cells close to a gym')),
    h('h3', {}, t('Map')),
    go('show', '◆', t('What the map shows'), `${SHOW.filter((o) => o.on()).length}/${SHOW.length}`),
    go('layer', '◱', t('Map layer'), t(BASEMAPS[settings.basemap] ?? BASEMAPS.auto)),
    h('h3', {}, t('Settings')),
    go('load', '⇩', t('Load POIs'), store.pois.size ? String(store.pois.size) : ''),
    go('look', '⚙\uFE0E', t('Appearance and language')),
  ];
  const next = rows.map((e) => e.outerHTML).join('');
  if (next === lastMenu) return;
  lastMenu = next;
  const focused = document.activeElement?.id;
  const had = nav.contains(document.activeElement);
  nav.replaceChildren(...rows);
  if (had && focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

function showMenu(on: boolean, focus?: string): void {
  if (on && wide.matches) show(undefined);
  const drawer = on && !wide.matches;
  menu.hidden = !drawer;
  $('scrim').hidden = !drawer;
  menuButton.setAttribute('aria-expanded', String(drawer));
  if (on && focus) menu.querySelector<HTMLElement>(focus)?.focus();
  renderHint();
}
menuButton.addEventListener('click', () => showMenu(menu.hidden !== false));
wide.addEventListener('change', () => {
  showMenu(false);
  render();
});
$('scrim').addEventListener('click', () => showMenu(false));
$('propose').addEventListener('click', () => startPlacing(view.middle));
$('retry').addEventListener('click', () => {
  retries = 0;
  places.retry(view.bounds);
});
$('close').addEventListener('click', () => show(undefined));
$('back').addEventListener('click', () => {
  if (detail && screen) return open(undefined);
  show(undefined);
  showMenu(true);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!menu.hidden) {
    showMenu(false);
    menuButton.focus();
  } else show(undefined);
});

onSystemTheme(() => {
  if (settings.theme === 'auto') change({ theme: 'auto' });
});

/** The fixed texts of index.html are in English and are replaced on start. */
function translatePage(): void {
  document.documentElement.lang = getLang();
  const label = (id: string, text: string) => $(id).setAttribute('aria-label', text);
  label('open-menu', t('Menu'));
  label('menu', t('Menu'));
  label('map', t('Map'));
  label('handle', t('Expand or collapse the panel'));
  label('close', t('Close'));
  label('back', t('Back'));
  label('progress', t('Searching for candidates in this area.'));
  $('propose').textContent = `＋ ${t('Propose a stop')}`;
  $('retry').textContent = t('Load missing candidates');
}
translatePage();

async function search(e: Event): Promise<void> {
  e.preventDefault();
  const q = new FormData(e.currentTarget as HTMLFormElement).get('q')?.toString().trim();
  if (!q) return;
  try {
    // Only on submit: Nominatim's rules do not allow searching while typing.
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=${getLang()}&q=${encodeURIComponent(q)}`;
    const [hit] = (await (await fetch(url)).json()) as { lat: string; lon: string }[];
    if (!hit) return flash(t('Place not found.'));
    show(undefined);
    view.map.jumpTo({ center: [Number(hit.lon), Number(hit.lat)], zoom: 15 });
  } catch {
    flash(t('Search is not responding. Try again in a moment.'));
  }
}

const handle = $('handle');
let dragFrom: number | undefined;
/** Up expands the sheet; down shrinks it and then closes it. */
const resize = (up: boolean) => {
  if (up) panel.dataset.size = 'full';
  else if (panel.dataset.size === 'full') panel.dataset.size = 'half';
  else show(undefined);
};
handle.addEventListener('pointerdown', (e) => {
  dragFrom = e.clientY;
  handle.setPointerCapture(e.pointerId);
});
handle.addEventListener('pointerup', (e) => {
  const d = e.clientY - (dragFrom ?? e.clientY);
  if (Math.abs(d) > 20) resize(d < 0);
  else panel.dataset.size = panel.dataset.size === 'half' ? 'full' : 'half';
});
handle.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp') resize(true);
  if (e.key === 'ArrowDown') resize(false);
});
// The map controls stay above the sheet, whatever its height.
new ResizeObserver(() => document.documentElement.style.setProperty('--sheet', `${panel.hidden ? 0 : panel.offsetHeight}px`)).observe(panel);

// First-time visitors start in their own area, wherever they live.
if (firstVisit && !store.pois.size) {
  navigator.geolocation?.getCurrentPosition(
    (p) => {
      // If they have searched for another place in the meantime, the map is not moved.
      if (view.zoom < MIN_LOAD_ZOOM) view.map.jumpTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 15 });
    },
    () => {},
    { maximumAge: 600_000, timeout: 20_000 },
  );
}

// Without waiting for the basemap: candidates and cells do not depend on it.
onMove();

async function receiveRoute(code: string): Promise<void> {
  const stops = await decodeRoute(code);
  // Out of the URL, so that reloading does not add back what you remove.
  const rest = location.hash.slice(1).split('&').filter((p) => !p.startsWith('route='));
  history.replaceState(null, '', `#${rest.join('&')}`);
  if (!stops.length) return flash(t('That link does not contain readable favourites.'));
  store.receive(stops);
  show('favourites');
  view.goTo(stops[0], 15);
  flash(t('Favourites received: {n}.', { n: stops.length }));
}
if (incoming !== null) void receiveRoute(incoming);
// With the app already open, the link only changes the hash and does not reload the page.
window.addEventListener('hashchange', () => {
  upgradeHash();
  const code = new URLSearchParams(location.hash.slice(1)).get('route');
  if (code !== null) void receiveRoute(code);
});

// Another tab of the app has saved changes: otherwise this one would show old data and overwrite them.
window.addEventListener('storage', (e) => {
  if (e.key === DATA_KEY || e.key === null) store.reload();
  if (e.key === CAPTURE_KEY) refresh();
});

// ---------- New version ----------

/** A tab left open for days still runs the old code: it says so when you return to it. */
const running = document.querySelector<HTMLScriptElement>('script[src*="assets/"]')?.getAttribute('src');
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !running) return;
  const page = await fetch('./', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  if (page.includes('assets/') && !page.includes(running)) flash(t('There is a new version. Reload the page to use it.'));
});
