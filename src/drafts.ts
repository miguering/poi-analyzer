import { locate, locationProblem, recentLocation } from './location';
import type { Stop } from './route';
import type { LatLng } from './s2';

const WAYFARER = 'https://wayfarer.scopely.com';
/** Loading Wayfarer and getting its script to answer. */
const REPLY_MS = 30_000;
/** Once the script has accepted it: location plus two requests with their own limits. */
const SAVE_MS = 50_000;

export type DraftResult = 'ok' | 'silent' | 'busy' | 'blocked' | 'location' | 'login' | 'captcha' | 'failed';
export interface DraftOutcome {
  result: DraftResult;
  /** Technical reason, so that a screenshot is enough to find the fault. */
  detail: string;
  /** Whether Wayfarer recorded that you were near. Undefined if it did not say. */
  attested?: boolean;
}

/** The user's drafts page, with what the bookmark has to save. */
export const bookmarkUrl = ({ title, lat, lng }: Stop, request: string) =>
  `${WAYFARER}/submit?tab=drafts#${new URLSearchParams({ 'poi-analyzer': 'draft', request, title, lat: String(lat), lng: String(lng) })}`;

/**
 * What the user saves as a bookmark. Phones cut long addresses, so it only loads the script from
 * the app, and only on Wayfarer.
 */
export const bookmarkCode = (app: string) =>
  `javascript:(()=>{if(location.host!='wayfarer.scopely.com')return alert('Wayfarer?');const s=document.createElement('script');s.charset='utf-8';s.src='${app}wayfarer.user.js?'+Date.now();s.onerror=()=>alert('POI Analyzer: error');document.head.append(s)})()`;

interface Wanted {
  request: string;
  stop: Stop;
  user?: LatLng;
  /** False while this tab is still looking for the location. */
  ready: boolean;
  taken: boolean;
}

/**
 * Asks the script in the Wayfarer tab to save a draft. One at a time and always
 * after a click by the user. No credentials ever reach this side.
 */
export class Drafter {
  private tab: Window | null = null;
  private wanted: Wanted | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private script = '';
  /** Places opened in Wayfarer for the bookmark, by request. */
  private readonly opened = new Map<string, Stop>();

  constructor(private readonly onResult: (stop: Stop, outcome: DraftOutcome) => void) {
    window.addEventListener('message', (e) => {
      if (e.origin !== WAYFARER) return;
      const { type, request, result, detail, attested, script } = e.data ?? {};
      if (typeof script === 'string') this.script = script;
      if (type === 'poi-analyzer:wayfarer-ready') {
        this.tab = e.source as Window;
        this.post();
      }
      const opened = this.opened.get(request);
      if (opened && type === 'poi-analyzer:draft-result') {
        // After a failure it can be tried again from that tab.
        if (result === 'ok') this.opened.delete(request);
        this.onResult(opened, { result, attested: typeof attested === 'boolean' ? attested : undefined, detail: [result, detail, `script ${this.script}`].filter(Boolean).join(' · ') });
        return;
      }
      if (!this.wanted || request !== this.wanted.request) return;
      if (type === 'poi-analyzer:draft-taken') {
        this.wanted.taken = true;
        this.limit(SAVE_MS);
      }
      if (type === 'poi-analyzer:draft-result') {
        this.finish(result as DraftResult, typeof detail === 'string' ? detail : '', typeof attested === 'boolean' ? attested : undefined);
      }
    });
  }

  /** Id of the place whose draft is being saved. */
  get saving(): string | undefined {
    return this.wanted?.stop.id;
  }

  async create(stop: Stop): Promise<void> {
    if (this.wanted) return this.onResult(stop, { result: 'busy', detail: '' });
    const wanted: Wanted = { request: `${Date.now()}-${stop.id}`, stop, user: recentLocation(), ready: true, taken: false };
    this.wanted = wanted;
    this.limit(REPLY_MS);
    if (this.tab && !this.tab.closed) {
      // The Wayfarer tab is hidden, and the browser gives no location there: it is taken in this one.
      if (!wanted.user) {
        wanted.ready = false;
        wanted.user = await locate();
        wanted.ready = true;
      }
      if (this.wanted === wanted) this.post();
      return;
    }
    // No awaiting before opening, or the browser would treat it as a pop-up.
    this.tab = window.open(`${WAYFARER}/submit#poi-analyzer=draft`, 'poi-analyzer-wayfarer');
    if (!this.tab) this.finish('blocked');
  }

  /**
   * For browsers without scripts: opens Wayfarer with the draft in the address, after the hash, which
   * never reaches a server. Nothing is saved until the user runs the bookmark on that page.
   */
  openForBookmark(stop: Stop): boolean {
    const request = `${Date.now()}-${stop.id}`;
    const tab = window.open(bookmarkUrl(stop, request), '_blank');
    if (tab) this.opened.set(request, stop);
    return !!tab;
  }

  private limit(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => (this.wanted?.taken ? this.finish('failed', 'timeout') : this.finish('silent')), ms);
  }

  private post(): void {
    const w = this.wanted;
    if (!w || !w.ready || w.taken) return;
    const { title, lat, lng } = w.stop;
    this.tab?.postMessage({ type: 'poi-analyzer:draft', request: w.request, draft: { title, lat, lng }, user: w.user }, WAYFARER);
  }

  private finish(result: DraftResult, detail = '', attested?: boolean): void {
    const w = this.wanted;
    clearTimeout(this.timer);
    this.wanted = undefined;
    // No answer: that tab may no longer have the script, so next time it is opened again.
    if (result === 'silent') this.tab = null;
    if (!w) return;
    const parts = [result, detail, !w.user && locationProblem(), `script ${this.script || '?'}`];
    this.onResult(w.stop, { result, attested, detail: parts.filter(Boolean).join(' · ') });
  }
}
