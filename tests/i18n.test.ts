import { afterEach, describe, expect, it } from 'vitest';
import { SCHOOL_WHY } from '../src/analysis';
import { CATEGORIES, classify, LEVELS, RULES } from '../src/classify';
import { es } from '../src/es';
import { detectLang, setLang, t } from '../src/i18n';
import { MARKS, POI_TYPES } from '../src/store';

const sources = import.meta.glob('../src/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

afterEach(() => setLang('en'));

describe('translations', () => {
  it('none of those used by the interface is missing', () => {
    const used = Object.entries(sources)
      .filter(([file]) => !/\/(i18n|es)\.ts$/.test(file))
      .flatMap(([, code]) => [...code.matchAll(/\bt\('((?:[^'\\]|\\.)+)'/g)].map((m) => m[1].replace(/\\(.)/g, '$1')));
    expect(used.length).toBeGreaterThan(60);
    expect(used.filter((k) => !(k in es))).toEqual([]);
  });

  it('none of the tables or the classification is missing', () => {
    const texts = [
      SCHOOL_WHY,
      ...RULES.flatMap((r) => [r[3], r[5]]),
      ...Object.values(CATEGORIES),
      ...Object.values(LEVELS).flatMap((l) => [l.name, l.one, l.hint]),
      ...Object.values(MARKS),
      ...Object.values(POI_TYPES),
      ...[{ leisure: 'park', access: 'private' }, { leisure: 'park', access: 'no' }, { amenity: 'parking', access: 'private' }, { tourism: 'artwork', access: 'private' }, { leisure: 'swimming_pool', access: 'yes' }, { leisure: 'swimming_pool', access: 'customers' }, { amenity: 'bench', inscription: 'x' }, { shop: 'art', brand: 'x' }, {}].map(
        (tags) => classify(tags as unknown as Record<string, string>).why,
      ),
    ];
    expect(texts.filter((k) => !(k in es))).toEqual([]);
  });

  it('they keep the holes', () => {
    expect(Object.entries(es).filter(([k, v]) => holes(k).join() !== holes(v).join())).toEqual([]);
  });

  it('fills holes in both languages and picks one from the browser', () => {
    expect(t('{n} more for another gym', { n: 2 })).toBe('2 more for another gym');
    setLang('es');
    expect(t('{n} more for another gym', { n: 2 })).toBe('Faltan 2 para otro gimnasio');
    expect([detectLang(['es-ES']), detectLang(['en-GB', 'es']), detectLang([])]).toEqual(['es', 'en', 'en']);
  });
});
