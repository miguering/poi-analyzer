import { upgradeHash } from './legacy';
import './style.css';
import { gymReachable, matches, SCHOOL_WHY, score, summarize, toCandidate, type Candidate, type CellSummary, type Filters } from './analysis';
import { listenForCapture } from './bridge';
import { getLang, LANGS, setLang, t, type Lang } from './i18n';
import { BASEMAPS, isDark, loadSettings, onSystemTheme, saveSettings, THEMES, type BasemapId, type Theme } from './settings';
import { CATEGORIES, LEVELS, type Category, type Level } from './classify';
import { h, link } from './dom';
import { isOldScript, parseFile, reviewedCells, SCRIPT_VERSION } from './importer';
import { MapView, POI_COLORS, type Hit } from './map';
import { firstVisit, saveView, startView } from './start';
import { PlaceLoader, type LoaderState } from './overpass';
import { decodeRoute, type Stop } from './route';
import { createRouteView } from './routeView';
import { gymsFor, POWERSPOT_MIN_M, toNextGym } from './rules';
import { SchoolIndex } from './schools';
import { cellCenter, cellKey, cellToken, cover, parseKey, type LatLng } from './s2';
import { isManual, KEY as DATA_KEY, l14Of, l17Of, MARKS, occupies, POI_TYPES, Store, type Mark, type Poi, type PoiType } from './store';

type Tab = 'candidates' | 'cells' | 'favourites' | 'load';
type Detail = { kind: 'candidate' | 'poi' | 'stop'; id: string } | { kind: 'cell'; l17: string; at: LatLng };

const MIN_LOAD_ZOOM = 14;
const LIST_MAX = 120;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const content = $('content');
const panel = $('panel');
const notice = $('notice');

const settings = loadSettings();
setLang(settings.lang);
applyTheme();

// Before creating the map, which also writes to the URL.
const incoming = new URLSearchParams(location.hash.slice(1)).get('route');

const candidates = new Map<string, Candidate>();
const schools = new SchoolIndex();
const filters: Filters = {
  levels: new Set<Level>(['high', 'medium', 'low']),
  categories: new Set<Category>(),
  onlyFree: false,
  onlyGym: false,
  text: '',
};
/** Existing POI types hidden from the map. They still count towards gyms. */
const hiddenPois = new Set<PoiType>();
let tab: Tab = 'candidates';
let detail: Detail | undefined;
let loader: LoaderState = { pending: 0, failed: 0 };
let flashing: string | undefined;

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
    renderNotice();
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
});

function onMove(): void {
  if (view.zoom >= MIN_LOAD_ZOOM) places.request(view.bounds);
  saveView(view.map);
  renderNotice();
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
    renderShow();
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
  const shown = view.zoom < 13 ? [] : [...candidates.values()].filter((c) => near(c) && matches(c, filters, store));
  view.drawCandidates(shown, store.marks, (k) => store.isOccupied(k));
  view.drawPois(view.zoom < 11.5 ? [] : [...store.pois.values()].filter((p) => near(p) && !hiddenPois.has(shownType(p))));
  view.drawRoute(store.stops('pending'));
  visible = shown.filter((c) => c.lat >= b.south && c.lat <= b.north && c.lng >= b.west && c.lng <= b.east);
}

function renderNotice(): void {
  const button = (text: string, run: () => void) => h('button', { type: 'button', onclick: run }, text);
  let body: (Node | string)[] = [];
  if (flashing) body = [flashing];
  else if (view.zoom < MIN_LOAD_ZOOM) body = [t('Zoom in to search for candidates')];
  else if (loader.pending) body = [t('Searching OpenStreetMap for candidates ({n})', { n: loader.pending })];
  else if (loader.failed)
    body = [t('OpenStreetMap did not respond for part of the map.'), button(t('Retry'), () => places.retry(view.bounds))];
  notice.replaceChildren(...body);
  notice.hidden = !body.length;
}

function flash(text: string): void {
  flashing = text;
  renderNotice();
  setTimeout(() => {
    if (flashing !== text) return;
    flashing = undefined;
    renderNotice();
  }, 6000);
}

function onHit(hit: Hit): void {
  open(hit.kind === 'point' ? { kind: 'cell', l17: l17Of(hit.at), at: hit.at } : hit, false);
}

const stopOf = (id: string) => store.route.find((s) => s.id === id);

function open(d: Detail | undefined, move = true): void {
  detail = d;
  let at: LatLng | undefined;
  if (d?.kind === 'candidate') at = candidates.get(d.id);
  if (d?.kind === 'poi') at = store.pois.get(d.id);
  if (d?.kind === 'stop') at = stopOf(d.id);
  if (d?.kind === 'stop') tab = 'favourites';
  view.select(d?.kind === 'cell' ? d.l17 : at && l17Of(at), at);
  if (at && move) view.goTo(at);
  if (d && panel.dataset.size === 'peek') panel.dataset.size = 'half';
  render();
  content.scrollTop = 0;
}

// ---------- Panel ----------

let lastBody = '';
function render(): void {
  const c = detail?.kind === 'candidate' ? candidates.get(detail.id) : undefined;
  const p = detail?.kind === 'poi' ? store.pois.get(detail.id) : undefined;
  const focused = document.activeElement?.id;
  // Repainting under the finger closes the keyboard and the disclosures, so their state is kept.
  const opened = [...content.querySelectorAll('details[open]')].map((d) => d.id);
  const scroll = content.scrollTop;
  const s = detail?.kind === 'stop' ? stopOf(detail.id) : undefined;
  let body: HTMLElement[];
  if (c) body = candidateDetail(c);
  else if (p) body = poiDetail(p);
  else if (s) body = routeView.detail(s);
  else if (detail?.kind === 'cell') body = cellDetail(detail.l17, detail.at);
  else body = [tabs(), ...{ candidates: candidatesTab, cells: cellsTab, favourites: routeView.tab, load: dataTab }[tab]()];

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

function tabs(): HTMLElement {
  const names: Record<Tab, string> = { candidates: t('Candidates'), cells: t('Cells'), favourites: t('Favourites'), load: t('Load POIs') };
  return h(
    'div',
    { class: 'tabs', role: 'tablist' },
    ...(Object.keys(names) as Tab[]).map((k) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `tab-${k}`,
          'aria-selected': String(k === tab),
          onclick: () => {
            tab = k;
            render();
            content.scrollTop = 0;
          },
        },
        names[k],
      ),
    ),
  );
}

function toggle<T>(set: Set<T>, v: T): void {
  if (!set.delete(v)) set.add(v);
  refresh();
}

const check = (id: string, text: string, on: boolean, change: () => void) =>
  h('label', { class: 'check' }, h('input', { id, type: 'checkbox', checked: on, onchange: change }), text);

const shownType = (p: Poi): PoiType => (p.absent ? 'wayspot' : p.type);
const POI_CHIPS: Record<PoiType, string> = { stop: 'PokéStops', gym: 'Gyms', powerspot: 'Power Spots', wayspot: 'Out of the game' };

let lastShow = '';
/** On top of the map and always at hand: which existing POIs and candidates are shown. */
function renderShow(): void {
  const total: Record<Level, number> = { high: 0, medium: 0, low: 0, no: 0 };
  const b = view.bounds;
  const any: Filters = { ...filters, levels: new Set(Object.keys(LEVELS) as Level[]) };
  for (const c of candidates.values()) {
    if (c.lat < b.south || c.lat > b.north || c.lng < b.west || c.lng > b.east) continue;
    if (matches(c, any, store)) total[c.verdict.level]++;
  }
  const pois: Record<PoiType, number> = { stop: 0, gym: 0, powerspot: 0, wayspot: 0 };
  for (const p of store.pois.values()) {
    if (p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east) pois[shownType(p)]++;
  }
  const chip = (id: string, dot: HTMLElement, name: string, n: number, title: string, on: boolean, onclick: () => void) =>
    h('button', { type: 'button', id, class: 'chip', title, 'aria-pressed': String(on), onclick }, dot, `${name} ${n}`);
  const chips = [
    ...(Object.keys(POI_CHIPS) as PoiType[]).map((k) =>
      chip(`poi-${k}`, h('span', { class: 'dot poi', style: `background:${POI_COLORS[k]}` }), t(POI_CHIPS[k]), pois[k], t(POI_TYPES[k]), !hiddenPois.has(k), () => toggle(hiddenPois, k)),
    ),
    ...(Object.keys(LEVELS) as Level[]).map((l) =>
      chip(`level-${l}`, h('span', { class: `dot ${l}` }), t(LEVELS[l].name), total[l], t(LEVELS[l].hint), filters.levels.has(l), () => toggle(filters.levels, l)),
    ),
  ];
  const next = chips.map((c) => c.outerHTML).join('');
  if (next === lastShow) return;
  lastShow = next;
  const box = $('show');
  const focused = box.contains(document.activeElement) ? document.activeElement!.id : undefined;
  const scroll = box.scrollLeft;
  box.replaceChildren(...chips);
  box.scrollLeft = scroll;
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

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

function cellStatus(l17: string): string {
  if (store.isOccupied(l17)) return t('cell taken');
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
    h('span', { class: 'meta' }, [t(c.verdict.label), cellStatus(c.l17), mark && t(MARKS[mark]).toLowerCase()].filter(Boolean).join(', ')),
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
  if (!useful.length) return [h('p', { class: 'soft' }, t('Zoom in on the map to see the cells in this area.'))];
  return [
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

const back = () => h('button', { type: 'button', class: 'back', onclick: () => open(undefined) }, t('← Back'));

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
  const nearText = near ? t('The nearest stop or gym is “{name}”, {m} m away.', { name: near.poi.title, m: Math.round(near.meters) }) : '';
  if (store.isOccupied(l17)) {
    const spot =
      near && near.meters < POWERSPOT_MIN_M
        ? t('It does not look suitable for a Power Spot either, which needs about {m} m of separation.', { m: POWERSPOT_MIN_M })
        : t('It could appear as a Power Spot, but the game decides that.');
    return h('div', { class: 'fact' }, h('strong', {}, t('The L17 cell is already taken')), h('p', {}, `${t('It would not become a PokéStop.')} ${spot} ${nearText}`));
  }
  if (!store.reviewed.has(l14)) {
    return h(
      'div',
      { class: 'fact' },
      h('strong', {}, t('Cell not reviewed')),
      h('p', {}, `${t('There is no recorded stop in this L17 cell, but you have not loaded the POIs in this area yet.')} ${nearText}`),
    );
  }
  const gym = gymsFor(n + 1) > gymsFor(n);
  return h(
    'div',
    { class: gym ? 'fact gym' : 'fact good' },
    h('strong', {}, gym ? t('Would add a PokéStop and a new gym') : t('Would add a PokéStop')),
    h('p', {}, `${t('The L14 cell would go from {n} to {m}.', { n, m: n + 1 })} ${gym ? '' : missingText(toNextGym(n + 1)) + '.'} ${nearText}`),
  );
}

function goActions(p: LatLng): HTMLElement {
  const q = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  return h(
    'div',
    { class: 'actions' },
    Object.assign(link(`https://www.google.com/maps/dir/?api=1&destination=${q}`, t('Directions')), { className: 'main' }),
    link(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${q}`, 'Street View'),
    link(`https://www.google.com/maps/search/?api=1&query=${q}`, 'Google Maps'),
    link(`https://wayfarer.scopely.com/mapview?lat=${p.lat.toFixed(6)}&lng=${p.lng.toFixed(6)}&z=17`, 'Wayfarer'),
  );
}

function candidateDetail(c: Candidate): HTMLElement[] {
  const mark = store.marks.get(c.id);
  const duplicate = store.nearest(c);
  return [
    back(),
    h('h2', {}, c.title),
    h('p', { class: 'soft' }, h('span', { class: `dot ${c.verdict.level}` }), ` ${t(c.verdict.label)}, ${t(LEVELS[c.verdict.level].one)}`),
    h('p', {}, t(c.verdict.why)),
    ...(c.school && c.verdict.why === SCHOOL_WHY ? [h('p', { class: 'soft small' }, t('School: {name}', { name: c.school }))] : []),
    ...(duplicate && duplicate.meters < 20
      ? [h('div', { class: 'fact' }, h('strong', {}, t('Possible duplicate')), h('p', {}, t('“{name}” is {m} m away.', { name: duplicate.poi.title, m: Math.round(duplicate.meters) })))]
      : []),
    outcome(c, c.l17),
    goActions(c),
    h(
      'div',
      { class: 'actions' },
      ...(Object.keys(MARKS) as Mark[]).map((m) =>
        h(
          'button',
          { type: 'button', id: `mark-${m}`, 'aria-pressed': String(mark === m), onclick: () => store.setMark(c.id, mark === m ? undefined : m, c) },
          t(MARKS[m]),
        ),
      ),
    ),
    ...(stopOf(c.id)
      ? [h('div', { class: 'actions' }, h('button', { type: 'button', id: 'propose', class: 'main', onclick: () => open({ kind: 'stop', id: c.id }) }, t('Submit to Wayfarer')))]
      : []),
    h(
      'details',
      { id: 'tags' },
      h('summary', {}, t('OpenStreetMap data')),
      h('dl', {}, ...Object.entries(c.tags).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      link(`https://www.openstreetmap.org/${c.id}`, t('View on OpenStreetMap')),
    ),
    h('button', { type: 'button', class: 'back', onclick: () => open({ kind: 'cell', l17: c.l17, at: c }, false) }, t('View its cell →')),
  ];
}

const isInactive = (p: Poi) => p.type === 'wayspot' && /(STOP|GYM) INACTIVE/.test(p.game ?? '');
const poiType = (p: Poi) => (p.absent ? `${t(POI_TYPES[p.type])}, ${t('not in the game')}` : t(POI_TYPES[p.type]));

function poiDetail(p: Poi): HTMLElement[] {
  return [
    back(),
    h('h2', {}, p.title),
    h('p', { class: 'soft' }, poiType(p)),
    ...(p.game ? [h('p', { class: 'soft small' }, t('Wayfarer data: {game}', { game: p.game }))] : []),
    ...(isInactive(p)
      ? [h('div', { class: 'fact' }, h('p', {}, t('Wayfarer lists it as inactive in Pokémon GO, so it no longer counts towards gyms.')))]
      : []),
    ...(p.game === undefined && !isManual(p) && occupies(p)
      ? [h('p', { class: 'soft small' }, t('It is not known whether it is active: it was loaded with an old script. The new one is in “Load POIs”.'))]
      : []),
    goActions(p),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: () => open({ kind: 'cell', l17: l17Of(p), at: p }, false) }, t('View its cell')),
      ...(p.type === 'stop' || p.type === 'gym'
        ? [h('button', { type: 'button', id: 'absent', 'aria-pressed': String(!!p.absent), onclick: () => store.toggleAbsent(p.id) }, t('Not in the game'))]
        : []),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            store.removePoi(p.id);
            open(undefined);
          },
        },
        t('Remove this POI'),
      ),
    ),
  ];
}

function cellDetail(l17: string, at: LatLng): HTMLElement[] {
  const l14 = l14Of(l17);
  const n = store.count(l14);
  const reviewed = store.reviewed.has(l14);
  const here = [...candidates.values()].filter((c) => c.l17 === l17 && c.verdict.level !== 'no').sort((a, b) => score(b, store) - score(a, store));
  const pois = store.poisIn(l17);
  const byHand = store.occupied.has(l17);
  const locked = pois.some(occupies);
  const name = h('input', { id: 'poi-name', class: 'field', placeholder: t('POI name'), 'aria-label': t('POI name') }) as HTMLInputElement;
  const add = (type: PoiType) => {
    store.addPois([{ id: `manual-${Date.now()}`, title: name.value.trim() || t(POI_TYPES[type]), lat: at.lat, lng: at.lng, type }]);
    flash(t('POI added.'));
  };
  return [
    back(),
    h('h2', {}, n === 1 ? t('L14 cell with 1 stop or gym') : t('L14 cell with {n} stops and gyms', { n })),
    h('p', {}, reviewed ? missingText(toNextGym(n)) + '.' : t('Not reviewed yet: there may be stops that are not recorded here.')),
    h(
      'div',
      { class: 'actions' },
      h(
        'button',
        { type: 'button', id: 'review', 'aria-pressed': String(reviewed), onclick: () => store.toggleReviewed(l14) },
        reviewed ? t('Reviewed') : t('Mark L14 as reviewed'),
      ),
    ),
    ...(n ? [countedList(l14)] : []),
    h('h3', {}, t('Selected L17 cell')),
    ...schoolWarning(at),
    outcome(at, l17),
    ...(locked
      ? []
      : [
          h(
            'div',
            { class: 'actions' },
            h('button', { type: 'button', id: 'occupy', 'aria-pressed': String(byHand), onclick: () => store.toggleOccupied(l17) }, byHand ? t('Marked as taken') : t('Mark as taken')),
          ),
        ]),
    ...(pois.length ? [h('ul', { class: 'list' }, ...pois.map((p) => h('li', {}, poiRow(p))))] : []),
    ...(here.length
      ? [h('h3', {}, t('Candidates in this cell')), h('ul', { class: 'list' }, ...here.slice(0, 40).map((c) => h('li', {}, candidateRow(c))))]
      : []),
    h(
      'details',
      { id: 'add-poi' },
      h('summary', {}, t('Add an existing POI at this point')),
      name,
      h(
        'div',
        { class: 'actions' },
        ...(Object.keys(POI_TYPES) as PoiType[]).map((k) => h('button', { type: 'button', onclick: () => add(k) }, t(POI_TYPES[k]))),
      ),
    ),
    h('div', { class: 'actions' }, h('button', { type: 'button', id: 'add-stop', onclick: () => addStop(at) }, t('Add this spot to favourites'))),
    goActions(at),
    h('p', { class: 'soft small' }, `S2 L17 ${cellToken(parseKey(l17))}, L14 ${cellToken(parseKey(l14))}`),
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

function addStop(at: LatLng): void {
  const stop: Stop = { id: `punto/${at.lat.toFixed(6)},${at.lng.toFixed(6)}`, title: t('New spot'), lat: at.lat, lng: at.lng };
  store.setMark(stop.id, 'pending', stop);
  open({ kind: 'stop', id: stop.id }, false);
}

const poiRow = (p: Poi, note?: string) =>
  h(
    'button',
    { type: 'button', onclick: () => open({ kind: 'poi', id: p.id }) },
    h('span', {}, '◆'),
    h('span', { class: 'name' }, p.title),
    h('span', { class: 'meta' }, [poiType(p), note].filter(Boolean).join(', ')),
  );

const CAPTURE_KEY = 'poi-analyzer.capture';
interface CaptureLog {
  at: number;
  script?: string;
  total: number;
  added: number;
  removed: number;
  inactive: number;
}

/** What the last capture brought and with which script, to spot problems at a glance. */
function lastCapture(): HTMLElement[] {
  let log: CaptureLog | undefined;
  try {
    log = JSON.parse(localStorage.getItem(CAPTURE_KEY) ?? 'null') ?? undefined;
  } catch {
    /* unreadable log: not shown */
  }
  if (!log) return [];
  const when = new Date(log.at).toLocaleString(getLang(), { dateStyle: 'short', timeStyle: 'short' });
  return [
    h(
      'div',
      { class: 'fact', id: 'last-capture' },
      h('strong', {}, t('Last capture: {when}', { when })),
      h('p', {}, t('POIs received: {n}. New: {a}. Removed: {r}. Inactive in the game: {i}.', { n: log.total, a: log.added, r: log.removed, i: log.inactive })),
      h('p', {}, log.script && !isOldScript(log.script) ? t('Script {v}, up to date.', { v: log.script }) : oldScript()),
    ),
  ];
}

const oldScript = () =>
  t('It came from an old script, which cannot tell inactive stops apart. Install {v}, delete any other “POI Analyzer” in Tampermonkey, reload Wayfarer and capture again.', { v: SCRIPT_VERSION });

function dataTab(): HTMLElement[] {
  const file = h('input', { type: 'file', accept: '.json,.geojson,.csv,.txt', hidden: true, onchange: () => void importFile(file.files?.[0]) }) as HTMLInputElement;
  return [
    h('h2', {}, t('{n} POIs saved', { n: store.pois.size })),
    h('p', { class: 'soft' }, t('{n} cells marked by hand and {m} L14 cells reviewed. Everything is stored only in this browser.', { n: store.occupied.size, m: store.reviewed.size })),
    ...lastCapture(),
    h('h3', {}, t('Bring them from Wayfarer')),
    h(
      'ol',
      {},
      h('li', {}, t('Install the extension '), link('https://www.tampermonkey.net/', 'Tampermonkey'), t('. On mobile it works with Firefox for Android.')),
      h('li', {}, t('Install the '), link(new URL(`wayfarer.user.js?v=${SCRIPT_VERSION}`, location.href.split('#')[0]).href, t('capture script')), '.'),
      h('li', {}, t('Open the '), h('a', { href: wayfarerHere(), onclick: openWayfarer }, t('Wayfarer map here')), t(' while signed in, and pan around the area zoomed in.')),
      h('li', {}, t('POIs arrive here on their own as you move that map.')),
    ),
    h(
      'p',
      { class: 'soft small' },
      t('The script reads what Wayfarer already shows you and saves the drafts you ask for. Your cookies never leave your browser. Even so, the Scopely terms forbid extracting its content and automating its site, and your account could be suspended.'),
    ),
    h('h3', {}, t('Backup and transfer')),
    h('p', { class: 'soft' }, t('Export on your computer and import on your phone to take the data with you. GeoJSON and CSV with lat and lng columns also work.')),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: () => file.click() }, t('Import file')),
      h('button', { type: 'button', onclick: () => void exportFile() }, t('Export my data')),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            if (confirm(t('Delete all your POIs, cells and marks from this browser?'))) store.clear();
          },
        },
        t('Delete everything'),
      ),
    ),
    file,
  ];
}

/** Without `noopener`, so that the script can pass the POIs to this tab with no button to press. */
function openWayfarer(e: Event): void {
  if (window.open(wayfarerHere(), 'poi-analyzer-wayfarer')) e.preventDefault();
}

function wayfarerHere(): string {
  const c = view.map.getCenter().wrap();
  return `https://wayfarer.scopely.com/mapview?lat=${c.lat.toFixed(5)}&lng=${c.lng.toFixed(5)}&z=16`;
}

async function importFile(file: File | undefined): Promise<void> {
  if (!file) return;
  const data = parseFile(await file.text());
  const n = data.pois.length + data.occupied.length + data.reviewed.length + Object.keys(data.marks).length;
  if (!n) return flash(t('No POIs found in that file. It needs lat and lng coordinates.'));
  store.import(data);
  flash(t('{n} POIs imported.', { n: data.pois.length }));
}

const exportFile = () => saveFile(new File([JSON.stringify(store.snapshot())], 'poi-analyzer.json', { type: 'application/json' }));

async function saveFile(file: File): Promise<void> {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------- Fixed controls ----------

const settingsPanel = $('settings');
const openSettings = $('open-settings');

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
  renderSettings();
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

function renderSettings(): void {
  const focused = document.activeElement?.id;
  const pickMap = (k: BasemapId) => {
    if (k === 'pnoa') flash(t('The aerial imagery comes from IGN and only covers Spain.'));
    change({ basemap: k });
  };
  settingsPanel.replaceChildren(
    h('h3', {}, t('Map')),
    choices<BasemapId>('map', translated(BASEMAPS), settings.basemap, pickMap),
    h('h3', {}, t('Mode')),
    choices<Theme>('theme', translated(THEMES), settings.theme, (theme) => change({ theme })),
    h('h3', {}, t('Language')),
    choices<Lang>('lang', LANGS, settings.lang, (lang) => change({ lang })),
  );
  if (focused) document.getElementById(focused)?.focus();
}

function showSettings(on: boolean): void {
  if (on) renderSettings();
  settingsPanel.hidden = !on;
  openSettings.setAttribute('aria-expanded', String(on));
}
openSettings.addEventListener('click', () => showSettings(settingsPanel.hidden !== false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !settingsPanel.hidden) {
    showSettings(false);
    openSettings.focus();
  }
});
$('map').addEventListener('pointerdown', () => showSettings(false));

onSystemTheme(() => {
  if (settings.theme === 'auto') change({ theme: 'auto' });
});

/** The fixed texts of index.html are in English and are replaced on start. */
function translatePage(): void {
  document.documentElement.lang = getLang();
  openSettings.textContent = t('Layers');
  $('show').setAttribute('aria-label', t('What the map shows'));
  $('handle').setAttribute('aria-label', t('Expand or collapse the panel'));
  $('map').setAttribute('aria-label', t('Map'));
  const input = $('search').querySelector('input')!;
  input.placeholder = t('Search for a city or address');
  input.setAttribute('aria-label', input.placeholder);
  $('search').querySelector('button')!.textContent = t('Search');
}
translatePage();

$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = new FormData(e.currentTarget as HTMLFormElement).get('q')?.toString().trim();
  if (!q) return;
  try {
    // Only on submit: Nominatim's rules do not allow searching while typing.
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=${getLang()}&q=${encodeURIComponent(q)}`;
    const [hit] = (await (await fetch(url)).json()) as { lat: string; lon: string }[];
    if (!hit) return flash(t('Place not found.'));
    (document.activeElement as HTMLElement | null)?.blur();
    view.map.jumpTo({ center: [Number(hit.lon), Number(hit.lat)], zoom: 15 });
  } catch {
    flash(t('Search is not responding. Try again in a moment.'));
  }
});

const handle = $('handle');
const SIZES = ['peek', 'half', 'full'] as const;
let dragFrom: number | undefined;
const resize = (step: number) => {
  const i = SIZES.indexOf(panel.dataset.size as (typeof SIZES)[number]);
  panel.dataset.size = SIZES[Math.min(2, Math.max(0, i + step))];
};
handle.addEventListener('pointerdown', (e) => {
  dragFrom = e.clientY;
  handle.setPointerCapture(e.pointerId);
});
handle.addEventListener('pointerup', (e) => {
  const d = e.clientY - (dragFrom ?? e.clientY);
  if (Math.abs(d) > 20) resize(d < 0 ? 1 : -1);
  else panel.dataset.size = panel.dataset.size === 'half' ? 'peek' : 'half';
});
handle.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp') resize(1);
  if (e.key === 'ArrowDown') resize(-1);
});

// First-time visitors start in their own area, wherever they live.
if (firstVisit && !store.pois.size) {
  flash(t('Search for your city or let the browser use your location.'));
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
  tab = 'favourites';
  open(undefined);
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

let session: CaptureLog | undefined;
listenForCapture(({ pois, views, script }, live) => {
  const { added, removed } = store.applyCapture(pois, reviewedCells(views));
  const inactive = pois.filter((p) => isInactive(p)).length;
  // Live, a batch arrives with every map movement: they add up to a single capture.
  const prev = live ? session : undefined;
  const log: CaptureLog = {
    at: Date.now(),
    script,
    total: (prev?.total ?? 0) + pois.length,
    added: (prev?.added ?? 0) + added,
    removed: (prev?.removed ?? 0) + removed,
    inactive: (prev?.inactive ?? 0) + inactive,
  };
  session = live ? log : undefined;
  try {
    localStorage.setItem(CAPTURE_KEY, JSON.stringify(log));
  } catch {
    /* no space left: the store already warns about saving */
  }
  if (live) {
    flash(t('POIs arriving from Wayfarer: {n} new.', { n: log.added }));
    // While you look at Wayfarer this map follows you; if it is in front of you, it does not move by itself.
    const at = views.at(-1);
    if (document.hidden && at) view.map.jumpTo({ center: [(at.west + at.east) / 2, (at.south + at.north) / 2], zoom: 15 });
    return refresh();
  }
  tab = 'load';
  open(undefined);
  const got = t('Received {n} POIs from Wayfarer, {m} new.', { n: pois.length, m: added });
  flash(removed ? `${got} ${t('Removed {n} that are gone.', { n: removed })}` : got);
  if (pois[0]) view.map.jumpTo({ center: pois[0], zoom: 15 });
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
