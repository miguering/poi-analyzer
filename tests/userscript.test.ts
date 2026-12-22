import { describe, expect, it } from 'vitest';
import script from '../public/wayfarer.user.js?raw';

/** Extrae las dos funciones puras del script, que no se puede importar entero. */
const source = script.slice(script.indexOf('  const inGame'), script.indexOf('  const pair ='));
const typeOf = new Function(`${source}; return (gmo) => typeOf(inGame(gmo));`)() as (gmo: unknown) => string;
const go = (entity: string, status = 'ACTIVE') => ({ gameBrand: 'HOLOHOLO', entity, status });

describe('tipo de POI en el script de Wayfarer', () => {
  it.each([
    ['gym', [go('GYM')]],
    ['stop', [go('POKESTOP')]],
    ['stop', [{ gameBrand: 'HOLOHOLO', entity: 'POKESTOP' }]],
    ['wayspot', [go('POKESTOP', 'INACTIVE')]],
    ['powerspot', [go('POKESTOP', 'INACTIVE'), go('POWERSPOT')]],
    ['powerspot', [go('POWERSPOT', 'INACTIVE')]],
    ['wayspot', [{ gameBrand: 'INGRESS', entity: 'PORTAL', status: 'ACTIVE' }]],
    ['wayspot', undefined],
  ])('%s', (type, gmo) => {
    expect(typeOf(gmo)).toBe(type);
  });
});
