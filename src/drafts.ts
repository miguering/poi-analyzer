import type { Stop } from './route';
import type { LatLng } from './s2';

const WAYFARER = 'https://wayfarer.scopely.com';
const WAIT_MS = 30_000;

export type DraftResult = 'ok' | 'silent' | 'busy' | 'blocked' | 'location' | 'login' | 'captcha' | 'failed';

/**
 * Asks the script in the Wayfarer tab to save a draft. One at a time and always
 * after a click by the user. No credentials ever reach this side.
 */
export class Drafter {
  private tab: Window | null = null;
  private wanted: { request: string; stop: Stop; user?: LatLng; taken: boolean } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onResult: (id: string, result: DraftResult) => void) {
    window.addEventListener('message', (e) => {
      if (e.origin !== WAYFARER) return;
      if (e.data?.type === 'poi-analyzer:wayfarer-ready') {
        this.tab = e.source as Window;
        this.post();
      }
      if (e.data?.type === 'poi-analyzer:draft-taken' && e.data.request === this.wanted?.request) {
        this.wanted!.taken = true;
      }
      if (e.data?.type === 'poi-analyzer:draft-result' && e.data.request === this.wanted?.request) {
        this.finish(e.data.result as DraftResult);
      }
    });
  }

  /** Id of the place whose draft is being saved. */
  get saving(): string | undefined {
    return this.wanted?.stop.id;
  }

  async create(stop: Stop, locate: () => Promise<LatLng | undefined>): Promise<void> {
    if (this.wanted) return this.onResult(stop.id, 'busy');
    this.wanted = { request: `${Date.now()}-${stop.id}`, stop, taken: false };
    this.timer = setTimeout(() => this.finish('silent'), WAIT_MS);
    if (this.tab && !this.tab.closed) {
      // The Wayfarer tab is hidden, and the browser gives no location there: it is taken in this one.
      this.wanted.user = await locate();
      this.post();
      return;
    }
    // No awaiting before opening, or the browser would treat it as a pop-up.
    this.tab = window.open(`${WAYFARER}/submit`, 'poi-analyzer-wayfarer');
    if (!this.tab) this.finish('blocked');
  }

  private post(): void {
    const w = this.wanted;
    if (!w || w.taken) return;
    const { title, lat, lng } = w.stop;
    this.tab?.postMessage({ type: 'poi-analyzer:draft', request: w.request, draft: { title, lat, lng }, user: w.user }, WAYFARER);
  }

  private finish(result: DraftResult): void {
    const id = this.wanted?.stop.id;
    clearTimeout(this.timer);
    this.wanted = undefined;
    // No answer: that tab may no longer have the script, so next time it is opened again.
    if (result === 'silent') this.tab = null;
    if (id) this.onResult(id, result);
  }
}
