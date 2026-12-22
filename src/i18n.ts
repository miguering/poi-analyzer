import { es } from './es';

export type Lang = 'es' | 'en';
export const LANGS: Record<Lang, string> = { es: 'Español', en: 'English' };

let lang: Lang = 'en';
export const getLang = () => lang;
export function setLang(l: Lang): void {
  lang = l;
}

/** Spanish if the browser asks for it; English for everyone else. */
export const detectLang = (preferred: readonly string[]): Lang =>
  /^(es|ca|gl|eu)\b/i.test(preferred[0] ?? '') ? 'es' : 'en';

/** The English text is the key. Holes go in braces: t('{n} more', { n: 2 }). */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const base = lang === 'es' ? (es[text] ?? text) : text;
  return base.replace(/\{(\w+)\}/g, (whole, k: string) => String(values[k] ?? whole));
}
