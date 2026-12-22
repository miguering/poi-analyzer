import { describe, expect, it } from 'vitest';
import { decodeRoute, encodeRoute, googleRouteUrl, length, parseStop, sortRoute, toKml, type Stop } from '../src/route';

const stop = (n: number, lat: number, lng: number, extra: Partial<Stop> = {}): Stop => ({ id: `node/${n}`, title: `Place ${n}`, lat, lng, ...extra });

describe('route', () => {
  it('sorts without losing stops or making the walk longer', () => {
    const line = [3, 0, 4, 1, 2].map((n) => stop(n, 36.75, -3.52 + n * 0.001));
    expect(sortRoute(line, { lat: 36.75, lng: -3.521 }).map((s) => s.id)).toEqual([0, 1, 2, 3, 4].map((n) => `node/${n}`));
    const cloud = Array.from({ length: 40 }, (_, n) => stop(n, 36.75 + ((n * 37) % 41) * 1e-4, -3.52 + ((n * 17) % 43) * 1e-4));
    const sorted = sortRoute(cloud, cloud[0]);
    expect(new Set(sorted.map((s) => s.id)).size).toBe(40);
    expect(length(sorted)).toBeLessThan(length(cloud) / 2);
    expect(sortRoute([], cloud[0])).toEqual([]);
  });

  it('survives a round trip in a link, with accents and drafts', async () => {
    const stops = [stop(1, 36.750712, -3.517912, { title: 'Peñón «Ñ» 🗿', draft: true }), stop(2, -33.9, 151.2)];
    const code = await encodeRoute(stops);
    expect(code).toMatch(/^[\w-]+$/);
    expect(await decodeRoute(code)).toEqual(stops);
  });

  it('does not break with tampered links', async () => {
    expect(await decodeRoute('%%%')).toEqual([]);
    expect(await decodeRoute('AAAA')).toEqual([]);
    expect(parseStop({ id: 'a', title: 'b', lat: 91, lng: 0 })).toBeUndefined();
    expect(parseStop({ id: 'a', title: 'b', lat: NaN, lng: 0 })).toBeUndefined();
  });

  it('escapes names in the KML and puts the longitude first', () => {
    const kml = toKml([stop(1, 36.75, -3.52, { title: 'Bar <b> & "Co"\u0001' })], 'Route');
    expect(kml).toContain('<name>1. Bar &#60;b&#62; &#38; &#34;Co&#34;</name>');
    expect(kml).toContain('<coordinates>-3.520000,36.750000</coordinates>');
  });

  it('opens at most nine stops plus the destination in Google Maps', () => {
    const url = new URL(googleRouteUrl(Array.from({ length: 15 }, (_, n) => stop(n, n, 0))));
    expect(url.searchParams.get('waypoints')!.split('|')).toHaveLength(9);
    expect(url.searchParams.get('destination')).toBe('9.000000,0.000000');
    expect(new URL(googleRouteUrl([stop(1, 1, 0)])).searchParams.has('waypoints')).toBe(false);
  });
});
