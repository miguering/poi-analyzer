import './style.css';
import { gymReachable, matches, score, summarize, toCandidate, type Candidate, type CellSummary, type Filters } from './analysis';
import { listenForCapture } from './bridge';
import { getLang, LANGS, setLang, t, type Lang } from './i18n';
import { BASEMAPS, isDark, loadSettings, onSystemTheme, saveSettings, THEMES, type BasemapId, type Theme } from './settings';
import { CATEGORIES, LEVELS, type Category, type Level } from './classify';
import { h, link } from './dom';
import { parseFile, reviewedCells, SCRIPT_VERSION } from './importer';
import { MapView, POI_COLORS, type Hit } from './map';
import { firstVisit, saveView, startView } from './start';
import { PlaceLoader, type LoaderState } from './overpass';
import { decodeRoute, type Stop } from './route';
import { createRouteView } from './routeView';
import { gymsFor, POWERSPOT_MIN_M, toNextGym } from './rules';
import { cellCenter, cellKey, cellToken, cover, parseKey, type LatLng } from './s2';
import { isManual, KEY as DATA_KEY, l14Of, l17Of, MARKS, occupies, POI_TYPES, Store, type Mark, type Poi, type PoiType } from './store';

type Tab = 'candidatos' | 'celdas' | 'ruta' | 'datos';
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

// Antes de crear el mapa, que también escribe en la dirección.
const incoming = new URLSearchParams(location.hash.slice(1)).get('ruta');

const candidates = new Map<string, Candidate>();
const filters: Filters = {
  levels: new Set<Level>(['alta', 'media', 'baja']),
  categories: new Set<Category>(),
  onlyFree: false,
  onlyGym: false,
  text: '',
};
/** Tipos de POI existente que no se quieren ver en el mapa. Siguen contando para los gimnasios. */
const hiddenPois = new Set<PoiType>();
let tab: Tab = 'candidatos';
let detail: Detail | undefined;
let loader: LoaderState = { pending: 0, failed: 0 };
let flashing: string | undefined;

const store = new Store(
  localStorage,
  () => refresh(),
  () => flash(t('No queda espacio en el navegador. Exporta tus datos para no perderlos.')),
);
const view = new MapView(settings, startView(store.pois.values()), onMove, onHit, () => {
  flash(t('Esa capa no está disponible ahora. Se usa la normal.'));
  change({ basemap: 'auto' });
});
const places = new PlaceLoader(
  (list) => {
    for (const p of list) candidates.set(p.id, toCandidate(p));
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
  outcome: (at) => outcome(at, l17Of(at)),
});

function onMove(): void {
  if (view.zoom >= MIN_LOAD_ZOOM) places.request(view.bounds);
  saveView(view.map);
  renderNotice();
  refresh();
}

let scheduled = false;
/** Agrupa las actualizaciones: durante la carga llegan muchas seguidas. */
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
  view.drawRoute(store.stops('pendiente'));
  visible = shown.filter((c) => c.lat >= b.south && c.lat <= b.north && c.lng >= b.west && c.lng <= b.east);
}

function renderNotice(): void {
  const button = (text: string, run: () => void) => h('button', { type: 'button', onclick: run }, text);
  let body: (Node | string)[] = [];
  if (flashing) body = [flashing];
  else if (view.zoom < MIN_LOAD_ZOOM) body = [t('Acércate para buscar candidatos')];
  else if (loader.pending) body = [t('Buscando candidatos en OpenStreetMap ({n})', { n: loader.pending })];
  else if (loader.failed)
    body = [t('OpenStreetMap no ha respondido en parte del mapa.'), button(t('Reintentar'), () => places.retry(view.bounds))];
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
  if (d?.kind === 'stop') tab = 'ruta';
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
  // Repintar bajo el dedo cierra el teclado y los desplegables, así que se conserva su estado.
  const opened = [...content.querySelectorAll('details[open]')].map((d) => d.id);
  const scroll = content.scrollTop;
  const s = detail?.kind === 'stop' ? stopOf(detail.id) : undefined;
  let body: HTMLElement[];
  if (c) body = candidateDetail(c);
  else if (p) body = poiDetail(p);
  else if (s) body = routeView.detail(s);
  else if (detail?.kind === 'cell') body = cellDetail(detail.l17, detail.at);
  else body = [tabs(), ...{ candidatos: candidatesTab, celdas: cellsTab, ruta: routeView.tab, datos: dataTab }[tab]()];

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
  const names: Record<Tab, string> = { candidatos: t('Candidatos'), celdas: t('Celdas'), ruta: t('Favoritos'), datos: t('Cargar POIs') };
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
const POI_CHIPS: Record<PoiType, string> = { stop: 'Poképaradas', gym: 'Gimnasios', powerspot: 'Nodos', wayspot: 'Fuera del juego' };

let lastShow = '';
/** Encima del mapa y siempre a mano: qué POIs existentes y qué candidatos se ven. */
function renderShow(): void {
  const total: Record<Level, number> = { alta: 0, media: 0, baja: 0, no: 0 };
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
    placeholder: t('Filtrar por nombre o tipo'),
    'aria-label': t('Filtrar por nombre o tipo'),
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
      h('summary', {}, filters.categories.size || filters.onlyFree || filters.onlyGym ? t('Más filtros (activos)') : t('Más filtros')),
      check('only-free', t('Solo en celdas L17 libres'), filters.onlyFree, () => {
        filters.onlyFree = !filters.onlyFree;
        refresh();
      }),
      check('only-gym', t('Solo los que completarían un gimnasio'), filters.onlyGym, () => {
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
      ? [h('p', { class: 'soft small' }, t('Se listan {n} de {m}. En el mapa están todos: acércate o filtra.', { n: LIST_MAX, m: sorted.length }))]
      : []),
  ];
}

function emptyText(): string {
  if (view.zoom < MIN_LOAD_ZOOM) return t('Acércate en el mapa para ver los candidatos de la zona.');
  if (loader.pending) return t('Buscando candidatos en esta zona.');
  return t('No hay candidatos aquí con estos filtros. Mueve el mapa o activa más tipos.');
}

function cellStatus(l17: string): string {
  if (store.isOccupied(l17)) return t('celda ocupada');
  if (!store.reviewed.has(l14Of(l17))) return t('celda sin revisar');
  return toNextGym(store.count(l14Of(l17))) === 1 ? t('daría gimnasio') : t('celda libre');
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
  if (!useful.length) return [h('p', { class: 'soft' }, t('Acércate en el mapa para ver las celdas de la zona.'))];
  return [
    h('p', { class: 'soft small' }, t('Celdas L14 en pantalla, primero las que tienen más cerca un gimnasio.')),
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
            h('span', { class: `dot ${gymReachable(s) ? 'media' : ''}` }),
            h('span', { class: 'name' }, s.reviewed ? missingText(s.missing) : t('Sin revisar, {n} paradas anotadas', { n: s.count })),
            h('span', { class: 'meta' }, t('{n} huecos con candidatos buenos o posibles', { n: s.freeWithCandidates })),
          ),
        );
      }),
    ),
  ];
}

const missingText = (n: number) =>
  n === 0 ? t('Ya tiene los tres gimnasios posibles') : n === 1 ? t('Falta 1 para otro gimnasio') : t('Faltan {n} para otro gimnasio', { n });

const back = () => h('button', { type: 'button', class: 'back', onclick: () => open(undefined) }, t('← Volver'));

/** Qué pasaría en Pokémon GO si aquí se aceptara un Wayspot. */
function outcome(at: LatLng, l17: string): HTMLElement {
  const l14 = l14Of(l17);
  const n = store.count(l14);
  const near = store.nearest(at, occupies);
  const nearText = near ? t('La parada o gimnasio más cercano es «{name}», a {m} m.', { name: near.poi.title, m: Math.round(near.meters) }) : '';
  if (store.isOccupied(l17)) {
    const spot =
      near && near.meters < POWERSPOT_MIN_M
        ? t('Tampoco parece apto para nodo energético, que necesita unos {m} m de separación.', { m: POWERSPOT_MIN_M })
        : t('Podría salir como nodo energético, aunque eso lo decide el juego.');
    return h('div', { class: 'fact' }, h('strong', {}, t('La celda L17 ya está ocupada')), h('p', {}, `${t('No daría poképarada.')} ${spot} ${nearText}`));
  }
  if (!store.reviewed.has(l14)) {
    return h(
      'div',
      { class: 'fact' },
      h('strong', {}, t('Celda sin revisar')),
      h('p', {}, `${t('No consta ninguna parada en esta celda L17, pero aún no has cargado los POIs de la zona.')} ${nearText}`),
    );
  }
  const gym = gymsFor(n + 1) > gymsFor(n);
  return h(
    'div',
    { class: gym ? 'fact gym' : 'fact good' },
    h('strong', {}, gym ? t('Daría poképarada y un gimnasio nuevo') : t('Daría una poképarada')),
    h('p', {}, `${t('La celda L14 pasaría de {n} a {m}.', { n, m: n + 1 })} ${gym ? '' : missingText(toNextGym(n + 1)) + '.'} ${nearText}`),
  );
}

function goActions(p: LatLng): HTMLElement {
  const q = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  return h(
    'div',
    { class: 'actions' },
    Object.assign(link(`https://www.google.com/maps/dir/?api=1&destination=${q}`, t('Cómo llegar')), { className: 'main' }),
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
    ...(duplicate && duplicate.meters < 20
      ? [h('div', { class: 'fact' }, h('strong', {}, t('Puede ser un duplicado')), h('p', {}, t('«{name}» está a {m} m.', { name: duplicate.poi.title, m: Math.round(duplicate.meters) })))]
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
      ? [h('div', { class: 'actions' }, h('button', { type: 'button', id: 'propose', class: 'main', onclick: () => open({ kind: 'stop', id: c.id }) }, t('Proponer en Wayfarer')))]
      : []),
    h(
      'details',
      { id: 'tags' },
      h('summary', {}, t('Datos de OpenStreetMap')),
      h('dl', {}, ...Object.entries(c.tags).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      link(`https://www.openstreetmap.org/${c.id}`, t('Ver en OpenStreetMap')),
    ),
    h('button', { type: 'button', class: 'back', onclick: () => open({ kind: 'cell', l17: c.l17, at: c }, false) }, t('Ver su celda →')),
  ];
}

const isInactive = (p: Poi) => p.type === 'wayspot' && /(STOP|GYM) INACTIVE/.test(p.game ?? '');
const poiType = (p: Poi) => (p.absent ? `${t(POI_TYPES[p.type])}, ${t('no está en el juego')}` : t(POI_TYPES[p.type]));

function poiDetail(p: Poi): HTMLElement[] {
  return [
    back(),
    h('h2', {}, p.title),
    h('p', { class: 'soft' }, poiType(p)),
    ...(p.game ? [h('p', { class: 'soft small' }, t('Dato de Wayfarer: {game}', { game: p.game }))] : []),
    ...(isInactive(p)
      ? [h('div', { class: 'fact' }, h('p', {}, t('Wayfarer la da como inactiva en Pokémon GO, así que ya no cuenta para los gimnasios.')))]
      : []),
    ...(p.game === undefined && !isManual(p) && occupies(p)
      ? [h('p', { class: 'soft small' }, t('No se sabe si está activa: se cargó con un script antiguo. En «Cargar POIs» tienes el nuevo.'))]
      : []),
    goActions(p),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: () => open({ kind: 'cell', l17: l17Of(p), at: p }, false) }, t('Ver su celda')),
      ...(p.type === 'stop' || p.type === 'gym'
        ? [h('button', { type: 'button', id: 'absent', 'aria-pressed': String(!!p.absent), onclick: () => store.toggleAbsent(p.id) }, t('No está en el juego'))]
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
        t('Quitar este POI'),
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
  const name = h('input', { id: 'poi-name', class: 'field', placeholder: t('Nombre del POI'), 'aria-label': t('Nombre del POI') }) as HTMLInputElement;
  const add = (type: PoiType) => {
    store.addPois([{ id: `manual-${Date.now()}`, title: name.value.trim() || t(POI_TYPES[type]), lat: at.lat, lng: at.lng, type }]);
    flash(t('POI añadido.'));
  };
  return [
    back(),
    h('h2', {}, n === 1 ? t('Celda L14 con 1 parada o gimnasio') : t('Celda L14 con {n} paradas y gimnasios', { n })),
    h('p', {}, reviewed ? missingText(toNextGym(n)) + '.' : t('Aún sin revisar: puede haber paradas que no estén anotadas aquí.')),
    h(
      'div',
      { class: 'actions' },
      h(
        'button',
        { type: 'button', id: 'review', 'aria-pressed': String(reviewed), onclick: () => store.toggleReviewed(l14) },
        reviewed ? t('Revisada') : t('Marcar L14 como revisada'),
      ),
    ),
    ...(n ? [countedList(l14)] : []),
    h('h3', {}, t('Celda L17 seleccionada')),
    outcome(at, l17),
    ...(locked
      ? []
      : [
          h(
            'div',
            { class: 'actions' },
            h('button', { type: 'button', id: 'occupy', 'aria-pressed': String(byHand), onclick: () => store.toggleOccupied(l17) }, byHand ? t('Marcada como ocupada') : t('Marcar como ocupada')),
          ),
        ]),
    ...(pois.length ? [h('ul', { class: 'list' }, ...pois.map((p) => h('li', {}, poiRow(p))))] : []),
    ...(here.length
      ? [h('h3', {}, t('Candidatos en esta celda')), h('ul', { class: 'list' }, ...here.slice(0, 40).map((c) => h('li', {}, candidateRow(c))))]
      : []),
    h(
      'details',
      { id: 'add-poi' },
      h('summary', {}, t('Añadir un POI existente en este punto')),
      name,
      h(
        'div',
        { class: 'actions' },
        ...(Object.keys(POI_TYPES) as PoiType[]).map((k) => h('button', { type: 'button', onclick: () => add(k) }, t(POI_TYPES[k]))),
      ),
    ),
    h('div', { class: 'actions' }, h('button', { type: 'button', id: 'add-stop', onclick: () => addStop(at) }, t('Añadir este punto a favoritos'))),
    goActions(at),
    h('p', { class: 'soft small' }, `S2 L17 ${cellToken(parseKey(l17))}, L14 ${cellToken(parseKey(l14))}`),
  ];
}

/** Qué suma en la celda, uno a uno, para poder localizar el que sobre. */
function countedList(l14: string): HTMLElement {
  const { pois, byHand } = store.counted(l14);
  const gyms = pois.filter((p) => p.type === 'gym').length;
  const parts = [t('poképaradas: {n}', { n: pois.length - gyms }), t('gimnasios: {n}', { n: gyms })];
  if (byHand.length) parts.push(t('marcadas a mano: {n}', { n: byHand.length }));
  const perCell = new Map<string, number>();
  for (const p of pois) perCell.set(l17Of(p), (perCell.get(l17Of(p)) ?? 0) + 1);
  // Primero lo que más probablemente sobre: lo puesto a mano y lo que comparte celda.
  const doubt = (p: Poi) => Number(isManual(p)) * 2 + Number(perCell.get(l17Of(p))! > 1);
  const sorted = [...pois].sort((a, b) => doubt(b) - doubt(a) || a.title.localeCompare(b.title, getLang()));
  return h(
    'details',
    { id: 'counted' },
    h('summary', {}, t('Qué se cuenta ({parts})', { parts: parts.join(', ') })),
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
            h('span', { class: 'name' }, t('Celda marcada a mano')),
            h('span', { class: 'meta' }, t('Suma 1 sin ningún POI de Wayfarer')),
          ),
        );
      }),
      ...sorted.map((p) =>
        h('li', {}, poiRow(p, isManual(p) ? t('añadido a mano') : perCell.get(l17Of(p))! > 1 ? t('comparte celda L17') : undefined)),
      ),
    ),
  );
}

function addStop(at: LatLng): void {
  const stop: Stop = { id: `punto/${at.lat.toFixed(6)},${at.lng.toFixed(6)}`, title: t('Punto nuevo'), lat: at.lat, lng: at.lng };
  store.setMark(stop.id, 'pendiente', stop);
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

const CAPTURE_KEY = 'poi-analyzer.captura';
interface CaptureLog {
  at: number;
  script?: string;
  total: number;
  added: number;
  removed: number;
  inactive: number;
}

/** Qué llegó en la última captura y con qué script, para ver a simple vista si algo falla. */
function lastCapture(): HTMLElement[] {
  let log: CaptureLog | undefined;
  try {
    log = JSON.parse(localStorage.getItem(CAPTURE_KEY) ?? 'null') ?? undefined;
  } catch {
    /* registro ilegible: no se enseña */
  }
  if (!log) return [];
  const when = new Date(log.at).toLocaleString(getLang(), { dateStyle: 'short', timeStyle: 'short' });
  return [
    h(
      'div',
      { class: 'fact', id: 'last-capture' },
      h('strong', {}, t('Última captura: {when}', { when })),
      h('p', {}, t('POIs recibidos: {n}. Nuevos: {a}. Quitados: {r}. Inactivos en el juego: {i}.', { n: log.total, a: log.added, r: log.removed, i: log.inactive })),
      h('p', {}, log.script === SCRIPT_VERSION ? t('Script {v}, al día.', { v: log.script }) : oldScript()),
    ),
  ];
}

const oldScript = () =>
  t('Llegó de un script antiguo, que no distingue las paradas inactivas. Instala el {v}, borra en Tampermonkey los demás «POI Analyzer», recarga Wayfarer y vuelve a capturar.', { v: SCRIPT_VERSION });

function dataTab(): HTMLElement[] {
  const file = h('input', { type: 'file', accept: '.json,.geojson,.csv,.txt', hidden: true, onchange: () => void importFile(file.files?.[0]) }) as HTMLInputElement;
  return [
    h('h2', {}, t('{n} POIs guardados', { n: store.pois.size })),
    h('p', { class: 'soft' }, t('{n} celdas marcadas a mano y {m} celdas L14 revisadas. Todo se guarda solo en este navegador.', { n: store.occupied.size, m: store.reviewed.size })),
    ...lastCapture(),
    h('h3', {}, t('Traerlos de Wayfarer')),
    h(
      'ol',
      {},
      h('li', {}, t('Instala la extensión '), link('https://www.tampermonkey.net/', 'Tampermonkey'), t('. En móvil funciona con Firefox para Android.')),
      h('li', {}, t('Instala el '), link(new URL(`wayfarer.user.js?v=${SCRIPT_VERSION}`, location.href.split('#')[0]).href, t('script de captura')), '.'),
      h('li', {}, t('Abre el '), h('a', { href: wayfarerHere(), onclick: openWayfarer }, t('mapa de Wayfarer aquí')), t(' con tu sesión y recorre la zona de cerca.')),
      h('li', {}, t('Los POIs llegan aquí solos mientras mueves ese mapa.')),
    ),
    h(
      'p',
      { class: 'soft small' },
      t('El script lee lo que Wayfarer ya te muestra y guarda los borradores que pidas. Tus cookies no salen de tu navegador. Aun así, las condiciones de Scopely prohíben extraer su contenido y automatizar su web, y podrían suspender tu cuenta.'),
    ),
    h('h3', {}, t('Copia y traspaso')),
    h('p', { class: 'soft' }, t('Exporta en el ordenador e importa en el móvil para llevarte los datos a la calle. También admite GeoJSON y CSV con columnas lat y lng.')),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: () => file.click() }, t('Importar archivo')),
      h('button', { type: 'button', onclick: () => void exportFile() }, t('Exportar mis datos')),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            if (confirm(t('¿Borrar todos tus POIs, celdas y marcas de este navegador?'))) store.clear();
          },
        },
        t('Borrar todo'),
      ),
    ),
    file,
  ];
}

/** Sin `noopener`: así el script puede pasar los POIs a esta pestaña sin que haya que pulsar nada. */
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
  if (!n) return flash(t('No he encontrado POIs en ese archivo. Necesita coordenadas lat y lng.'));
  store.import(data);
  flash(t('Importados {n} POIs.', { n: data.pois.length }));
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

// ---------- Controles fijos ----------

const settingsPanel = $('settings');
const openSettings = $('open-settings');

function applyTheme(): void {
  document.documentElement.dataset.theme = isDark(settings.theme) ? 'dark' : 'light';
}

function change(next: Partial<typeof settings>): void {
  Object.assign(settings, next);
  saveSettings(settings);
  // Los textos se crean ya traducidos en muchos sitios: recargar es lo más seguro y conserva la vista.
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
    if (k === 'pnoa') flash(t('La imagen aérea es del IGN y solo cubre España.'));
    change({ basemap: k });
  };
  settingsPanel.replaceChildren(
    h('h3', {}, t('Mapa')),
    choices<BasemapId>('map', translated(BASEMAPS), settings.basemap, pickMap),
    h('h3', {}, t('Modo')),
    choices<Theme>('theme', translated(THEMES), settings.theme, (theme) => change({ theme })),
    h('h3', {}, t('Idioma')),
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

/** Los textos fijos de index.html están en español y se sustituyen al arrancar. */
function translatePage(): void {
  document.documentElement.lang = getLang();
  openSettings.textContent = t('Capas');
  $('show').setAttribute('aria-label', t('Qué se ve en el mapa'));
  $('handle').setAttribute('aria-label', t('Ampliar o reducir el panel'));
  $('map').setAttribute('aria-label', t('Mapa'));
  const input = $('search').querySelector('input')!;
  input.placeholder = t('Buscar ciudad o dirección');
  input.setAttribute('aria-label', input.placeholder);
  $('search').querySelector('button')!.textContent = t('Buscar');
}
translatePage();

$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = new FormData(e.currentTarget as HTMLFormElement).get('q')?.toString().trim();
  if (!q) return;
  try {
    // Solo al enviar: las normas de Nominatim no permiten buscar mientras se escribe.
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=${getLang()}&q=${encodeURIComponent(q)}`;
    const [hit] = (await (await fetch(url)).json()) as { lat: string; lon: string }[];
    if (!hit) return flash(t('No encuentro ese lugar.'));
    (document.activeElement as HTMLElement | null)?.blur();
    view.map.jumpTo({ center: [Number(hit.lon), Number(hit.lat)], zoom: 15 });
  } catch {
    flash(t('El buscador no responde. Prueba otra vez en un momento.'));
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

// Quien entra por primera vez empieza por su zona, viva donde viva.
if (firstVisit && !store.pois.size) {
  flash(t('Busca tu ciudad o deja que el navegador use tu ubicación.'));
  navigator.geolocation?.getCurrentPosition(
    (p) => {
      // Si mientras tanto ya ha buscado otro sitio, no se le mueve el mapa.
      if (view.zoom < MIN_LOAD_ZOOM) view.map.jumpTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 15 });
    },
    () => {},
    { maximumAge: 600_000, timeout: 20_000 },
  );
}

// Sin esperar a que cargue el mapa base: los candidatos y las celdas no dependen de él.
onMove();

async function receiveRoute(code: string): Promise<void> {
  const stops = await decodeRoute(code);
  // Fuera de la dirección, para que recargar no vuelva a añadir lo que quites.
  const rest = location.hash.slice(1).split('&').filter((p) => !p.startsWith('ruta='));
  history.replaceState(null, '', `#${rest.join('&')}`);
  if (!stops.length) return flash(t('Ese enlace no trae favoritos que se puedan leer.'));
  store.receive(stops);
  tab = 'ruta';
  open(undefined);
  view.goTo(stops[0], 15);
  flash(t('Favoritos recibidos: {n}.', { n: stops.length }));
}
if (incoming !== null) void receiveRoute(incoming);
// Con la app ya abierta, el enlace solo cambia la dirección y no recarga la página.
window.addEventListener('hashchange', () => {
  const code = new URLSearchParams(location.hash.slice(1)).get('ruta');
  if (code !== null) void receiveRoute(code);
});

let session: CaptureLog | undefined;
listenForCapture(({ pois, views, script }, live) => {
  const { added, removed } = store.applyCapture(pois, reviewedCells(views));
  const inactive = pois.filter((p) => isInactive(p)).length;
  // En directo llega una tanda por cada movimiento del mapa: se suman en una sola captura.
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
    /* sin espacio: el aviso de guardado ya lo da el almacén */
  }
  if (live) {
    flash(t('Llegan POIs de Wayfarer: {n} nuevos.', { n: log.added }));
    // Mientras miras Wayfarer, este mapa te sigue; si lo tienes delante, no se mueve solo.
    const at = views.at(-1);
    if (document.hidden && at) view.map.jumpTo({ center: [(at.west + at.east) / 2, (at.south + at.north) / 2], zoom: 15 });
    return refresh();
  }
  tab = 'datos';
  open(undefined);
  const got = t('Recibidos {n} POIs de Wayfarer, {m} nuevos.', { n: pois.length, m: added });
  flash(removed ? `${got} ${t('Quitados {n} que ya no están.', { n: removed })}` : got);
  if (pois[0]) view.map.jumpTo({ center: pois[0], zoom: 15 });
});

// Otra pestaña de la app ha guardado cambios: sin esto, esta enseñaría datos viejos y los pisaría.
window.addEventListener('storage', (e) => {
  if (e.key === DATA_KEY || e.key === null) store.reload();
  if (e.key === CAPTURE_KEY) refresh();
});

// ---------- Versión nueva ----------

/** Una pestaña abierta desde hace días sigue con el código viejo: se avisa al volver a ella. */
const running = document.querySelector<HTMLScriptElement>('script[src*="assets/"]')?.getAttribute('src');
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !running) return;
  const page = await fetch('./', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  if (page.includes('assets/') && !page.includes(running)) flash(t('Hay una versión nueva. Recarga la página para usarla.'));
});
