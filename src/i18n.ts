import { en } from './en';

export type Lang = 'es' | 'en';
export const LANGS: Record<Lang, string> = { es: 'Español', en: 'English' };

let lang: Lang = 'es';
export const getLang = () => lang;
export function setLang(l: Lang): void {
  lang = l;
}

/** Español si el navegador lo pide; inglés para el resto. */
export const detectLang = (preferred: readonly string[]): Lang =>
  /^(es|ca|gl|eu)\b/i.test(preferred[0] ?? '') ? 'es' : 'en';

/** El texto español es la clave. Los huecos van entre llaves: t('Faltan {n}', { n: 2 }). */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const base = lang === 'en' ? (en[text] ?? text) : text;
  return base.replace(/\{(\w+)\}/g, (whole, k: string) => String(values[k] ?? whole));
}
