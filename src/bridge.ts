import { parseCapture, type Capture } from './importer';
import { embedded, WAYFARER } from './storage';


/**
 * Receives the POIs from the script running in the user's Wayfarer tab, this one or another.
 * Only accepts messages from that origin, and no cookies or credentials ever travel.
 */
export function listenForCapture(onCapture: (c: Capture, live: boolean) => void): void {
  window.addEventListener('message', (e) => {
    if (e.origin !== WAYFARER || e.data?.type !== 'poi-analyzer:pois') return;
    const capture = parseCapture(e.data.capture);
    if (!capture) return;
    onCapture(capture, e.data.live === true);
    (e.source as Window | null)?.postMessage({ type: 'poi-analyzer:ok' }, WAYFARER);
  });
  const ready = () => {
    if (embedded) return window.parent.postMessage({ type: 'poi-analyzer:ready' }, WAYFARER);
    if (/^#(receive|recibir)\b/.test(location.hash)) window.opener?.postMessage({ type: 'poi-analyzer:ready' }, WAYFARER);
  };
  window.addEventListener('hashchange', ready);
  ready();
}
