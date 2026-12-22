import { detectLang, type Lang } from './i18n';

export type Theme = 'auto' | 'light' | 'dark';
export type BasemapId = 'auto' | 'light' | 'dark' | 'color' | 'osm' | 'voyager' | 'satellite' | 'pnoa';

export const THEMES: Record<Theme, string> = { auto: 'Automático', light: 'Día', dark: 'Noche' };
/**
 * Claves de mapas base. Se ponen al compilar y viajan al navegador, así que no
 * son secretas: las protege su restricción al dominio de la app.
 */
export const KEYS = {
  carto: (import.meta.env.VITE_CARTO_KEY ?? '').trim(),
  esri: (import.meta.env.VITE_ESRI_KEY ?? '').trim(),
};

const ALL_BASEMAPS: Record<BasemapId, string> = {
  auto: 'Según el modo',
  light: 'Claro',
  dark: 'Oscuro',
  color: 'Color',
  osm: 'OpenStreetMap',
  voyager: 'Voyager',
  satellite: 'Satélite',
  pnoa: 'Ortofoto (España)',
};

/** Sin su clave, una capa no se ofrece. */
export const BASEMAPS = Object.fromEntries(
  Object.entries(ALL_BASEMAPS).filter(([id]) => (id !== 'voyager' || KEYS.carto) && (id !== 'satellite' || KEYS.esri)),
) as Record<BasemapId, string>;

export interface Settings {
  lang: Lang;
  theme: Theme;
  basemap: BasemapId;
}

const KEY = 'poi-analyzer.ajustes';

export function loadSettings(): Settings {
  const defaults: Settings = { lang: detectLang(navigator.languages), theme: 'auto', basemap: 'auto' };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...defaults, ...saved };
    if (!(s.theme in THEMES)) s.theme = 'auto';
    if (!(s.basemap in BASEMAPS)) s.basemap = 'auto';
    if (s.lang !== 'es' && s.lang !== 'en') s.lang = defaults.lang;
    return s;
  } catch {
    return defaults;
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* modo privado: los ajustes duran lo que la pestaña */
  }
}

const system = matchMedia('(prefers-color-scheme: dark)');
export const isDark = (t: Theme) => t === 'dark' || (t === 'auto' && system.matches);
export const onSystemTheme = (run: () => void) => system.addEventListener('change', run);
