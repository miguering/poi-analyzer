import { h, link } from './dom';
import { bookmarkCode, Drafter, type DraftOutcome, type DraftResult } from './drafts';
import { t } from './i18n';
import { locate, warmLocation } from './location';
import { directionsUrl, encodeRoute, isOwn, GOOGLE_MAX, googleRouteUrl, length, sortRoute, toKml, type Stop } from './route';
import type { LatLng } from './s2';
import type { Store } from './store';

/** The mark lets the script help that page with the location. It does not reach their server. */
const SUBMIT = 'https://wayfarer.scopely.com/submit?tab=drafts#poi-analyzer=draft';
const BOOKMARK_KEY = 'poi-analyzer.bookmark';
const APP = 'https://miguering.github.io/poi-analyzer/';
/** With more text the QR gets so dense that many cameras cannot read it. */
const QR_MAX = 1200;

/** Browsers where a bookmark is the way: there they run on a page, and scripts need another browser. */
export function bookmarkKind(ua = navigator.userAgent, touch = navigator.maxTouchPoints): 'android' | 'iphone' | undefined {
  if (/iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return 'iphone';
  return /Android/.test(ua) && !/EdgA|Firefox/.test(ua) ? 'android' : undefined;
}

export interface RouteContext {
  store: Store;
  center: () => LatLng;
  open: (id: string | undefined) => void;
  flash: (text: string) => void;
  render: () => void;
  saveFile: (file: File) => Promise<void>;
  /** What would happen in the game if it were accepted here. */
  outcome: (at: LatLng) => HTMLElement;
  /** Without it, as in Chrome on Android, drafts are finished by hand. */
  hasScript: () => boolean;
  move: (s: Stop) => void;
}

/** Synchronous on purpose: opening another tab takes the focus away and clipboard.writeText can fail. */
function copy(text: string): boolean {
  const area = h('textarea', { readonly: true, style: 'position:fixed;top:0;opacity:0' }) as HTMLTextAreaElement;
  area.value = text;
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}

const km = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

export function createRouteView(ctx: RouteContext) {
  const { store, flash } = ctx;
  let shared: { route: string; url: string; qr?: string } | undefined;
  const RESULTS: Record<DraftResult, string> = {
    ok: t('Draft saved in Wayfarer.'),
    silent: t('Wayfarer is not responding. Check that you have the latest version of the script and are signed in. Before trying again, see whether the draft is already there.'),
    busy: t('Wait for the previous draft to finish.'),
    blocked: t('The browser blocked the Wayfarer tab. Allow pop-ups for this site.'),
    location: t('The browser cannot get your location and Wayfarer did not accept the draft without it. Check that location is turned on for this device and the browser, and try again.'),
    login: t('Sign in to Wayfarer and try again.'),
    captcha: t('Wayfarer is asking for a check. Complete it on their site and try again.'),
    failed: t('Wayfarer did not save the draft. Try again in a moment.'),
  };
  // It stays on screen until the next attempt: a notice that fades is missed while in the other tab.
  let problem: ({ id: string } & DraftOutcome) | undefined;
  const drafter = new Drafter((stop, outcome) => {
    const { id } = stop;
    const saved = outcome.result === 'ok';
    problem = saved || outcome.result === 'busy' ? undefined : { id, ...outcome };
    if (saved) {
      store.setDraft(stop, true);
      if (byHand === id) byHand = undefined;
    }
    flash(saved && outcome.attested === false ? t('Draft saved, but Wayfarer has not recorded that you are nearby. To submit it you will have to be within 10 km.') : RESULTS[outcome.result]);
    ctx.render();
  });
  const button = (id: string, text: string, onclick: () => void, extra: Record<string, string> = {}) =>
    h('button', { type: 'button', id, onclick, ...extra }, text);
  const copied = (text: string, ok: string) => flash(copy(text) ? ok : t('The browser won\'t allow copying. Press and hold the text to copy it.'));

  async function sort(): Promise<void> {
    const me = await locate();
    store.reorder(sortRoute(store.stops('pending'), me ?? ctx.center()));
    flash(me ? t('Favourites sorted from where you are.') : t('Without your location, they are sorted from the centre of the map.'));
  }

  async function share(): Promise<void> {
    const stops = store.stops('pending');
    const url = `${location.origin}${location.pathname}#route=${await encodeRoute(stops)}`;
    if (matchMedia('(pointer: coarse)').matches && navigator.share) {
      await navigator.share({ url }).catch(() => {});
      return;
    }
    let qr: string | undefined;
    if (url.length <= QR_MAX) {
      const { default: qrcode } = await import('qrcode-generator');
      const code = qrcode(0, 'L');
      code.addData(url);
      code.make();
      qr = code.createDataURL(4, 16);
    }
    shared = { route: JSON.stringify(stops), url, qr };
    ctx.render();
  }

  const row = (s: Stop, i?: number) =>
    h(
      'li',
      {},
      h(
        'button',
        { type: 'button', onclick: () => ctx.open(s.id) },
        h('span', { class: isOwn(s) ? 'order own' : 'order' }, i !== undefined ? String(i + 1) : s.draft || store.marks.has(s.id) ? '✓' : ''),
        h('span', { class: 'name' }, s.title),
        s.draft && i !== undefined && h('span', { class: 'meta' }, t('draft saved')),
      ),
    );

  function tab(): HTMLElement[] {
    const stops = store.stops('pending');
    const done = store.stops('proposed');
    const drafts = store.drafts().filter((s) => store.marks.get(s.id) !== 'pending');
    const own = store.own().filter((s) => !s.draft && !store.marks.has(s.id));
    const others = [
      ...(own.length ? [h('h3', {}, t('Your spots')), h('ul', { class: 'list numbered' }, ...own.map((s) => row(s)))] : []),
      ...(drafts.length ? [h('h3', {}, t('Drafts in Wayfarer')), h('ul', { class: 'list numbered' }, ...drafts.map((s) => row(s)))] : []),
      ...(done.length
        ? [h('details', { id: 'proposed' }, h('summary', {}, t('Already submitted ({n})', { n: done.length })), h('ul', { class: 'list numbered' }, ...done.map((s) => row(s))))]
        : []),
    ];
    if (!stops.length) {
      return [
        h('h2', {}, t('No favourites yet')),
        h('p', {}, t('Save the places you want to visit and photograph here. You can then sort them by distance, open the route in Google Maps and send them to your phone.')),
        h('p', { class: 'soft' }, t('To add one, open a candidate and press its star. If it is not on the map, use “Propose a stop”.')),
        ...others,
      ];
    }
    if (shared && shared.route !== JSON.stringify(stops)) shared = undefined;
    return [
      h('h2', {}, stops.length === 1 ? t('1 favourite to visit') : t('{n} favourites to visit', { n: stops.length })),
      ...(stops.length > 1 ? [h('p', { class: 'soft' }, t('Route in this order: {d} in a straight line', { d: km(length(stops)) }))] : []),
      h(
        'div',
        { class: 'actions' },
        Object.assign(link(googleRouteUrl(stops), t('Open in Google Maps')), { className: 'main' }),
        stops.length > 1 && button('sort', t('Sort by distance'), () => void sort()),
      ),
      ...(stops.length > GOOGLE_MAX ? [h('p', { class: 'soft small' }, t('Google Maps only opens the first {n} spots.', { n: GOOGLE_MAX }))] : []),
      h('ul', { class: 'list numbered' }, ...stops.map(row)),
      ...others,
      h('h3', {}, t('Take them with you')),
      h(
        'div',
        { class: 'actions' },
        button('share', t('Send to phone'), () => void share()),
        button('kml', t('File for My Maps'), () =>
          void ctx.saveFile(new File([toKml(stops, t('Wayfarer favourites'))], 'wayfarer-favourites.kml', { type: 'application/vnd.google-earth.kml+xml' })),
        ),
      ),
      ...(shared
        ? [
            shared.qr
              ? h('img', { class: 'qr', src: shared.qr, alt: t('QR code with the link to your favourites') })
              : h('p', {}, t('There are too many favourites for a QR code. Copy the link and open it on your phone.')),
            h('div', { class: 'actions' }, button('copy-link', t('Copy link'), () => copied(shared!.url, t('Link copied.')))),
          ]
        : []),
      h(
        'details',
        { id: 'mymaps' },
        h('summary', {}, t('How to open it in My Maps')),
        h(
          'p',
          {},
          t('On a computer, create a map in'),
          ' ',
          link('https://www.google.com/maps/d/', 'My Maps'),
          t(', click “Import” and choose the file. Google does not let other sites do this for you.'),
        ),
      ),
    ];
  }

  /** Id of the place being sent without the script, whose steps are on screen. */
  let byHand: string | undefined;
  /** Id of the place from which the bookmark is being set up. */
  let settingUp: string | undefined;
  const kind = bookmarkKind();
  const hasBookmark = () => !!kind && localStorage.getItem(BOOKMARK_KEY) === '1';
  const isUntitled = (s: Stop) => s.title === t('New spot');
  const isDraft = (id: string) => !!store.route.find((x) => x.id === id)?.draft;
  const coords = (p: LatLng) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;

  function openByHand(s: Stop): void {
    settingUp = undefined;
    byHand = s.id;
    copied(coords(s), t('Location copied.'));
    window.open(SUBMIT, '_blank', 'noopener');
  }

  function openForBookmark(s: Stop): void {
    problem = undefined;
    settingUp = undefined;
    byHand = undefined;
    if (!drafter.openForBookmark(s)) flash(RESULTS.blocked);
  }

  function setBookmark(on: boolean): void {
    try {
      if (on) localStorage.setItem(BOOKMARK_KEY, '1');
      else localStorage.removeItem(BOOKMARK_KEY);
    } catch {
      /* no space left: it will be asked again */
    }
  }

  const useBookmark = () =>
    kind === 'iphone'
      ? t('In Wayfarer, open your bookmarks and tap “draft”. Until then nothing is saved.')
      : t('In Wayfarer, tap the address bar, type “draft” and tap the suggestion with that name. Until then nothing is saved.');

  /** Done once. The bookmark runs on the Wayfarer page, with the session that is already there. */
  function setUp(s: Stop): HTMLElement {
    const steps =
      kind === 'iphone'
        ? [
            t('Save this page as a bookmark from the Share button, with the name “draft”.'),
            t('Open your bookmarks, tap Edit and then “draft”. Delete its address, paste the code and save.'),
          ]
        : [
            t('Open the Chrome menu (⋮) and tap the star to save this page as a bookmark.'),
            t('Tap Edit in the notice that appears. Change the name to “draft”, delete the address, paste the code and go back.'),
          ];
    return h(
      'div',
      { class: 'fact', id: 'set-up' },
      h('strong', {}, t('This browser cannot save the draft on its own')),
      h('p', {}, t('A bookmark does it. You prepare it once, and then run it in Wayfarer for each draft.')),
      h('ol', {}, h('li', {}, t('Copy the code with the button below.')), ...steps.map((x) => h('li', {}, x))),
      h(
        'div',
        { class: 'actions' },
        button('copy-code', t('Copy code'), () => copied(bookmarkCode(APP), t('Code copied.'))),
        button('bookmark-ready', t('I have it, open Wayfarer'), () => {
          setBookmark(true);
          openForBookmark(store.route.find((x) => x.id === s.id) ?? s);
          ctx.render();
        }),
        button('use-hand', t('Do it by hand'), () => {
          openByHand(s);
          ctx.render();
        }),
      ),
      h('p', { class: 'small soft' }, t('It uses your Wayfarer session, which never leaves your browser. The Scopely terms forbid automating its site and your account could be suspended.')),
      kind === 'android' && h('p', { class: 'small soft' }, t('For many drafts, Edge or Firefox with the script from the “Load POIs” screen is quicker: one tap each.')),
    );
  }

  /** The main button of every place. It only ever makes a draft, and one per click. */
  function sendButton(s: Stop, main = true): HTMLElement {
    if (isDraft(s.id)) return Object.assign(link(SUBMIT, t('Open my drafts')), { className: 'main' });
    const saving = drafter.saving === s.id;
    // The title may have been edited since the sheet was painted.
    const now = () => store.route.find((x) => x.id === s.id) ?? s;
    const start = () => {
      problem = undefined;
      if (isUntitled(now())) {
        flash(t('Write the title first.'));
        document.getElementById('stop-title')?.focus();
        return;
      }
      if (ctx.hasScript()) {
        void drafter.create(now());
      } else if (hasBookmark()) {
        openForBookmark(now());
      } else if (kind) {
        // Nothing is opened yet: first it has to be clear that the draft does not save itself here.
        settingUp = s.id;
      } else {
        openByHand(s);
      }
      ctx.render();
      document.getElementById(settingUp === s.id ? 'set-up' : 'by-hand')?.scrollIntoView();
    };
    return h(
      'button',
      { type: 'button', id: 'send', class: main ? 'main' : '', disabled: saving, onclick: start },
      h('span', {}, saving ? t('Saving draft…') : t('Send to Wayfarer')),
      h('small', {}, t('as a draft')),
    );
  }

  /** What the user has to know about the draft of this place, next to that button. */
  function sendStatus(s: Stop): HTMLElement[] {
    if (isDraft(s.id)) {
      return [h('div', { class: 'fact' }, h('strong', {}, t('Draft saved in Wayfarer')), h('p', {}, t('It is not submitted yet. Open it in Wayfarer, add the photo and text, and submit it.')))];
    }
    if (ctx.hasScript()) void warmLocation();
    if (problem?.id === s.id) {
      return [h('div', { class: 'fact', id: 'draft-problem' }, h('strong', {}, t('The draft was not saved')), h('p', {}, RESULTS[problem.result]), h('p', { class: 'small soft' }, problem.detail))];
    }
    if (settingUp === s.id && !ctx.hasScript()) return [setUp(s)];
    if (byHand === s.id && !ctx.hasScript()) {
      const title = () => store.route.find((x) => x.id === s.id)?.title ?? s.title;
      return [
        h(
          'div',
          { class: 'fact', id: 'by-hand' },
          h('strong', {}, t('Finish the draft in Wayfarer')),
          h(
            'ol',
            {},
            h('li', {}, t('Tap the address bar above the map and paste the location, which is already copied. Check the pin.')),
            h('li', {}, t('Come back to copy the title and paste it too.')),
            h('li', {}, t('Choose “Save as Draft”.')),
          ),
          h(
            'div',
            { class: 'actions' },
            button('copy-title', t('Copy title'), () => copied(title(), t('Title copied.'))),
            button('copy-coords', t('Copy location'), () => copied(coords(s), t('Location copied.'))),
            button('hand-done', t('I have saved it'), () => {
              byHand = undefined;
              store.setDraft(s, true);
            }),
          ),
        ),
      ];
    }
    if (!ctx.hasScript() && hasBookmark()) {
      return [
        h('p', { class: 'soft small', id: 'use-bookmark' }, useBookmark()),
        h('div', { class: 'actions' }, button('hand-done', t('I have saved it'), () => store.setDraft(s, true)), button('bookmark-again', t('Prepare the bookmark again'), () => {
          setBookmark(false);
          settingUp = s.id;
          ctx.render();
        })),
      ];
    }
    // Once a draft has been made, how it works is already known.
    if (store.route.some((x) => x.draft)) return [];
    return [
      h(
        'p',
        { class: 'soft small' },
        ctx.hasScript()
          ? t('It saves a draft with the title and location, and you submit it from Wayfarer. The Scopely terms forbid automating its site, and your account could be suspended.')
          : kind
          ? t('This browser does not save the draft on its own. The button shows you how to do it.')
          : t('It copies the location and opens Wayfarer, where you save the draft. With the script from the “Load POIs” screen it is done for you.'),
      ),
    ];
  }

  const star = (s: Stop) => {
    const on = store.marks.get(s.id) === 'pending';
    const name = on ? t('Remove from favourites') : t('Add to favourites');
    return button('mark-pending', on ? '★' : '☆', () => store.setMark(s.id, on ? undefined : 'pending', s), { class: 'icon', 'aria-pressed': String(on), 'aria-label': name, title: name });
  };
  /** The same three actions for every place, always in the same position. */
  const actions = (s: Stop, main = true) => h('div', { class: 'foot' }, star(s), sendButton(s, main), link(directionsUrl(s), t('Directions')));

  function detail(s: Stop): HTMLElement[] {
    const pending = store.stops('pending');
    const i = pending.findIndex((x) => x.id === s.id);
    const next = i >= 0 ? pending[(i + 1) % pending.length] : undefined;
    const proposed = store.marks.get(s.id) === 'proposed';
    const name = h('input', {
      id: 'stop-title',
      class: 'field title',
      'aria-label': t('Title for Wayfarer'),
      placeholder: t('Title of the place'),
      autocomplete: 'off',
      oninput: () => store.updateStop(s.id, { title: name.value.trim() || s.title }),
    }) as HTMLInputElement;
    // As a property, not an attribute: typing then does not force the panel to repaint.
    name.value = isUntitled(s) ? '' : s.title;
    return [
      name,
      ctx.outcome(s),
      ...(isOwn(s)
        ? [
            h(
              'div',
              { class: 'actions' },
              button('move', t('Move'), () => ctx.move(s)),
              button('delete', t('Delete'), () => {
                if (!confirm(t('Delete this spot?'))) return;
                store.removeStop(s.id);
                ctx.open(undefined);
              }),
            ),
          ]
        : []),
      ...sendStatus(s),
      h(
        'details',
        { id: 'info' },
        h('summary', {}, t('More options')),
        h('p', { class: 'soft small' }, t('Wayfarer needs you to be within 10 km of the spot. Place the pin accurately from the start: moving it more than 80 m means going back.')),
        h(
          'div',
          { class: 'actions' },
          button('stop-draft', t('Draft saved'), () => store.setDraft(s, !s.draft), { 'aria-pressed': String(!!s.draft) }),
          button('stop-done', t('Already submitted'), () => store.setMark(s.id, proposed ? 'pending' : 'proposed', s), { 'aria-pressed': String(proposed) }),
        ),
      ),
      ...(next && next.id !== s.id ? [h('div', { class: 'actions' }, button('next', t('Next: {title} →', { title: next.title }), () => ctx.open(next.id)))] : []),
      actions(s),
    ];
  }

  return { tab, detail, actions, sendStatus };
}
