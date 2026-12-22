import { S2CellId, S2LatLng } from 'nodes2ts';
import { describe, expect, it } from 'vitest';
import { cellAt, cellCenter, cellKey, cellToken, cover, parent } from '../src/s2';

const reference = (lat: number, lng: number, level: number) =>
  S2CellId.fromPoint(S2LatLng.fromDegrees(lat, lng).toPoint()).parentL(level).toToken();

describe('S2 cells', () => {
  it('match the reference implementation all over the world', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 1500; n++) {
      const p = { lat: Math.asin(2 * rnd() - 1) * (180 / Math.PI), lng: rnd() * 360 - 180 };
      for (const level of [14, 17]) expect(cellToken(cellAt(p, level))).toBe(reference(p.lat, p.lng, level));
    }
  });

  it('the parent of an L17 is the L14 at the same point', () => {
    const p = { lat: 36.7507, lng: -3.5179 };
    expect(cellKey(parent(cellAt(p, 17), 14))).toBe(cellKey(cellAt(p, 14)));
  });

  it.each([
    ['Motril', 36.7507, -3.5179],
    ['antimeridian', -16.8, 179.999],
    ['edge between faces', 10, 45],
    ['Sydney', -33.86, 151.2],
  ])('covers the whole view with no gaps: %s', (_, lat, lng) => {
    const b = { south: lat - 0.01, north: lat + 0.01, west: lng - 0.012, east: lng + 0.012 };
    const keys = new Set(cover(b, 17, 5000)!.map(cellKey));
    for (let a = 0; a <= 20; a++) {
      for (let c = 0; c <= 20; c++) {
        const x = b.west + ((b.east - b.west) * c) / 20;
        const p = { lat: b.south + ((b.north - b.south) * a) / 20, lng: x > 180 ? x - 360 : x };
        expect(keys.has(cellKey(cellAt(p, 17)))).toBe(true);
      }
    }
  });

  it('refuses to cover huge areas', () => {
    expect(cover({ south: 30, north: 45, west: -10, east: 5 }, 17, 1000)).toBeNull();
  });

  it('the centre falls inside its cell', () => {
    const c = cellAt({ lat: 36.75, lng: -3.52 }, 17);
    expect(cellAt(cellCenter(c), 17)).toEqual(c);
  });
});
