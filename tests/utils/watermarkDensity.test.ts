import { describe, it, expect } from 'vitest';
import { watermarkTiles, MIN_WM_DENSITY, MAX_WM_DENSITY } from '../../src/utils/watermarkDensity';

/** A short, small text, so the density and not the text decides the spacing. */
const at = (density?: number) => watermarkTiles(10, 4, 600, 800, density);

describe('watermarkTiles', () => {
  it('never has fewer copies at a higher density, and has more at the top than at the bottom', () => {
    let prev = 0;
    for (let d = MIN_WM_DENSITY; d <= MAX_WM_DENSITY; d += 0.5) {
      expect(at(d).length).toBeGreaterThanOrEqual(prev);
      prev = at(d).length;
    }
    expect(at(MAX_WM_DENSITY).length).toBeGreaterThan(at(MIN_WM_DENSITY).length);
  });

  it('starts before the page and ends past it, so a tilted copy reaches every edge', () => {
    const tiles = at();
    expect(Math.min(...tiles.map(t => t.x))).toBeLessThan(0);
    expect(Math.min(...tiles.map(t => t.y))).toBeLessThan(0);
    expect(Math.max(...tiles.map(t => t.x))).toBeGreaterThan(600);
    expect(Math.max(...tiles.map(t => t.y))).toBeGreaterThan(800);
  });

  it('keeps copies of a long, large text apart whatever the density', () => {
    const tiles = watermarkTiles(400, 60, 600, 800, MAX_WM_DENSITY);
    const [a, b] = tiles;
    expect(b.x - a.x).toBeCloseTo(480, 6);
    expect((tiles.find(t => t.y > a.y) as { y: number }).y - a.y).toBeCloseTo(150, 6);
  });

  it('scales with the page: the same copies at any zoom', () => {
    const zoomed = watermarkTiles(25, 10, 1500, 2000, 4);
    expect(zoomed).toHaveLength(at(4).length);
    zoomed.forEach((t, i) => { expect(t.x).toBeCloseTo(at(4)[i].x * 2.5, 6); expect(t.y).toBeCloseTo(at(4)[i].y * 2.5, 6); });
  });

  it('clamps a density outside [MIN, MAX] and defaults to 3', () => {
    expect(at(0)).toEqual(at(MIN_WM_DENSITY));
    expect(at(99)).toEqual(at(MAX_WM_DENSITY));
    expect(at()).toEqual(at(3));
  });
});
