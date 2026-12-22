import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/importer';
import { upgradedHash, upgradeStorage } from '../src/legacy';
import { KEY, Store } from '../src/store';

const place = { id: 'node/1', title: 'Mural', lat: 36.75, lng: -3.52 };
const poi = (id: string) => ({ id, title: id, lat: 36.75, lng: -3.52, type: 'stop' });
const old = { version: 1, pois: [poi('a')], occupied: [], reviewed: [], marks: { 'node/1': 'pendiente', 'node/2': 'descartado' }, route: [place] };
const disk = (values: Record<string, unknown>) => {
  const m = new Map(Object.entries(values).map(([k, v]) => [k, JSON.stringify(v)]));
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('data and links with the old Spanish names', () => {
  it('moves the saved data without losing POIs, favourites or settings', () => {
    const d = disk({ 'poi-analyzer.datos': old, 'poi-analyzer.ajustes': { theme: 'dark' } });
    upgradeStorage(d);
    expect([...d.m.keys()].sort()).toEqual([KEY, 'poi-analyzer.settings']);
    const s = new Store(d);
    expect([...s.pois.keys()]).toEqual(['a']);
    expect(s.stops('pending')).toEqual([place]);
    expect(s.marks.get('node/2')).toBe('discarded');
  });

  it('joins what an old tab saved after the move', () => {
    const d = disk({ [KEY]: { ...old, pois: [poi('b')], marks: { 'node/1': 'proposed' } }, 'poi-analyzer.datos': old });
    upgradeStorage(d);
    const s = new Store(d);
    expect([...s.pois.keys()].sort()).toEqual(['a', 'b']);
    expect(s.stops('proposed')).toEqual([place]);
  });

  it('reads old backups, links and QR codes', () => {
    expect(parseFile(JSON.stringify(old)).marks).toEqual({ 'node/1': 'pending', 'node/2': 'discarded' });
    expect(upgradedHash('#ruta=abc&mapa=15/36.7/-3.5')).toBe('#route=abc&map=15/36.7/-3.5');
    expect(upgradedHash('#map=15/1/2')).toBe('#map=15/1/2');
  });
});
