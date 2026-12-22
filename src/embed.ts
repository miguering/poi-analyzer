import { parseFile } from './importer';
import type { Bounds, LatLng } from './s2';
import type { Snapshot } from './store';
import { WAYFARER } from './storage';

/** From this zoom on, the area on screen fits in what Wayfarer loads in one go. */
const FOLLOW_ZOOM = 14;
/** Long enough without an answer to say so. */
const SLOW_MS = 12_000;

const inside = (a: Bounds, b: Bounds) => a.south >= b.south && a.north <= b.north && a.west >= b.west && a.east <= b.east;

/**
 * Keeps the Wayfarer map underneath on the area the user is looking at. That map is the one that
 * asks for the POIs, as it does when moved by hand; nothing is requested from here, and it
 * only moves when the view leaves what it has already loaded.
 */
export class WayfarerMap {
  private readonly seen: Bounds[] = [];
  private askedAt = 0;
  private view: Bounds | undefined;

  constructor(private readonly onChange: () => void) {}

  follow(view: Bounds, zoom: number): void {
    this.view = view;
    if (zoom < FOLLOW_ZOOM || this.loaded) return;
    this.askedAt = Date.now();
    const at: LatLng = { lat: (view.south + view.north) / 2, lng: (view.west + view.east) / 2 };
    window.parent.postMessage({ type: 'poi-analyzer:look', at }, WAYFARER);
    setTimeout(this.onChange, SLOW_MS + 100);
  }
  received(views: Bounds[]): void {
    this.seen.push(...views);
    if (views.length) this.askedAt = 0;
  }
  get loaded(): boolean {
    return !!this.view && this.seen.some((b) => inside(this.view!, b));
  }
  get slow(): boolean {
    return this.askedAt > 0 && Date.now() - this.askedAt > SLOW_MS;
  }
  /** Puts the app away and leaves the Wayfarer site as it is. */
  leave(): void {
    window.parent.postMessage({ type: 'poi-analyzer:leave' }, WAYFARER);
  }
}

/** Data from the app's own tab, which the script brings over the first time it is opened from there. */
export function listenForMove(onData: (data: Snapshot) => void): void {
  window.addEventListener('message', (e) => {
    if (e.origin !== WAYFARER || e.source !== window.parent || e.data?.type !== 'poi-analyzer:merge') return;
    onData(parseFile(JSON.stringify(e.data.snapshot ?? {})));
  });
}
/** The other end: the app's tab hands its data to the Wayfarer tab it has opened. */
export function offerData(snapshot: () => Snapshot): void {
  window.addEventListener('message', (e) => {
    if (e.origin !== WAYFARER || e.data?.type !== 'poi-analyzer:pull') return;
    (e.source as Window | null)?.postMessage({ type: 'poi-analyzer:snapshot', snapshot: snapshot() }, WAYFARER);
  });
}
