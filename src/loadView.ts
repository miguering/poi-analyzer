import { listenForCapture } from './bridge';
import { h, link } from './dom';
import { getLang, t } from './i18n';
import { isOldScript, parseFile, reviewedCells, SCRIPT_VERSION } from './importer';
import type { WayfarerMap } from './embed';
import { listenForMove, offerData } from './embed';
import type { MapView } from './map';
import { embedded, storage } from './storage';
import { isInactive, type Store } from './store';

export const CAPTURE_KEY = 'poi-analyzer.capture';

export interface LoadContext {
  store: Store;
  view: MapView;
  /** Only inside Wayfarer. */
  wayfarer: WayfarerMap | undefined;
  flash: (text: string) => void;
  refresh: () => void;
  /** Brings this screen to the front. */
  show: () => void;
  saveFile: (file: File) => Promise<void>;
}

/** The “Load POIs” screen and everything that brings Wayfarer POIs into the store. */
export function createLoadView(ctx: LoadContext) {
  const { store, view, wayfarer, flash, saveFile } = ctx;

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
      log = JSON.parse(storage.getItem(CAPTURE_KEY) ?? 'null') ?? undefined;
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

  /** How to open the app inside Wayfarer, where the POIs are always loaded. */
  const steps = () => [
    h('p', {}, t('The app opens on the Wayfarer site, with its POIs already on the map.')),
    h(
      'ol',
      {},
      h('li', {}, t('Install the extension '), link('https://www.tampermonkey.net/', 'Tampermonkey'), t('. On Android it works with Firefox and Edge, not with Chrome. On iPhone, use Safari with '), link('https://apps.apple.com/app/userscripts/id1463298887', 'Userscripts'), '.'),
      h('li', {}, t('Install the '), link(new URL(`wayfarer.user.js?v=${SCRIPT_VERSION}`, location.href.split('#')[0]).href, t('Wayfarer script')), '.'),
      h('li', {}, t('Open it with the button below and sign in to Wayfarer if it asks you to.')),
    ),
    h('div', { class: 'actions' }, h('a', { id: 'open-wayfarer', class: 'main', href: wayfarerHere(), onclick: openWayfarer }, t('Open in Wayfarer'))),
    h('p', { class: 'soft small' }, t('The first time, it takes your favourites and POIs from here with it.')),
    h(
      'p',
      { class: 'soft small' },
      t('The script reads what Wayfarer already shows you, moves its map to the area you are looking at and saves the drafts you ask for. Your cookies never leave your browser. Even so, the Scopely terms forbid extracting its content and automating its site, and your account could be suspended.'),
    ),
  ];

  let erasing = false;
  /** Asked with a second tap: browsers do not show confirm() inside another site. */
  function erase(): void {
    if (!erasing) {
      erasing = true;
      setTimeout(() => {
        erasing = false;
        ctx.refresh();
      }, 5000);
      return ctx.refresh();
    }
    erasing = false;
    store.clear();
  }

  function tab(): HTMLElement[] {
    const file = h('input', { type: 'file', accept: '.json,.geojson,.csv,.txt', hidden: true, onchange: () => void importFile(file.files?.[0]) }) as HTMLInputElement;
    return [
      h('h2', {}, t('{n} POIs saved', { n: store.pois.size })),
      h('p', { class: 'soft' }, t('{n} cells marked by hand and {m} L14 cells reviewed. Everything is stored only in this browser.', { n: store.occupied.size, m: store.reviewed.size })),
      ...(embedded ? [h('p', {}, t('The POIs load on their own as you move this map.'))] : steps()),
      ...lastCapture(),
      h('h3', {}, t('Backup and transfer')),
      h('p', { class: 'soft' }, t('Export on your computer and import on your phone to take the data with you. GeoJSON and CSV with lat and lng columns also work.')),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'button', onclick: () => file.click() }, t('Import file')),
        h('button', { type: 'button', onclick: () => void exportFile() }, t('Export my data')),
        h('button', { type: 'button', id: 'erase', onclick: erase }, erasing ? t('Tap again to delete everything') : t('Delete everything')),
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

  if (embedded) {
    listenForMove((data) => {
      store.import(data);
      flash(t('Your favourites and POIs are now here too.'));
    });
  } else offerData(() => store.snapshot());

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
      storage.setItem(CAPTURE_KEY, JSON.stringify(log));
    } catch {
      /* no space left: the store already warns about saving */
    }
    wayfarer?.received(views);
    if (embedded) return ctx.refresh();
    if (live) {
      flash(t('POIs arriving from Wayfarer: {n} new.', { n: log.added }));
      // While you look at Wayfarer this map follows you; if it is in front of you, it does not move by itself.
      const at = views.at(-1);
      if (document.hidden && at) view.map.jumpTo({ center: [(at.west + at.east) / 2, (at.south + at.north) / 2], zoom: 15 });
      return ctx.refresh();
    }
    ctx.show();
    const got = t('Received {n} POIs from Wayfarer, {m} new.', { n: pois.length, m: added });
    flash(removed ? `${got} ${t('Removed {n} that are gone.', { n: removed })}` : got);
    if (pois[0]) view.map.jumpTo({ center: pois[0], zoom: 15 });
  });

  return { tab };
}
