import { h, link } from './dom';
import { getLang, t } from './i18n';
import { isOldScript, parseFile, reviewedCells, SCRIPT_VERSION, type Capture } from './importer';
import { GameSource } from './game';
import { WayfarerSource } from './source';
import { isInactive, type Store } from './store';

export const CAPTURE_KEY = 'poi-analyzer.capture';

export interface LoadContext {
  store: Store;
  flash: (text: string) => void;
  refresh: () => void;
  onSource: () => void;
  saveFile: (file: File) => Promise<void>;
}

/** The “Load POIs” screen and everything that brings Wayfarer POIs into the store. */
export function createLoadView(ctx: LoadContext) {
  const { store, flash, saveFile } = ctx;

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

  /** How the optional Wayfarer loading is going, and what can be done about it. */
  function sourceStatus(): HTMLElement[] {
    const text = {
      starting: '',
      missing: t('The script is not installed in this browser.'),
      old: t('Update the script to load the POIs.'),
      consent: '',
      ready: t('Connected: the POIs load on their own as you move the map.'),
      login: t('Wayfarer does not see your session. Sign in and come back.'),
      limit: t('Wayfarer has rejected the requests. It is best to wait a while before trying again.'),
      failed: t('Wayfarer did not give the POIs of this area.'),
    }[source.state];
    const act = (label: string, run: () => void) => h('button', { type: 'button', id: 'source-action', onclick: run }, label);
    const open = () => {
      if (!source.openWayfarer()) flash(t('The browser blocked the Wayfarer tab. Allow pop-ups for this site.'));
    };
    const action = {
      starting: '',
      missing: '',
      old: '',
      consent: act(t('Turn on'), () => source.agree()),
      ready: act(t('Turn off'), () => source.stop()),
      login: act(t('Open Wayfarer'), open),
      limit: act(t('Retry'), () => source.retry()),
      failed: act(t('Retry'), () => source.retry()),
    }[source.state];
    return [
      ...(text ? [h('div', { class: 'fact', id: 'source' }, h('strong', {}, text), source.detail ? h('p', { class: 'soft small' }, source.detail) : '')] : []),
      ...(action ? [h('div', { class: 'actions' }, action)] : []),
    ];
  }

  function tab(): HTMLElement[] {
    const file = h('input', { type: 'file', accept: '.json,.geojson,.csv,.txt', hidden: true, onchange: () => void importFile(file.files?.[0]) }) as HTMLInputElement;
    return [
      h('h2', {}, t('{n} POIs saved', { n: store.pois.size })),
      h('p', { class: 'soft' }, t('{n} cells marked by hand and {m} L14 cells reviewed. Everything is stored only in this browser.', { n: store.occupied.size, m: store.reviewed.size })),
      h('p', {}, t('PokéStops and gyms load on their own from the public Pokémon GO map as you move around. You do not need an account or to install anything.')),
      h('h3', {}, t('Optional: Power Spots and Wayspots outside the game')),
      h('p', { class: 'soft' }, t('They are only in Wayfarer. They help you avoid proposing something that already exists.')),
      h('p', { class: 'soft small' }, t('It uses your Wayfarer session, which never leaves your browser. The Scopely terms forbid automating its site and your account could be suspended.')),
      ...sourceStatus(),
      h(
        'details',
        { id: 'script-steps' },
        h('summary', {}, t('How to prepare it')),
        h(
          'ol',
          {},
          h('li', {}, t('Install the extension '), link('https://www.tampermonkey.net/', 'Tampermonkey'), t('. On Android it works with Firefox and Edge, not with Chrome. On iPhone, use Safari with '), link('https://apps.apple.com/app/userscripts/id1463298887', 'Userscripts'), '.'),
          h('li', {}, t('Install the '), link(new URL(`wayfarer.user.js?v=${SCRIPT_VERSION}`, location.href.split('#')[0]).href, t('Wayfarer script')), t(' and reload this page.')),
          h('li', {}, t('Sign in to '), link('https://wayfarer.scopely.com/', 'Wayfarer'), t(' in this same browser.')),
        ),
        ...lastCapture(),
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
              if (confirm(t('Delete all your POIs, cells and marks from this browser?'))) {
                store.clear();
                source.forget();
                game.forget();
              }
            },
          },
          t('Delete everything'),
        ),
      ),
      file,
    ];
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

  let session: CaptureLog | undefined;
  function receive({ pois, views, script }: Capture): void {
    const { added, removed } = store.applyCapture(pois, reviewedCells(views));
    // Every area adds up to a single load.
    session = {
      at: Date.now(),
      script,
      total: (session?.total ?? 0) + pois.length,
      added: (session?.added ?? 0) + added,
      removed: (session?.removed ?? 0) + removed,
      inactive: (session?.inactive ?? 0) + pois.filter((p) => isInactive(p)).length,
    };
    try {
      localStorage.setItem(CAPTURE_KEY, JSON.stringify(session));
    } catch {
      /* no space left: the store already warns about saving */
    }
    ctx.refresh();
  }
  const source = new WayfarerSource(localStorage, receive, ctx.onSource);

  const game = new GameSource(localStorage, ({ pois, cells }) => store.applyGame(pois, cells), ctx.onSource);

  return { tab, source, game };
}
