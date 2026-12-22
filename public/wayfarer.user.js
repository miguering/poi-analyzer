// ==UserScript==
// @name         POI Analyzer para Wayfarer
// @namespace    poi-analyzer
// @version      0.4.3
// @description  Sends POI Analyzer the Wayspots your map has already loaded and saves the candidates you choose as drafts.
// @description:es Envía a POI Analyzer los Wayspots que ya ha cargado tu mapa y guarda como borrador los candidatos que elijas.
// @match        https://wayfarer.scopely.com/*
// @updateURL    https://miguering.github.io/poi-analyzer/wayfarer.user.js
// @downloadURL  https://miguering.github.io/poi-analyzer/wayfarer.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * Capture: it only listens to the responses the page itself requests while you move the map,
 * and passes them to the POI Analyzer tab. If none is open, a button appears to open it.
 * Drafts: it saves one each time you ask for it in POI Analyzer. That takes two requests to
 * Wayfarer with your session, and reading the XSRF-TOKEN cookie, only ever returned to Wayfarer.
 * It never submits a nomination: that is up to you.
 * Warning: the Scopely terms forbid extracting its content and automating its site.
 * Your account could be suspended. Use it at your own risk.
 *
 * Do not change @name: Tampermonkey would install a second copy next to the old one.
 */
(() => {
  'use strict';
  const APP = 'https://miguering.github.io/poi-analyzer/';
  const APP_ORIGIN = new URL(APP).origin;
  const ENDPOINT = '/api/v1/vault/mapview/gcs';
  // From afar Wayfarer only shows a sample: those views cannot prove that a cell is empty.
  const MAX_SPAN = 0.03;

  const VERSION = '0.4.3';

  const pois = new Map();
  const views = [];
  let button;

  // What has not reached the app yet. Each view goes with all its POIs, because the app
  // understands that whatever is missing inside a view no longer exists.
  let queue = { pois: new Map(), views: [] };
  let sending;
  let app = window.opener;
  let linked = false;

  const inGame = (gmo) =>
    (gmo || [])
      .filter((g) => String(g.gameBrand).toUpperCase() === 'HOLOHOLO')
      .map((g) => ({ entity: String(g.entity).toUpperCase(), status: String(g.status ?? '').trim().toUpperCase() }));

  // Same rule as the Wayfarer map: orange if any entry is ACTIVE and white otherwise.
  // A white stop or gym is not in the game, so it does not count as one.
  // Power Spots do: they rotate, and being inactive is part of their cycle.
  const typeOf = (games) => {
    const live = games.filter((g) => g.status === 'ACTIVE').map((g) => g.entity);
    if (live.some((e) => e.includes('GYM'))) return 'gym';
    if (live.some((e) => e.includes('STOP'))) return 'stop';
    if (games.some((g) => g.entity.includes('POWER'))) return 'powerspot';
    return 'wayspot';
  };

  const pair = (s) => (s || '').replace(/[()\s]/g, '').split(',').map(Number);

  function capture(url, text) {
    try {
      const u = new URL(url, location.href);
      if (u.pathname !== ENDPOINT) return;
      const data = JSON.parse(text)?.result?.data;
      if (!Array.isArray(data)) return;
      for (const p of data.flatMap((c) => c.pois || [])) {
        if (!p.poiId || !Number.isFinite(p.latE6) || !Number.isFinite(p.lngE6)) continue;
        const poi = {
          id: p.poiId,
          title: p.title || 'Unnamed',
          lat: p.latE6 / 1e6,
          lng: p.lngE6 / 1e6,
          type: typeOf(inGame(p.gmo)),
          game: inGame(p.gmo).map((g) => `${g.entity} ${g.status}`.trim()).join(', '),
        };
        pois.set(poi.id, poi);
        queue.pois.set(poi.id, poi);
      }
      const [north, east] = pair(u.searchParams.get('ne'));
      const [south, west] = pair(u.searchParams.get('sw'));
      if ([north, east, south, west].every(Number.isFinite) && north - south <= MAX_SPAN) {
        const view = { south, west, north, east };
        views.push(view);
        queue.views.push(view);
      }
      render();
      flush();
    } catch (e) {
      console.warn('POI Analyzer could not read the response', e);
    }
  }

  const realFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await realFetch.apply(this, args);
    const url = args[0] instanceof Request ? args[0].url : String(args[0]);
    if (url.includes(ENDPOINT)) res.clone().text().then((t) => capture(url, t), () => {});
    return res;
  };

  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (String(url).includes(ENDPOINT)) {
      this.addEventListener('load', () => {
        const body = this.responseType === 'json' ? JSON.stringify(this.response) : this.response;
        if (typeof body === 'string') capture(String(url), body);
      });
    }
    return realOpen.call(this, method, url, ...rest);
  };

  const pack = (list, seen) => ({ script: VERSION, pois: [...list.values()], views: seen });
  const payload = () => pack(pois, views);

  /** Passes the new data to the app with no button to press. If it does not answer, it is kept for later. */
  function flush() {
    if (sending || !app || app.closed || !queue.pois.size) return;
    const batch = queue;
    queue = { pois: new Map(), views: [] };
    sending = {
      timer: setTimeout(() => {
        sending = undefined;
        linked = false;
        queue = { pois: new Map([...batch.pois, ...queue.pois]), views: [...batch.views, ...queue.views] };
        render();
      }, 5000),
    };
    app.postMessage({ type: 'poi-analyzer:pois', live: true, capture: pack(batch.pois, batch.views) }, APP_ORIGIN);
  }

  window.addEventListener('message', (e) => {
    if (e.origin !== APP_ORIGIN) return;
    if (e.data?.type === 'poi-analyzer:ready') app = e.source;
    if (e.data?.type !== 'poi-analyzer:ok') return;
    app = e.source;
    linked = true;
    clearTimeout(sending?.timer);
    sending = undefined;
    render();
    flush();
  });

  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(payload())], { type: 'application/json' }));
    a.download = 'wayfarer-pois.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  function send() {
    if (linked && app && !app.closed) return app.focus();
    const origin = APP_ORIGIN;
    const opened = window.open(`${APP}#receive`, 'poi-analyzer');
    let done = false;
    const onMessage = (e) => {
      if (e.origin !== origin) return;
      if (e.data?.type === 'poi-analyzer:ready') {
        e.source.postMessage({ type: 'poi-analyzer:pois', capture: payload() }, origin);
      }
      if (e.data?.type === 'poi-analyzer:ok') {
        done = true;
        window.removeEventListener('message', onMessage);
      }
    };
    window.addEventListener('message', onMessage);
    // If the browser cuts communication between tabs, there is still the file.
    setTimeout(() => {
      window.removeEventListener('message', onMessage);
      if (!done) download();
    }, opened ? 15000 : 0);
  }

  // Version 0.1 had another name, and Tampermonkey leaves it installed next to this one.
  // Its button falls right on top of ours and sends data without the status of each stop.
  function dropOldButtons() {
    for (const b of document.querySelectorAll('body > button')) {
      if (b !== button && /POI Analyzer$/.test(b.textContent)) b.remove();
    }
  }

  function render() {
    if (!document.body) return;
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.style.cssText =
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;padding:12px 18px;' +
        'border:0;border-radius:10px;background:#ffc145;color:#14342f;font:600 15px system-ui;' +
        'box-shadow:0 4px 16px #0006;cursor:pointer';
      button.addEventListener('click', send);
      document.body.append(button);
      dropOldButtons();
      new MutationObserver(dropOldButtons).observe(document.body, { childList: true });
    }
    const spanish = /^(es|ca|gl|eu)/i.test(navigator.language);
    const text = linked
      ? spanish ? `${pois.size} POIs pasados a POI Analyzer` : `${pois.size} POIs sent to POI Analyzer`
      : spanish ? `Enviar ${pois.size} POIs a POI Analyzer` : `Send ${pois.size} POIs to POI Analyzer`;
    button.textContent = `${text} (${VERSION})`;
  }

  // ---------- Drafts ----------

  const DRAFT = '/api/v1/vault/submit/draft';
  let saving = false;

  const isPlace = (p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

  /** An error with a code the app understands and the technical reason to show. */
  const fault = (code, detail) => Object.assign(new Error(detail), { code, detail });

  // Your real location, looked for from the moment the page opens and kept for half an hour.
  // Asking for it only on the click fails often: computers take long or time out, and a tab in
  // the background gets no answer. Wayfarer only needs to know that you are within 10 km.
  const FIX_MS = 30 * 60000;
  let fix;
  let geoError = 'no answer';
  let waiting = [];
  const watches = {};

  function stopWatch(precise) {
    if (watches[precise] === undefined) return;
    navigator.geolocation.clearWatch(watches[precise]);
    delete watches[precise];
  }

  function watchLocation() {
    if (!navigator.geolocation) {
      geoError = 'unavailable';
      return;
    }
    // Both at once: the precise one wins, and the approximate one covers for it on computers.
    for (const precise of [false, true]) {
      if (watches[precise] !== undefined) continue;
      watches[precise] = navigator.geolocation.watchPosition(
        (p) => {
          stopWatch(precise);
          if (precise) stopWatch(false);
          if (precise || !fix?.precise || Date.now() - fix.time > FIX_MS) {
            fix = { lat: p.coords.latitude, lng: p.coords.longitude, time: Date.now(), precise };
          }
          waiting.forEach((done) => done());
          waiting = [];
        },
        (e) => {
          geoError = `${e.code} ${e.message}`.trim();
          // With a location already, insisting would only compete with the page for it.
          if (fix || e.code === 1) stopWatch(precise);
        },
        { enableHighAccuracy: precise, timeout: 15000, maximumAge: precise ? 60000 : FIX_MS },
      );
    }
  }

  /**
   * To open a draft, Wayfarer asks for a brand new precise location and gives up after 10 seconds,
   * which many computers cannot meet even with the permission granted. On those pages, if that
   * fails, it gets the last real location the browser has, up to 10 minutes old, or the approximate
   * one. If you have denied the permission, nothing changes.
   */
  function helpPageLocation() {
    const geo = navigator.geolocation;
    if (!geo) return;
    const real = geo.getCurrentPosition.bind(geo);
    geo.getCurrentPosition = (done, fail, options) => {
      if (!location.pathname.startsWith('/submit')) return real(done, fail, options);
      let settled = false;
      let rough;
      let refusal;
      const finish = (p) => {
        if (settled) return;
        settled = true;
        done(p);
      };
      const refuse = () => {
        if (settled) return;
        settled = true;
        fail?.(refusal);
      };
      let roughFailed = false;
      real(
        (p) => {
          rough = p;
          if (refusal) finish(p);
        },
        () => {
          roughFailed = true;
          if (refusal) refuse();
        },
        { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
      );
      real(
        finish,
        (e) => {
          refusal = e;
          if (rough && e.code !== 1) finish(rough);
          else if (roughFailed || e.code === 1) refuse();
        },
        { ...options, maximumAge: Math.max(options?.maximumAge ?? 0, 60000) },
      );
    };
  }
  helpPageLocation();

  /** On opening, only if you had already allowed it: nobody is asked before the first draft. */
  async function warmLocation() {
    const status = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => undefined);
    if (status?.state === 'granted') watchLocation();
  }

  /** Without a location the draft is still requested and Wayfarer decides: it is never made up. */
  async function locate(notes) {
    const fresh = () => fix && Date.now() - fix.time < FIX_MS;
    if (!fresh()) {
      watchLocation();
      await new Promise((done) => {
        waiting.push(done);
        setTimeout(done, document.hidden ? 3000 : 12000);
      });
    }
    if (fresh()) return fix;
    notes.push(`geolocation ${geoError}${document.hidden ? ' (hidden tab)' : ''}`);
    return undefined;
  }

  async function post(step, path, body) {
    const token = document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN='));
    let res, text;
    try {
      res = await realFetch.call(window, path, {
        method: 'POST',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(token ? { 'x-csrf-token': decodeURIComponent(token.slice('XSRF-TOKEN='.length)) } : {}),
        },
        body: JSON.stringify(body),
      });
      text = await res.text();
    } catch (e) {
      throw fault('failed', `${step} ${e.name}: ${e.message}`);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    const said = [data?.code, data?.message, typeof data?.result === 'string' && data.result].filter((x) => typeof x === 'string' && x);
    const detail = [`${step} HTTP ${res.status}`, data ? '' : 'not JSON', ...said, token ? '' : 'no XSRF cookie'].filter(Boolean).join(' ').slice(0, 200);
    // If Wayfarer asks for a check, it stops here and the user does it on their site.
    if (data?.captcha) throw fault('captcha', detail);
    if (res.status === 401) throw fault('login', detail);
    if (!res.ok || data?.code !== 'OK') throw fault('failed', detail);
    return data.result;
  }

  async function saveDraft({ title, lat, lng }, user, notes) {
    const at = isPlace(user) ? user : await locate(notes);
    const id = (await post('create', `${DRAFT}/create`, {}))?.submissionId;
    if (!id) throw fault('failed', 'create without submissionId');
    const query = at ? `?${new URLSearchParams({ userLat: at.lat, userLng: at.lng })}` : '';
    try {
      const saved = await post('save', `${DRAFT}${query}`, { id, lat, lng, title, description: '', supportingStatement: '' });
      if (!saved?.poiSubmissionDraft) throw fault('failed', 'save without draft');
      return saved.poiSubmissionDraft.locationAttested;
    } catch (e) {
      // Without a location, the most likely reason for a refusal is precisely that.
      if (!at && e.code === 'failed') e.code = 'location';
      throw e;
    }
  }

  function toast(text) {
    const box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.textContent = text;
    box.style.cssText =
      'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:99999;padding:12px 18px;max-width:90vw;' +
      'border-radius:10px;background:#14342f;color:#fff;font:600 15px system-ui;box-shadow:0 4px 16px #0006';
    document.body.append(box);
    setTimeout(() => box.remove(), 8000);
  }

  // Only the app may ask for them: any other site that opens Wayfarer is ignored.
  window.addEventListener('message', async (e) => {
    if (e.origin !== APP_ORIGIN || e.data?.type !== 'poi-analyzer:draft') return;
    const { request, draft, user } = e.data;
    const reply = (type, result, more) => e.source.postMessage({ type: `poi-analyzer:${type}`, request, result, script: VERSION, ...more }, APP_ORIGIN);
    const title = typeof draft?.title === 'string' ? draft.title.trim() : '';
    if (!title || !isPlace(draft)) return reply('draft-result', 'failed');
    if (saving) return reply('draft-result', 'busy');
    saving = true;
    reply('draft-taken');
    const spanish = navigator.language.startsWith('es');
    const notes = [];
    try {
      const attested = await saveDraft({ title, lat: draft.lat, lng: draft.lng }, user, notes);
      toast(spanish ? `Borrador guardado: ${title}. Ya puedes volver a POI Analyzer.` : `Draft saved: ${title}. You can go back to POI Analyzer.`);
      reply('draft-result', 'ok', { attested });
    } catch (err) {
      console.warn('POI Analyzer could not save the draft', err);
      const detail = [err.detail ?? String(err), ...notes].join(' · ');
      toast(`${spanish ? 'No se ha guardado el borrador' : 'The draft was not saved'}: ${detail} (${VERSION})`);
      reply('draft-result', err.detail ? err.code : 'failed', { detail });
    } finally {
      saving = false;
    }
  });
  const ready = () => window.opener?.postMessage({ type: 'poi-analyzer:wayfarer-ready', script: VERSION }, APP_ORIGIN);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
  void warmLocation();
})();
