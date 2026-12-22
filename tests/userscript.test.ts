import { describe, expect, it } from 'vitest';
import { SCRIPT_VERSION } from '../src/importer';
import script from '../public/wayfarer.user.js?raw';

/** Extracts the two pure functions from the script, which cannot be imported whole. */
const source = script.slice(script.indexOf('  const inGame'), script.indexOf('  const pair ='));
const typeOf = new Function(`${source}; return (gmo) => typeOf(inGame(gmo));`)() as (gmo: unknown) => string;
const go = (entity: string, status = 'ACTIVE') => ({ gameBrand: 'HOLOHOLO', entity, status });

it('the script and the app declare the same version', () => {
  expect(script.match(/@version\s+(\S+)/)?.[1]).toBe(SCRIPT_VERSION);
  expect(script).toContain(`VERSION = '${SCRIPT_VERSION}'`);
});

describe('POI type in the Wayfarer script', () => {
  it.each([
    ['gym', [go('GYM')]],
    ['stop', [go('POKESTOP')]],
    ['wayspot', [{ gameBrand: 'HOLOHOLO', entity: 'POKESTOP' }]],
    ['wayspot', [go('POKESTOP', 'INACTIVE')]],
    ['powerspot', [go('POKESTOP', 'INACTIVE'), go('POWERSPOT')]],
    ['powerspot', [go('POWERSPOT', 'INACTIVE')]],
    ['wayspot', [{ gameBrand: 'INGRESS', entity: 'PORTAL', status: 'ACTIVE' }]],
    ['wayspot', undefined],
  ])('%s', (type, gmo) => {
    expect(typeOf(gmo)).toBe(type);
  });
});
