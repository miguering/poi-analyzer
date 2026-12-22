import { h, link } from './dom';
import { Drafter, type DraftOutcome, type DraftResult } from './drafts';
import { t } from './i18n';
import { locate, warmLocation } from './location';
import { directionsUrl, encodeRoute, GOOGLE_MAX, googleRouteUrl, length, sortRoute, toKml, type Stop } from './route';
import type { LatLng } from './s2';
import type { Store } from './store';

const SUBMIT = 'https://wayfarer.scopely.com/submit';
/** With more text the QR gets so dense that many cameras cannot read it. */
const QR_MAX = 1200;

export interface RouteContext {
  store: Store;
  center: () => LatLng;
  open: (id: string | undefined) => void;
  flash: (text: string) => void;
  render: () => void;
  saveFile: (file: File) => Promise<void>;
  /** What would happen in the game if it were accepted here. */
  outcome: (at: LatLng) => HTMLElement;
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
  const drafter = new Drafter((id, outcome) => {
    const saved = outcome.result === 'ok';
    problem = saved || outcome.result === 'busy' ? undefined : { id, ...outcome };
    if (saved) store.updateStop(id, { draft: true });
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
        h('span', { class: 'order' }, i === undefined ? '✓' : String(i + 1)),
        h('span', { class: 'name' }, s.title),
        s.draft && i !== undefined && h('span', { class: 'meta' }, t('draft saved')),
      ),
    );

  function tab(): HTMLElement[] {
    const stops = store.stops('pending');
    const done = store.stops('proposed');
    const proposed = done.length
      ? [h('details', { id: 'proposed' }, h('summary', {}, t('Already submitted ({n})', { n: done.length })), h('ul', { class: 'list numbered' }, ...done.map((s) => row(s))))]
      : [];
    if (!stops.length) {
      return [
        h('h2', {}, t('No favourites yet')),
        h('p', {}, t('Save the places you want to visit and photograph here. You can then sort them by distance, open the route in Google Maps and send them to your phone.')),
        h('p', { class: 'soft' }, t('To add one, open a candidate and press “Favourite”, or tap any point on the map.')),
        ...proposed,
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
      ...proposed,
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

  function detail(s: Stop): HTMLElement[] {
    const pending = store.stops('pending');
    const i = pending.findIndex((x) => x.id === s.id);
    const next = i >= 0 ? pending[(i + 1) % pending.length] : pending[0];
    const proposed = store.marks.get(s.id) === 'proposed';
    const name = h('input', {
      id: 'stop-title',
      class: 'field title',
      'aria-label': t('Title for Wayfarer'),
      oninput: () => store.updateStop(s.id, { title: name.value.trim() || s.title }),
    }) as HTMLInputElement;
    // As a property, not an attribute: typing then does not force the panel to repaint.
    name.value = s.title;
    const title = () => name.value.trim() || s.title;
    const stop = () => store.route.find((x) => x.id === s.id) ?? s;
    const saving = drafter.saving === s.id;
    if (!s.draft) void warmLocation();
    const submit = link(SUBMIT, t('Copy title and open Wayfarer'));
    submit.addEventListener('click', () => copied(title(), t('Title copied.')));
    return [
      h('button', { type: 'button', class: 'back', onclick: () => ctx.open(undefined) }, t('← Back to favourites')),
      name,
      h('div', { class: 'actions' }, Object.assign(link(directionsUrl(s), t('Directions')), { className: 'main' })),
      ctx.outcome(s),
      h('h3', {}, t('Submit it to Wayfarer')),
      ...(s.draft
        ? [h('p', {}, t('It already has a draft. Open it in Wayfarer, add the photo and text, and submit it.')), h('div', { class: 'actions' }, Object.assign(link(SUBMIT, t('Open my drafts')), { className: 'main' }))]
        : [
            h('p', {}, t('Saves a draft with this title and location. After that you only need to add the photo and text in Wayfarer.')),
            h(
              'div',
              { class: 'actions' },
              h(
                'button',
                {
                  type: 'button',
                  id: 'create-draft',
                  class: 'main',
                  disabled: saving,
                  onclick: () => {
                    problem = undefined;
                    void drafter.create({ ...stop(), title: title() });
                    ctx.render();
                  },
                },
                saving ? t('Saving draft…') : t('Create draft in Wayfarer'),
              ),
            ),
            ...(problem?.id === s.id
              ? [h('div', { class: 'fact', id: 'draft-problem' }, h('strong', {}, t('The draft was not saved')), h('p', {}, RESULTS[problem.result]), h('p', { class: 'small soft' }, problem.detail))]
              : []),
            h('p', { class: 'soft small' }, t('Needs the script from the “Load POIs” tab and your Wayfarer session. The Scopely terms forbid automating its site, and your account could be suspended.')),
          ]),
      h(
        'details',
        { id: 'by-hand' },
        h('summary', {}, t('Do it by hand')),
        h('p', {}, t('In Wayfarer, start a new submission, place the pin, paste the title and save it as a draft.')),
        h(
          'div',
          { class: 'actions' },
          submit,
          button('copy-coords', t('Copy coordinates'), () => copied(`${s.lat.toFixed(6)}, ${s.lng.toFixed(6)}`, t('Coordinates copied.'))),
        ),
      ),
      h('p', { class: 'soft small' }, t('Wayfarer needs you to be within 10 km of the spot. Place the pin accurately from the start: moving it more than 80 m means going back.')),
      h(
        'div',
        { class: 'actions' },
        button('stop-draft', t('Draft saved'), () => store.updateStop(s.id, { draft: !s.draft }), { 'aria-pressed': String(!!s.draft) }),
        button('stop-done', t('Already submitted'), () => store.setMark(s.id, proposed ? 'pending' : 'proposed'), { 'aria-pressed': String(proposed) }),
        button('stop-remove', t('Remove from favourites'), () => {
          store.setMark(s.id, undefined);
          ctx.open(undefined);
        }),
      ),
      ...(next && next.id !== s.id ? [h('button', { type: 'button', class: 'back', onclick: () => ctx.open(next.id) }, t('Next: {title} →', { title: next.title }))] : []),
    ];
  }

  return { tab, detail };
}
