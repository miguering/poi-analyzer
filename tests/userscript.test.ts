import { describe, expect, it } from 'vitest';
import { SCRIPT_VERSION } from '../src/importer';
import script from '../public/wayfarer.user.js?raw';

/** Extracts the two pure functions from the script, which cannot be imported whole. */
const source = script.slice(script.indexOf('    const inGame'), script.indexOf('    /** Address of an area'));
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

describe('location for the Wayfarer pages', () => {
  const helper = script.slice(script.indexOf('    function helpPageLocation()'), script.indexOf('    helpPageLocation();'));
  type Ask = (done: (p: unknown) => void, fail: (e: { code: number }) => void, o: PositionOptions) => void;
  const page = (real: Ask, pathname = '/submit/draft') => {
    const navigator = { geolocation: { getCurrentPosition: real } };
    new Function('navigator', 'location', `${helper}; helpPageLocation();`)(navigator, { pathname });
    return new Promise((done) =>
      navigator.geolocation.getCurrentPosition(done, (e) => done(e.code), { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }),
    );
  };
  const reply = (precise: unknown, rough: unknown, roughLater = false): Ask => (done, fail, o) => {
    const v = o.enableHighAccuracy ? precise : rough;
    const run = () => (typeof v === 'number' ? fail({ code: v }) : done(v));
    if (roughLater && !o.enableHighAccuracy) setTimeout(run, 5);
    else run();
  };

  it('prefers the precise one and covers with the approximate one', async () => {
    expect(await page(reply('precise', 'rough'))).toBe('precise');
    expect(await page(reply(3, 'rough'))).toBe('rough');
    expect(await page(reply(2, 'rough', true))).toBe('rough');
  });
  it('respects a denied permission and reports the failure if there is nothing', async () => {
    expect(await page(reply(1, 'rough'))).toBe(1);
    expect(await page(reply(3, 2))).toBe(3);
    expect(await page(reply(3, 2, true))).toBe(3);
  });
  it('leaves other pages alone', async () => {
    expect(await page(reply(3, 'rough'), '/mapview')).toBe(3);
  });
});
