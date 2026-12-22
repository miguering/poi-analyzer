// ==UserScript==
// @name         POI Analyzer para Wayfarer
// @namespace    poi-analyzer
// @version      0.4.1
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

  const VERSION = '0.4.1';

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

  /** Your real location: Wayfarer asks for it to save the draft. */
  function locate() {
    return new Promise((done, fail) => {
      const no = () => fail(new Error('location'));
      setTimeout(no, 20000);
      navigator.geolocation.getCurrentPosition((p) => done({ lat: p.coords.latitude, lng: p.coords.longitude }), no, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 60000,
      });
    });
  }

  async function post(path, body) {
    const token = document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN='));
    const res = await realFetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(token ? { 'x-csrf-token': decodeURIComponent(token.slice('XSRF-TOKEN='.length)) } : {}),
      },
      body: JSON.stringify(body),
    });
    if (res.status === 401 || res.status === 403) throw new Error('login');
    const data = await res.json();
    // If Wayfarer asks for a check, it stops here and the user does it on their site.
    if (data.captcha) throw new Error('captcha');
    if (!res.ok || data.code !== 'OK') throw new Error('failed');
    return data.result;
  }

  async function saveDraft({ title, lat, lng }, user) {
    const at = isPlace(user) ? user : await locate();
    const id = (await post(`${DRAFT}/create`, {}))?.submissionId;
    if (!id) throw new Error('failed');
    const query = new URLSearchParams({ userLat: at.lat, userLng: at.lng });
    const saved = await post(`${DRAFT}?${query}`, { id, lat, lng, title, description: '', supportingStatement: '' });
    if (!saved?.poiSubmissionDraft) throw new Error('failed');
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
    const reply = (type, result) => e.source.postMessage({ type: `poi-analyzer:${type}`, request, result }, APP_ORIGIN);
    const title = typeof draft?.title === 'string' ? draft.title.trim() : '';
    if (!title || !isPlace(draft)) return reply('draft-result', 'failed');
    if (saving) return reply('draft-result', 'busy');
    saving = true;
    reply('draft-taken');
    const spanish = navigator.language.startsWith('es');
    try {
      await saveDraft({ title, lat: draft.lat, lng: draft.lng }, user);
      toast(spanish ? `Borrador guardado: ${title}. Ya puedes volver a POI Analyzer.` : `Draft saved: ${title}. You can go back to POI Analyzer.`);
      reply('draft-result', 'ok');
    } catch (err) {
      console.warn('POI Analyzer could not save the draft', err);
      const known = ['location', 'login', 'captcha'].includes(err.message);
      toast(spanish ? 'No se ha guardado el borrador. Vuelve a POI Analyzer para ver el motivo.' : 'The draft was not saved. Go back to POI Analyzer to see why.');
      reply('draft-result', known ? err.message : 'failed');
    } finally {
      saving = false;
    }
  });
  const ready = () => window.opener?.postMessage({ type: 'poi-analyzer:wayfarer-ready' }, APP_ORIGIN);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
})();
