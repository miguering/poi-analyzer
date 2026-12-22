// ==UserScript==
// @name         POI Analyzer para Wayfarer
// @namespace    poi-analyzer
// @version      0.8.0
// @description  Lets POI Analyzer load the Wayspots of the area you are looking at with your Wayfarer session, and saves the candidates you choose as drafts.
// @description:es Permite que POI Analyzer cargue con tu sesión de Wayfarer los Wayspots de la zona que miras y guarda como borrador los candidatos que elijas.
// @match        https://miguering.github.io/poi-analyzer/*
// @match        https://wayfarer.scopely.com/*
// @connect      wayfarer.scopely.com
// @updateURL    https://miguering.github.io/poi-analyzer/wayfarer.user.js
// @downloadURL  https://miguering.github.io/poi-analyzer/wayfarer.user.js
// @run-at       document-start
// @inject-into  content
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// ==/UserScript==

/*
 * POIs: when the app asks for an area, the script asks Wayfarer for it, just as its map does.
 * The browser adds your session by itself: the script never sees it, and it never leaves here.
 * If the browser does not add it, the same is done from a Wayfarer tab that the app opens.
 * Drafts: it saves one each time you ask for it in POI Analyzer. That takes two requests to
 * Wayfarer with your session, and reading the XSRF-TOKEN cookie, only ever returned to Wayfarer.
 * It never submits a nomination: that is up to you.
 * Browsers without scripts, such as Chrome on Android, can load this same file from a bookmark that
 * the user runs on the Wayfarer page. It then saves the one draft that the app put in the address.
 * On the Wayfarer site it does nothing in tabs that were not opened from POI Analyzer, so the
 * site and any other script you use there stay as they are.
 * Warning: the Scopely terms forbid extracting its content and automating its site.
 * Your account could be suspended. Use it at your own risk.
 *
 * Do not change @name: Tampermonkey would install a second copy next to the old one.
 */
(() => {
  'use strict';
  const VERSION = '0.8.0';
  const APP = 'https://miguering.github.io/poi-analyzer/';
  const APP_ORIGIN = new URL(APP).origin;
  const MARK = 'poi-analyzer.tab';

  /** What both sides need to ask Wayfarer for an area and to understand its answer. */
  function mapTools() {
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


    /** Address of an area, or nothing if it is not a small box. */
    function addressOf(box) {
      const { south, west, north, east } = box ?? {};
      const fine = [south, west, north, east].every(Number.isFinite) && north > south && east > west;
      if (!fine || north - south > 0.06 || east - west > 0.2 || Math.abs(south) > 85 || Math.abs(north) > 85) return undefined;
      return `https://wayfarer.scopely.com/api/v1/vault/mapview/gcs?ne=(${north},${east})&sw=(${south},${west})&cellLevel=14`;
    }

    /** `state` is ok, login, limit (Wayfarer wants no more for now) or failed. */
    function understand(status, text, url) {
      if (status === 401 || /\/login\b/.test(url || '')) return { state: 'login' };
      if (status === 403 || status === 429) return { state: 'limit', detail: `HTTP ${status}` };
      let answer;
      try {
        answer = JSON.parse(text);
      } catch {
        return { state: status === 200 ? 'login' : 'failed', detail: `HTTP ${status}` };
      }
      if (answer?.captcha) return { state: 'limit', detail: 'captcha' };
      const { data, cellsQueried, cellsLoaded } = answer?.result ?? {};
      if (status !== 200 || !Array.isArray(data)) return { state: 'failed', detail: `HTTP ${status} ${answer?.code ?? ''}`.trim() };
      const pois = data
        .flatMap((c) => c.pois || [])
        .filter((p) => p.poiId && Number.isFinite(p.latE6) && Number.isFinite(p.lngE6))
        .map((p) => ({
          id: p.poiId,
          title: p.title || 'Unnamed',
          lat: p.latE6 / 1e6,
          lng: p.lngE6 / 1e6,
          type: typeOf(inGame(p.gmo)),
          game: inGame(p.gmo).map((g) => `${g.entity} ${g.status}`.trim()).join(', '),
        }));
      // Wayfarer says when it could not load all the cells it was asked for.
      return { state: 'ok', pois, whole: !(cellsLoaded < cellsQueried) };
    }
    return { addressOf, understand };
  }

  // ---------- In POI Analyzer ----------

  function inApp() {
    const { addressOf, understand } = mapTools();
    const ask = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : typeof GM === 'object' ? GM.xmlHttpRequest?.bind(GM) : undefined;
    const tell = (message) => window.postMessage({ ...message, script: VERSION }, APP_ORIGIN);
    const get = (url) =>
      new Promise((done) => {
        const lost = (why) => () => done({ state: 'failed', detail: why });
        const running = ask({
          method: 'GET',
          url,
          headers: { Accept: 'application/json' },
          timeout: 20000,
          onload: (r) => done(understand(r.status, r.responseText, r.finalUrl || r.responseURL)),
          onerror: lost('network error'),
          ontimeout: lost('timeout'),
        });
        running?.catch?.(lost('network error'));
      });
    // One at a time and with a pause, whatever the page asks for.
    let last = Promise.resolve();
    window.addEventListener('message', (e) => {
      if (e.origin !== APP_ORIGIN) return;
      if (e.data?.type === 'poi-analyzer:hello') tell({ type: 'poi-analyzer:here' });
      if (e.data?.type !== 'poi-analyzer:get') return;
      const { request, box } = e.data;
      last = last.then(async () => {
        const url = ask && addressOf(box);
        const answer = url ? await get(url) : { state: 'failed', detail: ask ? 'area' : 'no permission' };
        tell({ type: 'poi-analyzer:got', request, box, ...answer });
        await new Promise((r) => setTimeout(r, 600));
      });
    });
    tell({ type: 'poi-analyzer:here' });
  }

  // ---------- In Wayfarer, only in the tabs that the app opens ----------

  /** Runs as part of the page: from outside it, the location cannot be handed over. */
  function inWayfarer(VERSION, APP_ORIGIN, MARK, tools, byBookmark) {
    'use strict';
    const spanish = /^(es|ca|gl|eu)/i.test(navigator.language);
    const hash = new URLSearchParams(location.hash.slice(1));
    let tab;
    if (byBookmark) {
      // Nothing is remembered: every draft needs its own run of the bookmark.
      if (window.poiAnalyzerSave) return window.poiAnalyzerSave();
      tab = { mode: 'bookmark' };
    } else if (hash.has('poi-analyzer')) {
      tab = { mode: hash.get('poi-analyzer'), areas: hash.get('areas') ?? '' };
      history.replaceState(history.state, '', location.pathname + location.search);
      sessionStorage.setItem(MARK, JSON.stringify(tab));
    } else {
      // A tab opened by Wayfarer itself starts with a copy of this storage, but it is not ours.
      let copied = false;
      try {
        copied = !!window.opener && window.opener.location.origin === location.origin;
      } catch {
        /* opened by another site: the app */
      }
      if (copied) return sessionStorage.removeItem(MARK);
      tab = JSON.parse(sessionStorage.getItem(MARK));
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
        res = await fetch(path, {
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

    let shown;
    function toast(text) {
      shown?.remove();
      const box = document.createElement('div');
      box.setAttribute('role', 'status');
      box.textContent = text;
      box.style.cssText =
        'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:99999;padding:12px 18px;max-width:90vw;' +
        'border-radius:10px;background:#14342f;color:#fff;font:600 15px system-ui;box-shadow:0 4px 16px #0006';
      document.body.append(box);
      shown = box;
      setTimeout(() => box.remove(), 8000);
    }

    // Only the app may ask for them: any other site that opens Wayfarer is ignored.
    window.addEventListener('message', async (e) => {
      if (e.origin !== APP_ORIGIN || e.source !== window.opener || e.data?.type !== 'poi-analyzer:draft') return;
      void take(e.data);
    });

    /** Saves one draft and tells the app and the user how it went. Resolves to whether it was saved. */
    async function take({ request, draft, user }) {
      const reply = (type, result, more) =>
        window.opener?.postMessage({ type: `poi-analyzer:${type}`, request, result, script: VERSION, ...more }, APP_ORIGIN);
      const title = typeof draft?.title === 'string' ? draft.title.trim() : '';
      if (!title || !isPlace(draft)) return reply('draft-result', 'failed');
      if (saving) return reply('draft-result', 'busy');
      saving = true;
      reply('draft-taken');
      const notes = [];
      try {
        const attested = await saveDraft({ title, lat: draft.lat, lng: draft.lng }, user, notes);
        toast(spanish ? `Borrador guardado: ${title}. Ya puedes volver a POI Analyzer.` : `Draft saved: ${title}. You can go back to POI Analyzer.`);
        reply('draft-result', 'ok', { attested });
        return true;
      } catch (err) {
        console.warn('POI Analyzer could not save the draft', err);
        const detail = [err.detail ?? String(err), ...notes].join(' · ');
        const login = err.code === 'login' ? (spanish ? ' Inicia sesión en Wayfarer y repite.' : ' Sign in to Wayfarer and try again.') : '';
        toast(`${spanish ? 'No se ha guardado el borrador.' : 'The draft was not saved.'}${login} ${detail} (${VERSION})`);
        reply('draft-result', err.detail ? err.code : 'failed', { detail });
      } finally {
        saving = false;
      }
    }

    // ---------- Run from a bookmark ----------

    if (byBookmark) {
      window.poiAnalyzerSave = async () => {
        if (saving) return;
        const wanted = new URLSearchParams(location.hash.slice(1));
        if (wanted.get('poi-analyzer') === 'saved') return toast(spanish ? 'Este borrador ya está guardado.' : 'This draft is already saved.');
        if (wanted.get('poi-analyzer') !== 'draft' || !wanted.has('title')) {
          return toast(spanish ? 'Abre Wayfarer desde el botón «Enviar a Wayfarer» de POI Analyzer.' : 'Open Wayfarer from the “Send to Wayfarer” button in POI Analyzer.');
        }
        toast(spanish ? 'Guardando el borrador…' : 'Saving the draft…');
        const draft = { title: wanted.get('title'), lat: Number(wanted.get('lat')), lng: Number(wanted.get('lng')) };
        // If it fails, the address stays as it is and it can be tried again. If not, it must not be saved twice.
        if (await take({ request: wanted.get('request'), draft })) {
          history.replaceState(history.state, '', `${location.pathname}${location.search}#poi-analyzer=saved`);
        }
      };
      return void window.poiAnalyzerSave();
    }

    const ready = () => window.opener?.postMessage({ type: 'poi-analyzer:wayfarer-ready', script: VERSION }, APP_ORIGIN);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
    else ready();
    void warmLocation();

    // ---------- POIs, when the browser does not add the session to what the app asks for ----------

    async function loadAreas() {
      const boxes = tab.areas.split(';').slice(0, 12).map((s) => {
        const [south, west, north, east] = s.split(',').map(Number);
        return { south, west, north, east };
      });
      const bar = note(spanish ? 'Cargando los POIs para POI Analyzer…' : 'Loading the POIs for POI Analyzer…');
      for (const box of boxes) {
        const url = tools.addressOf(box);
        if (!url) continue;
        const answer = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) }).then(
          async (r) => tools.understand(r.status, await r.text(), r.url),
          (e) => ({ state: 'failed', detail: e.name }),
        );
        window.opener?.postMessage({ type: 'poi-analyzer:got', box, byTab: true, script: VERSION, ...answer }, APP_ORIGIN);
        if (answer.state === 'login') {
          bar.textContent = spanish ? 'Inicia sesión en Wayfarer y vuelve a POI Analyzer.' : 'Sign in to Wayfarer and go back to POI Analyzer.';
          return;
        }
        if (answer.state !== 'ok') {
          bar.textContent = `${spanish ? 'Wayfarer no ha dado los POIs' : 'Wayfarer did not give the POIs'}: ${answer.detail}`;
          return;
        }
        await new Promise((r) => setTimeout(r, 600));
      }
      sessionStorage.removeItem(MARK);
      bar.textContent = spanish ? 'POIs cargados. Ya puedes volver a POI Analyzer.' : 'POIs loaded. You can go back to POI Analyzer.';
      if (window.opener) window.close();
    }
    function note(text) {
      const bar = document.createElement('div');
      bar.setAttribute('role', 'status');
      bar.textContent = text;
      bar.style.cssText =
        'position:fixed;left:8px;right:8px;bottom:8px;margin:auto;width:fit-content;z-index:99999;padding:12px 16px;border-radius:12px;' +
        'background:#14342f;color:#fff;font:600 15px/1.35 system-ui;box-shadow:0 4px 16px #0006';
      document.body.append(bar);
      return bar;
    }
    if (tab.mode === 'load') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void loadAreas());
      else void loadAreas();
    }
  }

  // Only a bookmark loads this file by its address: extensions run its text.
  if (document.currentScript?.src?.startsWith(APP)) {
    if (location.origin === 'https://wayfarer.scopely.com') inWayfarer(VERSION, APP_ORIGIN, MARK, mapTools(), true);
    return;
  }
  if (location.origin === APP_ORIGIN) return inApp();
  try {
    if (!/[#&]poi-analyzer=(draft|load)\b/.test(location.hash) && !sessionStorage.getItem(MARK)) return;
  } catch {
    return; // blocked storage: there is no telling whose tab it is
  }
  const code = document.createElement('script');
  code.textContent = `(${inWayfarer})(${JSON.stringify(VERSION)}, ${JSON.stringify(APP_ORIGIN)}, ${JSON.stringify(MARK)}, (${mapTools})());`;
  const inject = () => {
    (document.head ?? document.documentElement).append(code);
    code.remove();
  };
  if (document.documentElement) return inject();
  // Some browsers run the script before the page has its first element.
  const watch = new MutationObserver(() => {
    if (!document.documentElement) return;
    watch.disconnect();
    inject();
  });
  watch.observe(document, { childList: true });
})();
