import { detectLang, type Lang } from './i18n';

export type Theme = 'auto' | 'light' | 'dark';
export type BasemapId = 'auto' | 'light' | 'dark' | 'color' | 'osm' | 'voyager' | 'satellite' | 'pnoa';

export const THEMES: Record<Theme, string> = { auto: 'Automatic', light: 'Day', dark: 'Night' };
/**
 * Basemap keys. They are set at build time and travel to the browser, so they
 * are not secret: what protects them is being restricted to the app's domain.
 */
export const KEYS = {
  carto: (import.meta.env.VITE_CARTO_KEY ?? '').trim(),
  esri: (import.meta.env.VITE_ESRI_KEY ?? '').trim(),
};

const ALL_BASEMAPS: Record<BasemapId, string> = {
  auto: 'Match mode',
  light: 'Light',
  dark: 'Dark',
  color: 'Colour',
  osm: 'OpenStreetMap',
  voyager: 'Voyager',
  satellite: 'Satellite',
  pnoa: 'Aerial photo (Spain)',
};

/** Without its key, a layer is not offered. */
export const BASEMAPS = Object.fromEntries(
  Object.entries(ALL_BASEMAPS).filter(([id]) => (id !== 'voyager' || KEYS.carto) && (id !== 'satellite' || KEYS.esri)),
) as Record<BasemapId, string>;

export interface Settings {
  lang: Lang;
  theme: Theme;
  basemap: BasemapId;
  /** What the user has turned off on the map. */
  hide: string[];
  /** Circles around stops and gyms where a Power Spot would not fit. */
  range: boolean;
}

const KEY = 'poi-analyzer.settings';

export function loadSettings(): Settings {
  const defaults: Settings = { lang: detectLang(navigator.languages), theme: 'auto', basemap: 'auto', hide: ['no'], range: false };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...defaults, ...saved };
    if (!(s.theme in THEMES)) s.theme = 'auto';
    if (!(s.basemap in BASEMAPS)) s.basemap = 'auto';
    if (s.lang !== 'es' && s.lang !== 'en') s.lang = defaults.lang;
    s.range = s.range === true;
    if (!Array.isArray(s.hide)) s.hide = defaults.hide;
    return s;
  } catch {
    return defaults;
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: settings last as long as the tab */
  }
}

const system = matchMedia('(prefers-color-scheme: dark)');
export const isDark = (t: Theme) => t === 'dark' || (t === 'auto' && system.matches);
export const onSystemTheme = (run: () => void) => system.addEventListener('change', run);
