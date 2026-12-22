import './style.css';
import { gymReachable, matches, score, summarize, toCandidate, type Candidate, type CellSummary, type Filters } from './analysis';
import { listenForCapture } from './bridge';
import { CATEGORIES, LEVELS, type Category, type Level } from './classify';
import { h, link } from './dom';
import { parseFile, reviewedCells } from './importer';
import { MapView, type Hit } from './map';
import { PlaceLoader, type LoaderState } from './overpass';
import { gymsFor, POWERSPOT_MIN_M, toNextGym } from './rules';
import { cellCenter, cellKey, cellToken, cover, parseKey, type LatLng } from './s2';
import { l14Of, l17Of, MARKS, occupies, POI_TYPES, Store, type Mark, type Poi, type PoiType } from './store';

type Tab = 'candidatos' | 'celdas' | 'datos';
type Detail = { kind: 'candidate' | 'poi'; id: string } | { kind: 'cell'; l17: string; at: LatLng };

const MIN_LOAD_ZOOM = 14;
const LIST_MAX = 120;
const START: [number, number] = [-3.5179, 36.7507];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const content = $('content');
const panel = $('panel');
const notice = $('notice');

const candidates = new Map<string, Candidate>();
const filters: Filters = {
  levels: new Set<Level>(['alta', 'media', 'baja']),
  categories: new Set<Category>(),
  onlyFree: false,
  onlyGym: false,
  text: '',
};
let tab: Tab = 'candidatos';
let detail: Detail | undefined;
let marking = false;
let loader: LoaderState = { pending: 0, failed: 0 };
let flashing: string | undefined;

const store = new Store(
  localStorage,
  () => refresh(),
  () => flash('No queda espacio en el navegador. Exporta tus datos para no perderlos.'),
);
const view = new MapView({ center: START, zoom: 15 }, onMove, onHit);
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

function onMove(): void {
  if (view.zoom >= MIN_LOAD_ZOOM) places.request(view.bounds);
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
    render();
  }, 60);
}

let cells: CellSummary[] = [];
let visible: Candidate[] = [];

function draw(): void {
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
  view.drawPois(view.zoom < 11.5 ? [] : [...store.pois.values()].filter(near));
  visible = shown.filter((c) => c.lat >= b.south && c.lat <= b.north && c.lng >= b.west && c.lng <= b.east);
}

function renderNotice(): void {
  const button = (text: string, run: () => void) => h('button', { type: 'button', onclick: run }, text);
  let body: (Node | string)[] = [];
  if (flashing) body = [flashing];
  else if (marking) body = ['Toca las celdas pequeñas que ya tengan poképarada o gimnasio'];
  else if (view.zoom < MIN_LOAD_ZOOM) body = ['Acércate para buscar candidatos'];
  else if (loader.pending) body = [`Buscando candidatos en OpenStreetMap (${loader.pending})`];
  else if (loader.failed)
    body = ['OpenStreetMap no ha respondido en parte del mapa.', button('Reintentar', () => places.retry(view.bounds))];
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
  if (marking) {
    const at = hit.kind === 'point' ? hit.at : (hit.kind === 'poi' ? store.pois : candidates).get(hit.id);
    if (!at) return;
    const l17 = l17Of(at);
    if (store.poisIn(l17).some(occupies)) flash('Esa celda ya cuenta por un POI guardado.');
    else store.toggleOccupied(l17);
    return;
  }
  open(hit.kind === 'point' ? { kind: 'cell', l17: l17Of(hit.at), at: hit.at } : hit, false);
}

function open(d: Detail | undefined, move = true): void {
  detail = d;
  let at: LatLng | undefined;
  if (d?.kind === 'candidate') at = candidates.get(d.id);
  if (d?.kind === 'poi') at = store.pois.get(d.id);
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
  let body: HTMLElement[];
  if (c) body = candidateDetail(c);
  else if (p) body = poiDetail(p);
  else if (detail?.kind === 'cell') body = cellDetail(detail.l17, detail.at);
  else body = [tabs(), ...{ candidatos: candidatesTab, celdas: cellsTab, datos: dataTab }[tab]()];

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
  const names: Record<Tab, string> = { candidatos: 'Candidatos', celdas: 'Celdas', datos: 'Mis POIs' };
  return h(
    'div',
    { class: 'tabs', role: 'tablist' },
    ...(Object.keys(names) as Tab[]).map((t) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `tab-${t}`,
          'aria-selected': String(t === tab),
          onclick: () => {
            tab = t;
            render();
            content.scrollTop = 0;
          },
        },
        names[t],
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

function candidatesTab(): HTMLElement[] {
  const total: Record<Level, number> = { alta: 0, media: 0, baja: 0, no: 0 };
  const b = view.bounds;
  const any: Filters = { ...filters, levels: new Set(Object.keys(LEVELS) as Level[]) };
  for (const c of candidates.values()) {
    if (c.lat < b.south || c.lat > b.north || c.lng < b.west || c.lng > b.east) continue;
    if (matches(c, any, store)) total[c.verdict.level]++;
  }
  const sorted = visible
    .map((c) => ({ c, s: score(c, store) }))
    .sort((a, z) => z.s - a.s || a.c.title.localeCompare(z.c.title, 'es'))
    .map((x) => x.c);

  const search = h('input', {
    id: 'filter',
    class: 'field',
    type: 'search',
    placeholder: 'Filtrar por nombre o tipo',
    'aria-label': 'Filtrar por nombre o tipo',
    value: filters.text,
    oninput: (e) => {
      filters.text = (e.target as HTMLInputElement).value.trim();
      refresh();
    },
  });

  return [
    h(
      'div',
      { class: 'chips scroll' },
      ...(Object.keys(LEVELS) as Level[]).map((l) =>
        h(
          'button',
          {
            type: 'button',
            id: `level-${l}`,
            class: 'chip',
            title: LEVELS[l].hint,
            'aria-pressed': String(filters.levels.has(l)),
            onclick: () => toggle(filters.levels, l),
          },
          h('span', { class: `dot ${l}` }),
          `${LEVELS[l].name} ${total[l]}`,
        ),
      ),
    ),
    h(
      'details',
      { id: 'more' },
      h('summary', {}, filters.categories.size || filters.onlyFree || filters.onlyGym ? 'Más filtros (activos)' : 'Más filtros'),
      check('only-free', 'Solo en celdas L17 libres', filters.onlyFree, () => {
        filters.onlyFree = !filters.onlyFree;
        refresh();
      }),
      check('only-gym', 'Solo los que completarían un gimnasio', filters.onlyGym, () => {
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
            CATEGORIES[k],
          ),
        ),
      ),
    ),
    search,
    sorted.length
      ? h('ul', { class: 'list' }, ...sorted.slice(0, LIST_MAX).map((c) => h('li', {}, candidateRow(c))))
      : h('p', { class: 'soft' }, emptyText()),
    ...(sorted.length > LIST_MAX
      ? [h('p', { class: 'soft small' }, `Se listan ${LIST_MAX} de ${sorted.length}. En el mapa están todos: acércate o filtra.`)]
      : []),
  ];
}

function emptyText(): string {
  if (view.zoom < MIN_LOAD_ZOOM) return 'Acércate en el mapa para ver los candidatos de la zona.';
  if (loader.pending) return 'Buscando candidatos en esta zona.';
  return 'No hay candidatos aquí con estos filtros. Mueve el mapa o activa más tipos.';
}

function cellStatus(l17: string): string {
  if (store.isOccupied(l17)) return 'celda ocupada';
  if (!store.reviewed.has(l14Of(l17))) return 'celda sin revisar';
  return toNextGym(store.count(l14Of(l17))) === 1 ? 'daría gimnasio' : 'celda libre';
}

function candidateRow(c: Candidate): HTMLElement {
  const mark = store.marks.get(c.id);
  return h(
    'button',
    { type: 'button', onclick: () => open({ kind: 'candidate', id: c.id }) },
    h('span', { class: `dot ${c.verdict.level}` }),
    h('span', { class: 'name' }, c.title),
    h('span', { class: 'meta' }, [c.verdict.label, cellStatus(c.l17), mark && MARKS[mark].toLowerCase()].filter(Boolean).join(', ')),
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
  if (!useful.length) return [h('p', { class: 'soft' }, 'Acércate en el mapa para ver las celdas de la zona.')];
  return [
    h('p', { class: 'soft small' }, 'Celdas L14 en pantalla, primero las que tienen más cerca un gimnasio.'),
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
            h('span', { class: 'name' }, s.reviewed ? missingText(s.missing) : `Sin revisar, ${s.count} ocupadas anotadas`),
            h('span', { class: 'meta' }, `${s.freeWithCandidates} huecos con candidatos buenos o posibles`),
          ),
        );
      }),
    ),
  ];
}

const missingText = (n: number) =>
  n === 0 ? 'Ya tiene los tres gimnasios posibles' : n === 1 ? 'Falta 1 para otro gimnasio' : `Faltan ${n} para otro gimnasio`;

const back = () => h('button', { type: 'button', class: 'back', onclick: () => open(undefined) }, '← Volver');

/** Qué pasaría en Pokémon GO si aquí se aceptara un Wayspot. */
function outcome(at: LatLng, l17: string): HTMLElement {
  const l14 = l14Of(l17);
  const n = store.count(l14);
  const near = store.nearest(at, occupies);
  const nearText = near ? `La parada o gimnasio más cercano es «${near.poi.title}», a ${Math.round(near.meters)} m.` : '';
  if (store.isOccupied(l17)) {
    const spot =
      near && near.meters < POWERSPOT_MIN_M
        ? `Tampoco parece apto para power spot, que necesita unos ${POWERSPOT_MIN_M} m de separación.`
        : 'Podría salir como power spot, aunque eso lo decide el juego.';
    return h('div', { class: 'fact' }, h('strong', {}, 'La celda L17 ya está ocupada'), h('p', {}, `No daría poképarada. ${spot} ${nearText}`));
  }
  if (!store.reviewed.has(l14)) {
    return h(
      'div',
      { class: 'fact' },
      h('strong', {}, 'Celda sin revisar'),
      h('p', {}, `No consta ninguna parada en esta celda L17, pero aún no has cargado los POIs de la zona. ${nearText}`),
    );
  }
  const gym = gymsFor(n + 1) > gymsFor(n);
  return h(
    'div',
    { class: gym ? 'fact gym' : 'fact good' },
    h('strong', {}, gym ? 'Daría poképarada y un gimnasio nuevo' : 'Daría una poképarada'),
    h('p', {}, `La celda L14 pasaría de ${n} a ${n + 1}. ${gym ? '' : missingText(toNextGym(n + 1)) + '.'} ${nearText}`),
  );
}

function goActions(p: LatLng): HTMLElement {
  const q = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  return h(
    'div',
    { class: 'actions' },
    Object.assign(link(`https://www.google.com/maps/dir/?api=1&destination=${q}`, 'Cómo llegar'), { className: 'main' }),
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
    h('p', { class: 'soft' }, h('span', { class: `dot ${c.verdict.level}` }), ` ${c.verdict.label}, ${LEVELS[c.verdict.level].one}`),
    h('p', {}, c.verdict.why),
    ...(duplicate && duplicate.meters < 20
      ? [h('div', { class: 'fact' }, h('strong', {}, 'Puede ser un duplicado'), h('p', {}, `«${duplicate.poi.title}» está a ${Math.round(duplicate.meters)} m.`))]
      : []),
    outcome(c, c.l17),
    goActions(c),
    h(
      'div',
      { class: 'actions' },
      ...(Object.keys(MARKS) as Mark[]).map((m) =>
        h(
          'button',
          { type: 'button', id: `mark-${m}`, 'aria-pressed': String(mark === m), onclick: () => store.setMark(c.id, mark === m ? undefined : m) },
          MARKS[m],
        ),
      ),
    ),
    h(
      'details',
      { id: 'tags' },
      h('summary', {}, 'Datos de OpenStreetMap'),
      h('dl', {}, ...Object.entries(c.tags).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      link(`https://www.openstreetmap.org/${c.id}`, 'Ver en OpenStreetMap'),
    ),
    h('button', { type: 'button', class: 'back', onclick: () => open({ kind: 'cell', l17: c.l17, at: c }, false) }, 'Ver su celda →'),
  ];
}

function poiDetail(p: Poi): HTMLElement[] {
  return [
    back(),
    h('h2', {}, p.title),
    h('p', { class: 'soft' }, POI_TYPES[p.type]),
    goActions(p),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: () => open({ kind: 'cell', l17: l17Of(p), at: p }, false) }, 'Ver su celda'),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            store.removePoi(p.id);
            open(undefined);
          },
        },
        'Quitar de mis POIs',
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
  const name = h('input', { id: 'poi-name', class: 'field', placeholder: 'Nombre del POI', 'aria-label': 'Nombre del POI' }) as HTMLInputElement;
  const add = (type: PoiType) => {
    store.addPois([{ id: `manual-${Date.now()}`, title: name.value.trim() || POI_TYPES[type], lat: at.lat, lng: at.lng, type }]);
    flash('POI añadido.');
  };
  return [
    back(),
    h('h2', {}, `Celda L14 con ${n} ocupadas`),
    h('p', {}, reviewed ? missingText(toNextGym(n)) + '.' : 'Aún sin revisar: puede haber paradas que no estén anotadas aquí.'),
    h(
      'div',
      { class: 'actions' },
      h(
        'button',
        { type: 'button', id: 'review', 'aria-pressed': String(reviewed), onclick: () => store.toggleReviewed(l14) },
        reviewed ? 'Revisada' : 'Marcar L14 como revisada',
      ),
    ),
    h('h3', {}, 'Celda L17 seleccionada'),
    outcome(at, l17),
    ...(locked
      ? []
      : [
          h(
            'div',
            { class: 'actions' },
            h('button', { type: 'button', id: 'occupy', 'aria-pressed': String(byHand), onclick: () => store.toggleOccupied(l17) }, byHand ? 'Marcada como ocupada' : 'Marcar como ocupada'),
          ),
        ]),
    ...(pois.length ? [h('ul', { class: 'list' }, ...pois.map((p) => h('li', {}, poiRow(p))))] : []),
    ...(here.length
      ? [h('h3', {}, 'Candidatos en esta celda'), h('ul', { class: 'list' }, ...here.slice(0, 40).map((c) => h('li', {}, candidateRow(c))))]
      : []),
    h(
      'details',
      { id: 'add-poi' },
      h('summary', {}, 'Añadir un POI existente en este punto'),
      name,
      h(
        'div',
        { class: 'actions' },
        ...(Object.keys(POI_TYPES) as PoiType[]).map((t) => h('button', { type: 'button', onclick: () => add(t) }, POI_TYPES[t])),
      ),
    ),
    goActions(at),
    h('p', { class: 'soft small' }, `S2 L17 ${cellToken(parseKey(l17))}, L14 ${cellToken(parseKey(l14))}`),
  ];
}

const poiRow = (p: Poi) =>
  h(
    'button',
    { type: 'button', onclick: () => open({ kind: 'poi', id: p.id }) },
    h('span', {}, '◆'),
    h('span', { class: 'name' }, p.title),
    h('span', { class: 'meta' }, POI_TYPES[p.type]),
  );

function dataTab(): HTMLElement[] {
  const file = h('input', { type: 'file', accept: '.json,.geojson,.csv,.txt', hidden: true, onchange: () => void importFile(file.files?.[0]) }) as HTMLInputElement;
  return [
    h('h2', {}, `${store.pois.size} POIs guardados`),
    h('p', { class: 'soft' }, `${store.occupied.size} celdas marcadas a mano y ${store.reviewed.size} celdas L14 revisadas. Todo se guarda solo en este navegador.`),
    h('h3', {}, 'Traerlos de Wayfarer'),
    h(
      'ol',
      {},
      h('li', {}, 'Instala la extensión ', link('https://www.tampermonkey.net/', 'Tampermonkey'), '. En móvil funciona con Firefox para Android.'),
      h('li', {}, 'Instala el ', link(new URL('wayfarer.user.js', location.href.split('#')[0]).href, 'script de captura'), '.'),
      h('li', {}, 'Abre el ', link(wayfarerHere(), 'mapa de Wayfarer aquí'), ' con tu sesión y recorre la zona de cerca.'),
      h('li', {}, 'Pulsa el botón amarillo que aparece abajo.'),
    ),
    h(
      'p',
      { class: 'soft small' },
      'El script lee lo que Wayfarer ya te muestra y no toca tus cookies. Aun así, las condiciones de Scopely prohíben extraer su contenido y podrían sancionar tu cuenta.',
    ),
    h('h3', {}, 'Copia y traspaso'),
    h('p', { class: 'soft' }, 'Exporta en el ordenador e importa en el móvil para llevarte los datos a la calle. También admite GeoJSON y CSV con columnas lat y lng.'),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', onclick: () => file.click() }, 'Importar archivo'),
      h('button', { type: 'button', onclick: () => void exportFile() }, 'Exportar mis datos'),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            if (confirm('¿Borrar todos tus POIs, celdas y marcas de este navegador?')) store.clear();
          },
        },
        'Borrar todo',
      ),
    ),
    file,
  ];
}

function wayfarerHere(): string {
  const c = view.map.getCenter().wrap();
  return `https://wayfarer.scopely.com/mapview?lat=${c.lat.toFixed(5)}&lng=${c.lng.toFixed(5)}&z=16`;
}

async function importFile(file: File | undefined): Promise<void> {
  if (!file) return;
  const data = parseFile(await file.text());
  const n = data.pois.length + data.occupied.length + data.reviewed.length + Object.keys(data.marks).length;
  if (!n) return flash('No he encontrado POIs en ese archivo. Necesita coordenadas lat y lng.');
  store.import(data);
  flash(`Importados ${data.pois.length} POIs.`);
}

async function exportFile(): Promise<void> {
  const file = new File([JSON.stringify(store.snapshot())], 'poi-analyzer.json', { type: 'application/json' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------- Controles fijos ----------

$('basemap').addEventListener('click', (e) => {
  const on = view.toggleSatellite();
  (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(on));
  if (on) flash('La imagen aérea es del IGN y solo cubre España.');
});

$('marking').addEventListener('click', (e) => {
  marking = !marking;
  (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(marking));
  if (marking && view.zoom < 15.5) view.map.easeTo({ zoom: 15.5 });
  renderNotice();
});

$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = new FormData(e.currentTarget as HTMLFormElement).get('q')?.toString().trim();
  if (!q) return;
  try {
    // Solo al enviar: las normas de Nominatim no permiten buscar mientras se escribe.
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=es&q=${encodeURIComponent(q)}`;
    const [hit] = (await (await fetch(url)).json()) as { lat: string; lon: string }[];
    if (!hit) return flash('No encuentro ese lugar.');
    (document.activeElement as HTMLElement | null)?.blur();
    view.map.jumpTo({ center: [Number(hit.lon), Number(hit.lat)], zoom: 15 });
  } catch {
    flash('El buscador no responde. Prueba otra vez en un momento.');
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

// Sin esperar a que cargue el mapa base: los candidatos y las celdas no dependen de él.
onMove();

listenForCapture(({ pois, views }) => {
  const added = store.addPois(pois, reviewedCells(views));
  tab = 'datos';
  open(undefined);
  flash(`Recibidos ${pois.length} POIs de Wayfarer, ${added} nuevos.`);
  if (pois[0]) view.map.jumpTo({ center: pois[0], zoom: 15 });
});

