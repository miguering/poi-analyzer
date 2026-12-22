import type { Start } from './map';
import type { LatLng } from './s2';
import { storage } from './storage';

const KEY = 'poi-analyzer.view';

function savedView(): Start | undefined {
  try {
    const v = JSON.parse(storage.getItem(KEY) ?? 'null') as { lat: number; lng: number; zoom: number } | null;
    return v && [v.lat, v.lng, v.zoom].every(Number.isFinite) ? { center: [v.lng, v.lat], zoom: v.zoom } : undefined;
  } catch {
    return undefined;
  }
}

const saved = savedView();
/** Without a position in the URL or a saved view, there is no telling where the user is. */
export const firstVisit = !saved && !/\bmap=/.test(location.hash);

/** The last view; failing that, the POIs already loaded; failing that, the map from afar at their time zone. */
export function startView(pois: Iterable<LatLng>): Start {
  if (saved) return saved;
  for (const p of pois) return { center: [p.lng, p.lat], zoom: 15 };
  return { center: [-new Date().getTimezoneOffset() / 4, 35], zoom: 3 };
}

export function saveView(map: { getCenter(): LatLng; getZoom(): number }): void {
  const { lat, lng } = map.getCenter();
  try {
    storage.setItem(KEY, JSON.stringify({ lat, lng, zoom: map.getZoom() }));
  } catch {
    /* private mode: next time it starts from afar */
  }
}
