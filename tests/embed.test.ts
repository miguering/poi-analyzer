import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WayfarerMap } from '../src/embed';
import script from '../public/wayfarer.user.js?raw';

const box = (south: number, west: number, size: number) => ({ south, west, north: south + size, east: west + size });

describe('the Wayfarer map follows the app', () => {
  const sent: { type: string; at?: { lat: number; lng: number } }[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal('window', { parent: { postMessage: (m: (typeof sent)[number]) => sent.push(m) } });
  });

  it('only moves when the view leaves what is loaded', () => {
    const map = new WayfarerMap(() => {});
    map.follow(box(1, 1, 0.01), 16);
    expect(sent).toHaveLength(1);
    expect(sent[0].at?.lat).toBeCloseTo(1.005);
    map.received([box(0.99, 0.99, 0.03)]);
    map.follow(box(1.001, 1.001, 0.01), 16);
    expect(sent).toHaveLength(1);
    map.follow(box(1.015, 1, 0.01), 16);
    expect(sent).toHaveLength(2);
  });
  it('leaves it alone from afar', () => {
    new WayfarerMap(() => {}).follow(box(1, 1, 5), 9);
    expect(sent).toEqual([]);
  });
  it('says so when nothing arrives', () => {
    const map = new WayfarerMap(() => {});
    map.follow(box(1, 1, 0.01), 16);
    expect(map.slow).toBe(false);
    vi.advanceTimersByTime(13_000);
    expect(map.slow).toBe(true);
    map.received([box(0.9, 0.9, 0.2)]);
    expect(map.slow).toBe(false);
  });
});

it('the script makes no map requests of its own', () => {
  // Its only requests are the two for a draft, through post().
  expect(script.match(/realFetch\.(call|apply)\(/g)).toHaveLength(2);
  expect(script).not.toMatch(/new XMLHttpRequest/);
});
