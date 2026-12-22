// ==UserScript==
// @name         POI Analyzer para Wayfarer
// @namespace    poi-analyzer
// @version      0.5.0
// @description  Opens POI Analyzer on the Wayfarer map, with the Wayspots it loads, and saves the candidates you choose as drafts.
// @description:es Abre POI Analyzer sobre el mapa de Wayfarer, con los Wayspots que carga, y guarda como borrador los candidatos que elijas.
// @match        https://wayfarer.scopely.com/*
// @updateURL    https://miguering.github.io/poi-analyzer/wayfarer.user.js
// @downloadURL  https://miguering.github.io/poi-analyzer/wayfarer.user.js
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==

/*
 * Map: it shows POI Analyzer in a frame over the Wayfarer map. As you move around in it, the
 * Wayfarer map underneath is moved to the same area, a bit larger than the screen, and loads
 * its POIs as usual. The script makes no map requests of its own: it listens to the responses.
 * Your favourites are kept in this browser, in the Wayfarer site's own storage.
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
  /** What the map asks for when nobody is signed in: positions only. */
  const PUBLIC = '/api/v1/vault/mapview/public/';
  // Wayfarer asks for every POI from zoom 16 on; further away it uses another address, with a
  // sample. A view larger than this would be something unknown and proves nothing.
  const MAX_SPAN = 0.05;

  const VERSION = '0.5.0';

  // What has not reached the app yet. Each view goes with all its POIs, because the app
  // understands that whatever is missing inside a view no longer exists.
  let queue = { pois: new Map(), views: [] };
  let sending;
  /** The window that receives the POIs: the frame while it is shown, or the tab that opened this one. */
  let app;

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
      const result = JSON.parse(text)?.result;
      const data = result?.data;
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
        queue.pois.set(poi.id, poi);
      }
      const [north, east] = pair(u.searchParams.get('ne'));
      const [south, west] = pair(u.searchParams.get('sw'));
      // Wayfarer says when it could not load all the cells it was asked for.
      const whole = !(result.cellsLoaded < result.cellsQueried);
      if (whole && [north, east, south, west].every(Number.isFinite) && north - south <= MAX_SPAN) {
        queue.views.push({ south, west, north, east });
      }
      flush();
    } catch (e) {
      console.warn('POI Analyzer could not read the response', e);
    }
  }

  const realFetch = window.fetch;
  window.fetch = async function (...args) {
    const url = args[0] instanceof Request ? args[0].url : String(args[0]);
    if (url.includes(PUBLIC)) signedOut();
    const res = await realFetch.apply(this, args);
    if (url.includes(ENDPOINT)) res.clone().text().then((t) => capture(url, t), () => {});
    return res;
  };

  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (String(url).includes(PUBLIC)) signedOut();
    if (String(url).includes(ENDPOINT)) {
      this.addEventListener('load', () => {
        const body = this.responseType === 'json' ? JSON.stringify(this.response) : this.response;
        if (typeof body === 'string') capture(String(url), body);
      });
    }
    return realOpen.call(this, method, url, ...rest);
  };

  const pack = (list, seen) => ({ script: VERSION, pois: [...list.values()], views: seen });

  /** Passes the new data to the app. If it does not answer, it is kept for later. */
  function flush() {
    if (sending || !app || app.closed || !(queue.pois.size || queue.views.length)) return;
    const batch = queue;
    queue = { pois: new Map(), views: [] };
    sending = {
      timer: setTimeout(() => {
        sending = undefined;
        queue = { pois: new Map([...batch.pois, ...queue.pois]), views: [...batch.views, ...queue.views] };
      }, 5000),
    };
    app.postMessage({ type: 'poi-analyzer:pois', live: true, capture: pack(batch.pois, batch.views) }, APP_ORIGIN);
  }

  window.addEventListener('message', (e) => {
    if (e.origin !== APP_ORIGIN) return;
    // With the frame in front, the POIs are for it and not for the tab that opened this one.
    const mine = frame ? e.source === frame.contentWindow : true;
    if (e.data?.type === 'poi-analyzer:ready' && mine) {
      app = e.source;
      flush();
    }
    if (e.data?.type !== 'poi-analyzer:ok' || e.source !== app) return;
    clearTimeout(sending?.timer);
    sending = undefined;
    flush();
  });

  // ---------- POI Analyzer over the map ----------

  const spanish = /^(es|ca|gl|eu)/i.test(navigator.language);
  const PAGE = '/mapview';
  /** The zoom from which Wayfarer loads every POI. */
  const DETAIL = 16;
  // The map underneath is larger than a phone screen, so that whole L14 cells fit in it and it
  // has to move less. Like a computer monitor; less on phones, to spare their memory.
  const SIDE = matchMedia('(pointer: coarse)').matches ? 1200 : 1700;
  const LEFT_KEY = 'poi-analyzer.left';

  let frame;
  let frameReady = false;
  let covering = false;
  let anonymous = false;
  let map;
  let target;
  let tries = 0;
  let button;
  let style;

  /** Moves the Wayfarer map, never more than a few times for the same place. */
  function aim() {
    if (!map || !target || !covering || anonymous) return;
    const c = map.getCenter?.();
    const there = c && Math.abs(c.lat() - target.lat) < 1e-4 && Math.abs(c.lng() - target.lng) < 1e-4;
    if (there && map.getZoom() === DETAIL) return;
    if (tries++ > 3) return;
    map.setOptions({ center: target, zoom: DETAIL });
  }

  // The page creates its map as soon as Google tells it that it has loaded: right before that is
  // the only moment to find out which map it is.
  const LOADED = '__wayfarerGoogleMapsApiLoaded';
  function hookMaps() {
    const maps = window.google?.maps;
    if (!maps?.Map || maps.Map.poiAnalyzer) return;
    const Original = maps.Map;
    const Watched = new Proxy(Original, {
      construct(Class, args, target) {
        const made = Reflect.construct(Class, args, target);
        if (location.pathname === PAGE) {
          map = made;
          // The page may centre itself on your location after opening.
          made.addListener('idle', aim);
          aim();
        }
        return made;
      },
      get: (Class, key) => (key === 'poiAnalyzer' ? true : Reflect.get(Class, key)),
    });
    try {
      maps.Map = Watched;
    } catch {
      /* read-only: handled below */
    }
    if (maps.Map !== Watched) Object.defineProperty(maps, 'Map', { value: Watched, configurable: true, writable: true });
  }
  let loaded;
  Object.defineProperty(window, LOADED, {
    configurable: true,
    get: () =>
      loaded &&
      function (...args) {
        try {
          hookMaps();
        } catch (e) {
          console.warn('POI Analyzer could not follow the map', e);
        }
        return loaded.apply(this, args);
      },
    set: (run) => {
      loaded = run;
    },
  });

  // Favourites and settings live here: inside another site, a browser may block or wipe
  // the storage of the frame.
  let opening;
  const base = () =>
    (opening ??= new Promise((done, fail) => {
      const req = indexedDB.open('poi-analyzer', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('data');
      req.onsuccess = () => done(req.result);
      req.onerror = () => fail(req.error);
    }));
  async function readAll() {
    const store = (await base()).transaction('data').objectStore('data');
    return new Promise((done, fail) => {
      const out = {};
      const req = store.openCursor();
      req.onsuccess = () => {
        const at = req.result;
        if (!at) return done(out);
        out[at.key] = at.value;
        at.continue();
      };
      req.onerror = () => fail(req.error);
    });
  }
  const others = 'BroadcastChannel' in window ? new BroadcastChannel('poi-analyzer') : undefined;
  others?.addEventListener('message', (e) => tell({ type: 'poi-analyzer:stored', ...e.data }));
  async function keep(key, value) {
    const work = (await base()).transaction('data', 'readwrite');
    work.objectStore('data').put(value, key);
    await new Promise((done, fail) => {
      work.oncomplete = done;
      work.onabort = work.onerror = () => fail(work.error);
    });
    others?.postMessage({ key, value });
  }

  const tell = (message) => frameReady && frame?.contentWindow?.postMessage(message, APP_ORIGIN);

  /** From the tab of the app that opened this one, once: from then on, what counts is what is here. */
  const MOVED = 'moved';
  function bringData(data) {
    if (data[MOVED] || !window.opener) return;
    window.opener.postMessage({ type: 'poi-analyzer:pull' }, APP_ORIGIN);
  }

  window.addEventListener('message', async (e) => {
    if (e.origin !== APP_ORIGIN || !e.data) return;
    if (e.data.type === 'poi-analyzer:snapshot' && window.opener && e.source === window.opener) {
      if (!frameReady) return;
      const { [MOVED]: moved } = await readAll().catch(() => ({ [MOVED]: true }));
      if (moved) return;
      tell({ type: 'poi-analyzer:merge', snapshot: e.data.snapshot });
      return keep(MOVED, '1');
    }
    if (!frame || e.source !== frame.contentWindow) return;
    switch (e.data.type) {
      case 'poi-analyzer:frame-ready': {
        let data;
        try {
          data = await readAll();
        } catch (err) {
          console.warn('POI Analyzer cannot save in this browser', err);
        }
        frameReady = true;
        tell({ type: 'poi-analyzer:stored-all', data: data ?? {} });
        if (data) bringData(data);
        return sync();
      }
      case 'poi-analyzer:store': {
        const { key, value } = e.data;
        if (typeof key !== 'string' || typeof value !== 'string') return;
        return keep(key, value).catch((err) => console.warn('POI Analyzer could not save', err));
      }
      case 'poi-analyzer:look':
        if (!isPlace(e.data.at)) return;
        target = { lat: e.data.at.lat, lng: e.data.at.lng };
        tries = 0;
        return aim();
      case 'poi-analyzer:leave':
        return leave(true);
    }
  });

  let left = false;
  try {
    left = sessionStorage.getItem(LEFT_KEY) === '1';
  } catch {
    /* blocked storage: it opens every time */
  }
  function leave(on) {
    left = on;
    try {
      sessionStorage.setItem(LEFT_KEY, on ? '1' : '0');
    } catch {
      /* it only lasts until the page is reloaded */
    }
    sync();
  }

  function signedOut() {
    if (anonymous) return;
    anonymous = true;
    sync();
    if (!left) toast(spanish ? 'Inicia sesión en Wayfarer para usar POI Analyzer.' : 'Sign in to Wayfarer to use POI Analyzer.');
  }

  /** Whatever Wayfarer wants to tell you or ask you comes first: the app never covers a dialog. */
  const dialogOpen = () =>
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].some((d) => {
      if (d.closest('[aria-hidden="true"]')) return false;
      const box = d.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(d).visibility !== 'hidden';
    });

  function createFrame() {
    const page = new URL(location.href);
    const [lat, lng] = ['lat', 'lng'].map((k) => parseFloat(page.searchParams.get(k)));
    const hash = [];
    // Both maps count zoom differently: the app's is one less for the same scale.
    if (isPlace({ lat, lng })) hash.push(`map=${(parseFloat(page.searchParams.get('z')) || 17) - 1}/${lat}/${lng}`);
    const route = new URLSearchParams(page.hash.slice(1)).get('route');
    if (route) {
      hash.push(`route=${encodeURIComponent(route)}`);
      history.replaceState(history.state, '', page.pathname + page.search);
    }
    frame = document.createElement('iframe');
    frame.title = 'POI Analyzer';
    frame.allow = 'geolocation; clipboard-write; web-share';
    frame.src = `${APP}?embedded${hash.length ? `#${hash.join('&')}` : ''}`;
    frame.style.cssText =
      'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483000;visibility:hidden;background:#edf3f0;color-scheme:normal';
    document.body.append(frame);
    setTimeout(() => {
      if (!frameReady) toast(spanish ? 'POI Analyzer no responde. Recarga la página.' : 'POI Analyzer is not responding. Reload the page.');
    }, 20000);
  }

  /** Decides what is in front: the app, the Wayfarer page or the button to go back to the app. */
  function sync() {
    if (!document.body) return;
    const here = location.pathname === PAGE;
    if (here && !left && !anonymous && !frame) createFrame();
    covering = here && !left && !anonymous && frameReady && !dialogOpen();
    if (frame) frame.style.visibility = covering ? 'visible' : 'hidden';
    if (covering && !style) {
      style = document.createElement('style');
      style.textContent =
        `[data-testid="base-map-root"]{position:fixed!important;left:0;top:0;width:${SIDE}px!important;height:${SIDE}px!important}` +
        'body{overflow:hidden!important}';
      document.head.append(style);
      tries = 0;
      aim();
    } else if (!covering && style) {
      style.remove();
      style = undefined;
    }
    renderButton(!covering && !anonymous && (left || !here));
  }

  // Version 0.1 had another name, and Tampermonkey leaves it installed next to this one.
  // Its button falls right on top of ours and sends data without the status of each stop.
  function dropOldButtons() {
    for (const b of document.querySelectorAll('body > button')) {
      if (b !== button && /POI Analyzer$/.test(b.textContent)) b.remove();
    }
  }

  function renderButton(on) {
    if (on && !button) {
      button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'POI Analyzer';
      button.title = VERSION;
      button.style.cssText =
        'position:fixed;left:12px;top:45%;z-index:99999;padding:12px 18px;' +
        'border:0;border-radius:10px;background:#ffc145;color:#14342f;font:600 15px system-ui;' +
        'box-shadow:0 4px 16px #0006;cursor:pointer';
      button.addEventListener('click', () => {
        leave(false);
        if (location.pathname !== PAGE) location.assign(PAGE);
      });
      document.body.append(button);
    }
    if (button) button.style.display = on ? '' : 'none';
  }

  let queued = false;
  function start() {
    // Dialogs and page changes inside Wayfarer happen without reloading.
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        dropOldButtons();
        sync();
      }, 150);
    }).observe(document.body, { childList: true, subtree: true });
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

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
    // The app shows it itself when it is right here.
    const say = e.source === frame?.contentWindow ? () => {} : toast;
    const notes = [];
    try {
      const attested = await saveDraft({ title, lat: draft.lat, lng: draft.lng }, user, notes);
      say(spanish ? `Borrador guardado: ${title}. Ya puedes volver a POI Analyzer.` : `Draft saved: ${title}. You can go back to POI Analyzer.`);
      reply('draft-result', 'ok', { attested });
    } catch (err) {
      console.warn('POI Analyzer could not save the draft', err);
      const detail = [err.detail ?? String(err), ...notes].join(' · ');
      say(`${spanish ? 'No se ha guardado el borrador' : 'The draft was not saved'}: ${detail} (${VERSION})`);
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
