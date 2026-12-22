import { parseCapture, type Capture } from './importer';

const WAYFARER = 'https://wayfarer.scopely.com';

/**
 * Recibe los POIs del script que corre en la pestaña de Wayfarer del usuario.
 * Solo acepta mensajes de ese origen, y nunca viajan cookies ni credenciales.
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
    if (/^#recibir\b/.test(location.hash)) window.opener?.postMessage({ type: 'poi-analyzer:ready' }, WAYFARER);
  };
  window.addEventListener('hashchange', ready);
  ready();
}
