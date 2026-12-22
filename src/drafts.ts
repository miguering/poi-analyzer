import { locate, locationProblem, recentLocation } from './location';
import type { Stop } from './route';
import type { LatLng } from './s2';
import { embedded, WAYFARER } from './storage';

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
  private tab: Window | null = embedded ? window.parent : null;
  private wanted: Wanted | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private script = '';

  constructor(private readonly onResult: (id: string, outcome: DraftOutcome) => void) {
    window.addEventListener('message', (e) => {
      if (e.origin !== WAYFARER) return;
      const { type, request, result, detail, attested, script } = e.data ?? {};
      if (typeof script === 'string') this.script = script;
      if (type === 'poi-analyzer:wayfarer-ready') {
        this.tab = e.source as Window;
        this.post();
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
    if (this.wanted) return this.onResult(stop.id, { result: 'busy', detail: '' });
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
    this.tab = window.open(`${WAYFARER}/submit`, 'poi-analyzer-wayfarer');
    if (!this.tab) this.finish('blocked');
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
    if (result === 'silent' && !embedded) this.tab = null;
    if (!w) return;
    const parts = [result, detail, !w.user && locationProblem(), `script ${this.script || '?'}`];
    this.onResult(w.stop.id, { result, attested, detail: parts.filter(Boolean).join(' · ') });
  }
}
