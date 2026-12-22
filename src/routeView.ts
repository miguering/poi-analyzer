import { h, link } from './dom';
import { Drafter, type DraftResult } from './drafts';
import { t } from './i18n';
import { directionsUrl, encodeRoute, GOOGLE_MAX, googleRouteUrl, length, sortRoute, toKml, type Stop } from './route';
import type { LatLng } from './s2';
import type { Store } from './store';

const SUBMIT = 'https://wayfarer.scopely.com/submit';
/** Con más texto, el QR sale tan denso que muchas cámaras no lo leen. */
const QR_MAX = 1200;

export interface RouteContext {
  store: Store;
  center: () => LatLng;
  open: (id: string | undefined) => void;
  flash: (text: string) => void;
  render: () => void;
  saveFile: (file: File) => Promise<void>;
  /** Qué pasaría en el juego si se aceptara aquí. */
  outcome: (at: LatLng) => HTMLElement;
}

/** Síncrono a propósito: al abrir otra pestaña esta pierde el foco y clipboard.writeText puede fallar. */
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

function here(): Promise<LatLng | undefined> {
  return new Promise((done) => {
    if (!navigator.geolocation) return done(undefined);
    navigator.geolocation.getCurrentPosition(
      (p) => done({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => done(undefined),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 },
    );
  });
}

export function createRouteView(ctx: RouteContext) {
  const { store, flash } = ctx;
  let shared: { route: string; url: string; qr?: string } | undefined;
  const RESULTS: Record<DraftResult, string> = {
    ok: t('Borrador guardado en Wayfarer.'),
    silent: t('Wayfarer no responde. Comprueba que tienes la última versión del script y la sesión iniciada. Antes de repetir, mira si el borrador ya está.'),
    busy: t('Espera a que termine el borrador anterior.'),
    blocked: t('El navegador ha bloqueado la pestaña de Wayfarer. Permite las ventanas emergentes de esta web.'),
    location: t('Wayfarer necesita tu ubicación para guardar el borrador. Actívala y prueba otra vez.'),
    login: t('Inicia sesión en Wayfarer y prueba otra vez.'),
    captcha: t('Wayfarer pide una comprobación. Hazla en su web y prueba otra vez.'),
    failed: t('Wayfarer no ha guardado el borrador. Prueba otra vez en un momento.'),
  };
  const drafter = new Drafter((id, result) => {
    if (result === 'ok') store.updateStop(id, { draft: true });
    flash(RESULTS[result]);
    ctx.render();
  });
  const button = (id: string, text: string, onclick: () => void, extra: Record<string, string> = {}) =>
    h('button', { type: 'button', id, onclick, ...extra }, text);
  const copied = (text: string, ok: string) => flash(copy(text) ? ok : t('El navegador no deja copiar. Mantén pulsado el texto para copiarlo.'));

  async function sort(): Promise<void> {
    const me = await here();
    store.reorder(sortRoute(store.stops('pendiente'), me ?? ctx.center()));
    flash(me ? t('Favoritos ordenados desde donde estás.') : t('Sin tu ubicación, se ordenan desde el centro del mapa.'));
  }

  async function share(): Promise<void> {
    const stops = store.stops('pendiente');
    const url = `${location.origin}${location.pathname}#ruta=${await encodeRoute(stops)}`;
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
        s.draft && i !== undefined && h('span', { class: 'meta' }, t('borrador guardado')),
      ),
    );

  function tab(): HTMLElement[] {
    const stops = store.stops('pendiente');
    const done = store.stops('propuesto');
    const proposed = done.length
      ? [h('details', { id: 'proposed' }, h('summary', {}, t('Ya propuestos ({n})', { n: done.length })), h('ul', { class: 'list numbered' }, ...done.map((s) => row(s))))]
      : [];
    if (!stops.length) {
      return [
        h('h2', {}, t('Aún no tienes favoritos')),
        h('p', {}, t('Guarda aquí los sitios que quieres visitar para hacerles la foto. Luego podrás ordenarlos por cercanía, abrir el recorrido en Google Maps y pasarlos al móvil.')),
        h('p', { class: 'soft' }, t('Para añadir uno, abre un candidato y pulsa «Favorito», o toca cualquier punto del mapa.')),
        ...proposed,
      ];
    }
    if (shared && shared.route !== JSON.stringify(stops)) shared = undefined;
    return [
      h('h2', {}, stops.length === 1 ? t('1 favorito por visitar') : t('{n} favoritos por visitar', { n: stops.length })),
      ...(stops.length > 1 ? [h('p', { class: 'soft' }, t('Recorrido en este orden: {d} en línea recta', { d: km(length(stops)) }))] : []),
      h(
        'div',
        { class: 'actions' },
        Object.assign(link(googleRouteUrl(stops), t('Abrir en Google Maps')), { className: 'main' }),
        stops.length > 1 && button('sort', t('Ordenar por cercanía'), () => void sort()),
      ),
      ...(stops.length > GOOGLE_MAX ? [h('p', { class: 'soft small' }, t('Google Maps abre solo los {n} primeros puntos.', { n: GOOGLE_MAX }))] : []),
      h('ul', { class: 'list numbered' }, ...stops.map(row)),
      ...proposed,
      h('h3', {}, t('Llévatelos')),
      h(
        'div',
        { class: 'actions' },
        button('share', t('Pasar al móvil'), () => void share()),
        button('kml', t('Archivo para My Maps'), () =>
          void ctx.saveFile(new File([toKml(stops, t('Favoritos de Wayfarer'))], 'favoritos-wayfarer.kml', { type: 'application/vnd.google-earth.kml+xml' })),
        ),
      ),
      ...(shared
        ? [
            shared.qr
              ? h('img', { class: 'qr', src: shared.qr, alt: t('Código QR con el enlace de tus favoritos') })
              : h('p', {}, t('Son demasiados favoritos para un código QR. Copia el enlace y ábrelo en el móvil.')),
            h('div', { class: 'actions' }, button('copy-link', t('Copiar enlace'), () => copied(shared!.url, t('Enlace copiado.')))),
          ]
        : []),
      h(
        'details',
        { id: 'mymaps' },
        h('summary', {}, t('Cómo abrirla en My Maps')),
        h(
          'p',
          {},
          t('Desde un ordenador, crea un mapa en'),
          ' ',
          link('https://www.google.com/maps/d/', 'My Maps'),
          t(', pulsa «Importar» y elige el archivo. Google no deja que otras webs lo hagan por ti.'),
        ),
      ),
    ];
  }

  function detail(s: Stop): HTMLElement[] {
    const pending = store.stops('pendiente');
    const i = pending.findIndex((x) => x.id === s.id);
    const next = i >= 0 ? pending[(i + 1) % pending.length] : pending[0];
    const proposed = store.marks.get(s.id) === 'propuesto';
    const name = h('input', {
      id: 'stop-title',
      class: 'field title',
      'aria-label': t('Título para Wayfarer'),
      oninput: () => store.updateStop(s.id, { title: name.value.trim() || s.title }),
    }) as HTMLInputElement;
    // Como propiedad y no como atributo: así escribir no obliga a repintar el panel.
    name.value = s.title;
    const title = () => name.value.trim() || s.title;
    const stop = () => store.route.find((x) => x.id === s.id) ?? s;
    const saving = drafter.saving === s.id;
    const submit = link(SUBMIT, t('Copiar título y abrir Wayfarer'));
    submit.addEventListener('click', () => copied(title(), t('Título copiado.')));
    return [
      h('button', { type: 'button', class: 'back', onclick: () => ctx.open(undefined) }, t('← Volver a favoritos')),
      name,
      h('div', { class: 'actions' }, Object.assign(link(directionsUrl(s), t('Cómo llegar')), { className: 'main' })),
      ctx.outcome(s),
      h('h3', {}, t('Proponerlo en Wayfarer')),
      ...(s.draft
        ? [h('p', {}, t('Ya tiene borrador. Ábrelo en Wayfarer, añade la foto y el texto y envíalo.')), h('div', { class: 'actions' }, Object.assign(link(SUBMIT, t('Abrir mis borradores')), { className: 'main' }))]
        : [
            h('p', {}, t('Guarda un borrador con este título y este punto. Luego solo tendrás que añadir la foto y el texto en Wayfarer.')),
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
                    void drafter.create({ ...stop(), title: title() }, here);
                    ctx.render();
                  },
                },
                saving ? t('Guardando borrador…') : t('Crear borrador en Wayfarer'),
              ),
            ),
            h('p', { class: 'soft small' }, t('Necesita el script de la pestaña «Cargar POIs» y tu sesión de Wayfarer. Las condiciones de Scopely prohíben automatizar su web y podrían suspender tu cuenta.')),
          ]),
      h(
        'details',
        { id: 'by-hand' },
        h('summary', {}, t('Hacerlo a mano')),
        h('p', {}, t('En Wayfarer crea una propuesta nueva, pon el pin, pega el título y guárdala como borrador.')),
        h(
          'div',
          { class: 'actions' },
          submit,
          button('copy-coords', t('Copiar coordenadas'), () => copied(`${s.lat.toFixed(6)}, ${s.lng.toFixed(6)}`, t('Coordenadas copiadas.'))),
        ),
      ),
      h('p', { class: 'soft small' }, t('Wayfarer pide estar a menos de 10 km del punto. Coloca bien el pin desde el principio: moverlo más de 80 m obliga a volver.')),
      h(
        'div',
        { class: 'actions' },
        button('stop-draft', t('Borrador guardado'), () => store.updateStop(s.id, { draft: !s.draft }), { 'aria-pressed': String(!!s.draft) }),
        button('stop-done', t('Ya propuesto'), () => store.setMark(s.id, proposed ? 'pendiente' : 'propuesto'), { 'aria-pressed': String(proposed) }),
        button('stop-remove', t('Quitar de favoritos'), () => {
          store.setMark(s.id, undefined);
          ctx.open(undefined);
        }),
      ),
      ...(next && next.id !== s.id ? [h('button', { type: 'button', class: 'back', onclick: () => ctx.open(next.id) }, t('Siguiente: {title} →', { title: next.title }))] : []),
    ];
  }

  return { tab, detail };
}
