import {
  GeolocateControl,
  Map as MapLibre,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type LngLatLike,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Candidate, CellSummary } from './analysis';
import { t } from './i18n';
import { isDark, KEYS, type Settings } from './settings';
import { cellCenter, cellRing, parseKey, type Bounds, type LatLng } from './s2';
import { isOwn, type Stop } from './route';
import type { Mark, Poi, PoiType } from './store';

setWorkerUrl(new URL(workerUrl, location.href).href);

const OPENFREEMAP = 'https://tiles.openfreemap.org';
const GLYPHS = `${OPENFREEMAP}/fonts/{fontstack}/{range}.pbf`;
const raster = (tiles: string[], attribution: string, maxzoom: number, tileSize = 256): StyleSpecification => ({
  version: 8,
  glyphs: GLYPHS,
  sources: { base: { type: 'raster', tiles, tileSize, maxzoom, attribution } },
  layers: [{ id: 'base', type: 'raster', source: 'base' }],
});
const OSM_CREDIT = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

/** Esri asks for its name to appear next to those of the imagery providers. */
const creditEsri = (sources: StyleSpecification['sources']) =>
  Object.fromEntries(
    Object.entries(sources).map(([id, source]) => {
      const credit = 'attribution' in source && source.attribution ? ` | ${source.attribution}` : '';
      return [id, { ...source, attribution: `Powered by <a href="https://www.esri.com">Esri</a>${credit}` }];
    }),
  ) as StyleSpecification['sources'];

/** `lines` tells whether cells and labels must be light to be readable on top. */
function basemapStyle(s: Settings): { style: string | StyleSpecification; lines: 'light' | 'dark' } {
  const id = s.basemap === 'auto' ? (isDark(s.theme) ? 'dark' : 'light') : s.basemap;
  switch (id) {
    case 'dark':
      return { style: `${OPENFREEMAP}/styles/fiord`, lines: 'light' };
    case 'color':
      return { style: `${OPENFREEMAP}/styles/liberty`, lines: 'dark' };
    case 'osm':
      return { style: raster(['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], OSM_CREDIT, 19), lines: 'dark' };
    case 'voyager': {
      const key = encodeURIComponent(KEYS.carto);
      const tiles = ['a', 'b', 'c', 'd'].map(
        (h) => `https://${h}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png?key=${key}`,
      );
      return { style: raster(tiles, `${OSM_CREDIT} © <a href="https://carto.com/attributions">CARTO</a>`, 20), lines: 'dark' };
    }
    case 'satellite':
      return {
        style: `https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/arcgis/imagery/standard?token=${encodeURIComponent(KEYS.esri)}`,
        lines: 'light',
      };
    case 'pnoa': {
      const tiles = [
        'https://www.ign.es/wmts/pnoa-ma?service=WMTS&request=GetTile&version=1.0.0&layer=OI.OrthoimageCoverage' +
          '&style=default&format=image/jpeg&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}',
      ];
      return { style: raster(tiles, 'PNOA © <a href="https://www.ign.es">IGN España</a>', 19), lines: 'light' };
    }
    default:
      return { style: `${OPENFREEMAP}/styles/positron`, lines: 'dark' };
  }
}

const SOURCES = ['l14', 'l14-label', 'l17', 'range', 'candidates', 'pois', 'route', 'selected'] as const;
type SourceId = (typeof SOURCES)[number];
type Data = GeoJSON.FeatureCollection;

const collection = (features: GeoJSON.Feature[]): Data => ({ type: 'FeatureCollection', features });
const point = (p: LatLng, properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
  properties,
});
const polygon = (key: string, properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [cellRing(parseKey(key))] },
  properties,
});

/** Colour of the cells that are close to another gym. */
const HEAT: ExpressionSpecification = ['match', ['get', 'heat'], 2, '#d9544d', '#f0a81c'];
const poiSize = (k: number): ExpressionSpecification => ['match', ['get', 'type'], 'gym', k * 1.15, 'stop', k, 'powerspot', k * 0.75, k * 0.55];

const stroke = (low: number): ExpressionSpecification => ['case', ['!=', ['get', 'mark'], ''], 3.5, ['==', ['get', 'level'], 'low'], low, 1.2];
const opacity = (low: number): ExpressionSpecification => [
  'case',
  ['any', ['get', 'blocked'], ['==', ['get', 'mark'], 'discarded']],
  0.35,
  ['==', ['get', 'level'], 'low'],
  low,
  1,
];

/** Places put by the user, unlike those of OpenStreetMap. */
const OWN_COLOR = '#7a3fd0';
/** Height of the middle of what is seen of the map: on a phone the sheet covers the bottom. */
const PIN_Y = () => (matchMedia('(max-width: 760px)').matches ? 0.3 : 0.5);

export const POI_COLORS: Record<PoiType, string> = { stop: '#1677d2', gym: '#d63b2f', powerspot: '#b02a9c', wayspot: '#6b7780' };

/** Existing POIs are diamonds and candidates are circles: told apart without relying on colour. */
function diamond(color: string): ImageData {
  const size = 88;
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const g = canvas.getContext('2d')!;
  g.translate(size / 2, size / 2);
  g.rotate(Math.PI / 4);
  // Dark edge outside the white one: it stands out on a light map as much as on satellite.
  for (const [fill, r] of [['#0c1f1c', 30], ['#fff', 27], [color, 20]] as const) {
    g.fillStyle = fill;
    g.fillRect(-r, -r, 2 * r, 2 * r);
  }
  return g.getImageData(0, 0, size, size);
}

export type Hit = { kind: 'candidate' | 'poi' | 'stop'; id: string } | { kind: 'point'; at: LatLng };

export interface Start {
  center: LngLatLike;
  zoom: number;
}

export class MapView {
  readonly map: MapLibre;
  private readonly data = new Map<SourceId, Data>(SOURCES.map((s) => [s, collection([])]));
  private lines: 'light' | 'dark' = 'dark';
  /** The current basemap depends on a key that may fail. */
  private keyed = false;
  private placing: { to: (at: LatLng) => void; end: () => void } | undefined;

  constructor(settings: Settings, start: Start, onMove: () => void, onHit: (hit: Hit, at: LatLng) => void, onBasemapDenied: () => void) {
    this.map = new MapLibre({
      container: 'map',
      ...start,
      hash: 'map',
      maxZoom: 20,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true, customAttribution: t('Candidates © OpenStreetMap contributors') },
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(
      new GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }),
      'bottom-right',
    );
    // Fingers pinch: the buttons and the scale would only take up room on a phone.
    if (matchMedia('(pointer: fine)').matches) {
      this.map.addControl(new NavigationControl({ showCompass: false }), 'bottom-right');
      this.map.addControl(new ScaleControl(), 'bottom-right');
    }
    // The credits fold into their button after a few seconds, as OpenStreetMap allows.
    setTimeout(() => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 6000);
    this.map.on('style.load', () => this.addLayers());
    this.map.on('moveend', onMove);
    // Key expired, out of quota or used from another domain: back to the normal map.
    this.map.on('error', ({ error }) => {
      const { status, url } = error as Error & { status?: number; url?: string };
      if (this.keyed && status && [401, 403, 429].includes(status) && /arcgis\.com|cartocdn\.com/.test(url ?? '')) {
        this.keyed = false;
        onBasemapDenied();
      }
    });
    this.setBasemap(settings);
    this.map.on('click', (e) => {
      const r = matchMedia('(pointer: coarse)').matches ? 16 : 7;
      const layers = ['pois', 'candidates', 'route'].filter((l) => this.map.getLayer(l));
      const found = this.map.queryRenderedFeatures(
        [
          [e.point.x - r, e.point.y - r],
          [e.point.x + r, e.point.y + r],
        ],
        { layers },
      );
      let best: { d: number; hit: Hit } | undefined;
      for (const f of found) {
        const p = this.map.project((f.geometry as GeoJSON.Point).coordinates as [number, number]);
        const d = Math.hypot(p.x - e.point.x, p.y - e.point.y);
        const kind = f.layer.id === 'pois' ? 'poi' : f.layer.id === 'route' ? 'stop' : 'candidate';
        // While they are specks, only a precise tap picks a doubtful one: the rest and the cells come first.
        if (kind === 'candidate' && f.properties.level === 'low' && !f.properties.mark && this.zoom < 16.5 && d > 5) continue;
        if (!best || d < best.d) best = { d, hit: { kind, id: String(f.properties.id) } };
      }
      const { lat, lng } = e.lngLat.wrap();
      onHit(best?.hit ?? { kind: 'point', at: { lat, lng } }, { lat, lng });
    });
  }

  get bounds(): Bounds {
    const b = this.map.getBounds();
    return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
  }
  get zoom(): number {
    return this.map.getZoom();
  }

  setBasemap(settings: Settings): void {
    const { style, lines } = basemapStyle(settings);
    this.lines = lines;
    this.keyed = settings.basemap === 'satellite' || settings.basemap === 'voyager';
    this.map.setStyle(style, {
      diff: false,
      // The app's labels need this font, which the Esri style does not guarantee.
      transformStyle: (_, next) => (settings.basemap === 'satellite' ? { ...next, glyphs: GLYPHS, sources: creditEsri(next.sources) } : next),
    });
  }

  /**
   * Places a point by hand. With a finger the pin stays still and the map moves under it, which is
   * more precise than dragging it; with a mouse, the pin itself is dragged.
   */
  startPlacing(at: LatLng, onChange: (at: LatLng) => void): void {
    this.stopPlacing();
    this.goTo(at, Math.max(this.zoom, 18));
    const box = this.map.getContainer();
    if (matchMedia('(max-width: 760px), (pointer: coarse)').matches) {
      const pin = Object.assign(document.createElement('div'), { id: 'pin' });
      pin.style.top = `${PIN_Y() * 100}%`;
      box.append(pin);
      const tell = () => onChange(this.map.unproject([box.clientWidth / 2, box.clientHeight * PIN_Y()]).wrap());
      this.map.on('move', tell);
      this.placing = {
        to: (p) => this.goTo(p, this.zoom),
        end: () => {
          this.map.off('move', tell);
          pin.remove();
        },
      };
      return;
    }
    const marker = new Marker({ color: OWN_COLOR, draggable: true, scale: 1.3 }).setLngLat(at).addTo(this.map);
    marker.on('drag', () => onChange(marker.getLngLat().wrap()));
    this.placing = {
      to: (p) => {
        marker.setLngLat(p);
        onChange(p);
      },
      end: () => marker.remove(),
    };
  }
  /** Middle of what is seen of the map. */
  get middle(): LatLng {
    const box = this.map.getContainer();
    return this.map.unproject([box.clientWidth / 2, box.clientHeight / 2]).wrap();
  }
  placeAt(at: LatLng): void {
    this.placing?.to(at);
  }
  stopPlacing(): void {
    this.placing?.end();
    this.placing = undefined;
  }

  goTo(p: LatLng, zoom = Math.max(this.zoom, 17)): void {
    // The sheet covers the bottom of a phone.
    this.map.easeTo({ center: p, zoom, offset: [0, this.map.getContainer().clientHeight * (PIN_Y() - 0.5)] });
  }

  private set(id: SourceId, features: GeoJSON.Feature[]): void {
    const data = collection(features);
    this.data.set(id, data);
    this.map.getSource<GeoJSONSource>(id)?.setData(data);
  }

  drawCells(l14: CellSummary[], l17: { key: string; occupied: boolean }[]): void {
    this.set(
      'l14',
      l14.map((s) => {
        const known = s.reviewed || s.count > 0;
        // Red if one is missing for the next gym, amber if two or three are.
        const heat = !known || !s.missing || s.missing > 3 ? 0 : s.missing === 1 ? 2 : 1;
        return polygon(s.l14, { heat });
      }),
    );
    this.set(
      'l14-label',
      l14.map((s) => {
        const text = !s.missing
          ? t('{n} · full', { n: s.count })
          : !s.reviewed
            ? s.count
              ? t('{n} · not reviewed', { n: s.count })
              : t('not reviewed')
            : s.missing === 1
              ? t('{n} · 1 more', { n: s.count })
              : t('{n} · {m} more', { n: s.count, m: s.missing });
        return point(cellCenter(parseKey(s.l14)), { text, reviewed: s.reviewed });
      }),
    );
    this.set(
      'l17',
      l17.map(({ key, occupied }) => polygon(key, { occupied })),
    );
  }

  drawCandidates(list: Candidate[], marks: Map<string, Mark>, isOccupied: (l17: string) => boolean): void {
    this.set(
      'candidates',
      list.map((c) =>
        point(c, {
          id: c.id,
          title: c.title,
          level: c.verdict.level,
          rank: { high: 3, medium: 2, low: 1, no: 0 }[c.verdict.level],
          mark: marks.get(c.id) ?? '',
          blocked: isOccupied(c.l17),
        }),
      ),
    );
  }

  drawPois(pois: Poi[]): void {
    this.set(
      'pois',
      pois.map((p) => point(p, { id: p.id, title: p.title, type: p.absent ? 'wayspot' : p.type })),
    );
  }

  drawRange(around: LatLng[], meters: number): void {
    this.set(
      'range',
      around.map((p) => {
        const dy = meters / 111_195;
        const dx = dy / Math.cos((p.lat * Math.PI) / 180);
        const ring = Array.from({ length: 49 }, (_, i) => [p.lng + dx * Math.cos((i * Math.PI) / 24), p.lat + dy * Math.sin((i * Math.PI) / 24)]);
        return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
      }),
    );
  }

  /** A line between stops, with their number on top of each one. */
  drawRoute(stops: Stop[], own: Stop[]): void {
    const path: GeoJSON.Feature = {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: stops.map((s) => [s.lng, s.lat]) },
      properties: {},
    };
    this.set('route', [...(stops.length > 1 ? [path] : []), ...own.map((s) => point(s, { id: s.id, order: '', own: true })), ...stops.map((s, i) => point(s, { id: s.id, order: String(i + 1), own: isOwn(s) }))]);
  }

  select(cell: string | undefined, at?: LatLng): void {
    this.set('selected', [...(cell ? [polygon(cell, {})] : []), ...(at ? [point(at, {})] : [])]);
  }

  private addLayers(): void {
    const m = this.map;
    for (const [type, color] of Object.entries(POI_COLORS)) {
      if (!m.hasImage(`poi-${type}`)) m.addImage(`poi-${type}`, diamond(color), { pixelRatio: 4 });
    }
    for (const id of SOURCES) if (!m.getSource(id)) m.addSource(id, { type: 'geojson', data: this.data.get(id)! });
    const line = this.lines === 'light' ? '#ffffff' : '#14342f';
    const halo = this.lines === 'light' ? '#0c1f1c' : '#ffffff';
    const font = ['Noto Sans Bold'];

    m.addLayer({
      id: 'l14-fill',
      type: 'fill',
      source: 'l14',
      paint: { 'fill-color': HEAT, 'fill-opacity': ['match', ['get', 'heat'], 0, 0, 0.26] },
    });
    m.addLayer({
      id: 'l17-fill',
      type: 'fill',
      source: 'l17',
      filter: ['get', 'occupied'],
      paint: { 'fill-color': '#1677d2', 'fill-opacity': 0.16 },
    });
    m.addLayer({
      id: 'l17-line',
      type: 'line',
      source: 'l17',
      minzoom: 15,
      paint: { 'line-color': line, 'line-width': 0.8, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0.2, 17, 0.5] },
    });
    m.addLayer({
      id: 'l14-heat-line',
      type: 'line',
      source: 'l14',
      filter: ['>', ['get', 'heat'], 0],
      layout: { 'line-join': 'round' },
      // Inside the edge, so that two neighbouring cells do not cover each other's colour.
      paint: {
        'line-color': HEAT,
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2, 17, 6],
        'line-offset': ['interpolate', ['linear'], ['zoom'], 12, -1.5, 17, -5],
        'line-opacity': 0.9,
      },
    });
    m.addLayer({
      id: 'l14-line',
      type: 'line',
      source: 'l14',
      paint: { 'line-color': line, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 17, 3.5] },
    });
    m.addLayer({ id: 'range-fill', type: 'fill', source: 'range', paint: { 'fill-color': POI_COLORS.powerspot, 'fill-opacity': 0.13 } });
    m.addLayer({ id: 'range-line', type: 'line', source: 'range', paint: { 'line-color': POI_COLORS.powerspot, 'line-width': 1.8 } });
    m.addLayer({
      id: 'candidates',
      type: 'circle',
      source: 'candidates',
      layout: { 'circle-sort-key': ['get', 'rank'] },
      paint: {
        'circle-color': ['match', ['get', 'level'], 'high', '#0b8f6a', 'medium', '#e08a00', 'no', '#b8483f', this.lines === 'light' ? '#c3cfd6' : '#7b8a94'],
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          14,
          ['match', ['get', 'level'], 'high', 4, 'medium', 3, 1.6],
          16,
          ['match', ['get', 'level'], 'high', 7, 'medium', 5.75, 3],
          18,
          ['match', ['get', 'level'], 'high', 10, 'medium', 8.5, 6.5],
        ],
        'circle-stroke-color': ['match', ['get', 'mark'], 'pending', '#ffc145', 'proposed', '#1677d2', '#ffffff'],
        // The doubtful ones start as faint specks, so as not to cover the rest, and gain presence up close.
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 15, stroke(0), 17, stroke(1.2)],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 14.5, opacity(0.7), 17, opacity(1)],
      },
    });
    m.addLayer({
      id: 'pois',
      type: 'symbol',
      source: 'pois',
      layout: {
        'icon-image': ['concat', 'poi-', ['get', 'type']],
        // What appears in the game is bigger and above the Wayspots that do not.
        'icon-size': ['interpolate', ['linear'], ['zoom'], 13, poiSize(0.6), 15, poiSize(1.1), 17, poiSize(1.5)],
        'symbol-sort-key': ['match', ['get', 'type'], 'gym', 3, 'stop', 2, 'powerspot', 1, 0],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
    m.addLayer({
      id: 'titles',
      type: 'symbol',
      source: 'candidates',
      minzoom: 17,
      filter: ['>=', ['get', 'rank'], 2],
      layout: {
        'text-field': ['get', 'title'],
        'text-font': font,
        'text-size': 12,
        'text-anchor': 'top',
        'text-offset': [0, 1],
        'text-max-width': 9,
        'text-optional': true,
      },
      paint: { 'text-color': line, 'text-halo-color': halo, 'text-halo-width': 1.6 },
    });
    m.addLayer({
      id: 'l14-label',
      type: 'symbol',
      source: 'l14-label',
      minzoom: 13,
      layout: { 'text-field': ['get', 'text'], 'text-font': font, 'text-size': 14, 'text-allow-overlap': true },
      paint: {
        'text-color': line,
        'text-halo-color': halo,
        'text-halo-width': 2.2,
        'text-opacity': ['case', ['get', 'reviewed'], 1, 0.65],
      },
    });
    m.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route',
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': '#ffc145', 'line-width': 3, 'line-dasharray': [2, 1.5] },
    });
    m.addLayer({
      id: 'route',
      type: 'circle',
      source: 'route',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': ['case', ['==', ['get', 'order'], ''], 9, 12],
        'circle-color': ['case', ['get', 'own'], OWN_COLOR, '#ffc145'],
        'circle-stroke-color': ['case', ['get', 'own'], '#ffffff', '#14342f'],
        'circle-stroke-width': 2,
      },
    });
    m.addLayer({
      id: 'route-order',
      type: 'symbol',
      source: 'route',
      filter: ['==', ['geometry-type'], 'Point'],
      layout: { 'text-field': ['get', 'order'], 'text-font': font, 'text-size': 13, 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': ['case', ['get', 'own'], '#ffffff', '#14342f'] },
    });
    m.addLayer({
      id: 'selected-line',
      type: 'line',
      source: 'selected',
      paint: { 'line-color': '#c2187a', 'line-width': 3.5 },
    });
    m.addLayer({
      id: 'selected-ring',
      type: 'circle',
      source: 'selected',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 15,
        'circle-color': 'rgba(0,0,0,0)',
        'circle-stroke-color': '#c2187a',
        'circle-stroke-width': 3.5,
      },
    });
  }
}
