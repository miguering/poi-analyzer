import { detectLang, type Lang } from './i18n';

export type Theme = 'auto' | 'light' | 'dark';
export type BasemapId = 'auto' | 'light' | 'dark' | 'color' | 'osm' | 'voyager' | 'satellite';

export const THEMES: Record<Theme, string> = { auto: 'Automático', light: 'Día', dark: 'Noche' };
export const BASEMAPS: Record<BasemapId, string> = {
  auto: 'Según el modo',
  light: 'Claro',
  dark: 'Oscuro',
  color: 'Color',
  osm: 'OpenStreetMap',
  voyager: 'Voyager',
  satellite: 'Satélite (España)',
};

export interface Settings {
  lang: Lang;
  theme: Theme;
  basemap: BasemapId;
  /** Clave de mapas base de CARTO de cada usuario. Solo se guarda en su navegador. */
  cartoKey: string;
}

const KEY = 'poi-analyzer.ajustes';

export function loadSettings(): Settings {
  const defaults: Settings = { lang: detectLang(navigator.languages), theme: 'auto', basemap: 'auto', cartoKey: '' };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...defaults, ...saved };
    if (!(s.theme in THEMES)) s.theme = 'auto';
    if (!(s.basemap in BASEMAPS) || (s.basemap === 'voyager' && !s.cartoKey)) s.basemap = 'auto';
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
