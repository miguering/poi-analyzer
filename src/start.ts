import type { Start } from './map';
import type { LatLng } from './s2';

const KEY = 'poi-analyzer.vista';

function savedView(): Start | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { lat: number; lng: number; zoom: number } | null;
    return v && [v.lat, v.lng, v.zoom].every(Number.isFinite) ? { center: [v.lng, v.lat], zoom: v.zoom } : undefined;
  } catch {
    return undefined;
  }
}

const saved = savedView();
/** Sin posición en la dirección ni vista guardada, no se sabe dónde está. */
export const firstVisit = !saved && !/\bmapa=/.test(location.hash);

/** La última vista; si no hay, los POIs ya cargados; y si tampoco, el mapa de lejos en su franja horaria. */
export function startView(pois: Iterable<LatLng>): Start {
  if (saved) return saved;
  for (const p of pois) return { center: [p.lng, p.lat], zoom: 15 };
  return { center: [-new Date().getTimezoneOffset() / 4, 35], zoom: 3 };
}

export function saveView(map: { getCenter(): LatLng; getZoom(): number }): void {
  const { lat, lng } = map.getCenter();
  try {
    localStorage.setItem(KEY, JSON.stringify({ lat, lng, zoom: map.getZoom() }));
  } catch {
    /* modo privado: la próxima vez se empieza de lejos */
  }
}
