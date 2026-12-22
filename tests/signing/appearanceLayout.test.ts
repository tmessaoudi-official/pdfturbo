/** The signature box's text layout and its frame on a rotated page (signing-7, signing-8). Pixels: the browser suite. */
import { describe, expect, it } from 'vitest';
import { layoutAppearanceText, uprightFrame } from '../../src/signing/appearance';

/** A fixed-pitch "font": every character is 0.5 em wide. */
const pitch = (_line: number, text: string): number => Array.from(text).length * 0.5;
const LINES = ['Signed by: Jean Dupont', 'Reason: I have reviewed this contract and approve all its terms', 'Location: Paris, FR', 'Date: 2026-12-21 22:32:57 UTC'];
const joined = (rows: Array<{ line: number; text: string }>, line: number) => rows.filter((r) => r.line === line).map((r) => r.text).join(' ');

describe('layoutAppearanceText', () => {
  it('a line wider than the box wraps onto rows of its own, and every line keeps its whole text', async () => {
    const { size, gap, rows } = await layoutAppearanceText(LINES, 192, 76, pitch);
    LINES.forEach((text, i) => { expect(joined(rows, i)).toBe(text); });
    expect(rows.filter((r) => r.line === 1).length).toBeGreaterThan(1);
    expect(rows.map((r) => r.line)).toEqual([...rows.map((r) => r.line)].sort());
    for (const r of rows) expect(r.text.length * 0.5 * size).toBeLessThanOrEqual(192);
    expect(rows.length * gap).toBeLessThanOrEqual(76);
  });

  it('short lines keep the full 11 pt size, one row each (control)', async () => {
    expect(await layoutAppearanceText(['Signed by: A', 'Date: B'], 192, 76, pitch)).toEqual({
      size: 11, gap: 13.75, rows: [{ line: 0, text: 'Signed by: A' }, { line: 1, text: 'Date: B' }],
    });
  });

  it('text that does not fit at 6 pt is cut with an ellipsis, and the lines after it are still shown', async () => {
    const long = `Reason: ${'very '.repeat(80)}long`;
    const { size, rows } = await layoutAppearanceText(['Signed by: Jean', long, 'Date: today'], 100, 40, pitch);
    expect(size).toBe(6);
    expect(rows).toHaveLength(5); // 40 / 7.5
    expect(joined(rows, 0)).toBe('Signed by: Jean');
    expect(joined(rows, 1)).toMatch(/^Reason: very .*…$/);
    expect(joined(rows, 2)).toBe('Date: today');
    for (const r of rows) expect(r.text.length * 0.5 * size).toBeLessThanOrEqual(100);
  });

  it('a word wider than the box breaks between characters', async () => {
    const { rows } = await layoutAppearanceText(['W'.repeat(100)], 100, 76, pitch);
    expect(rows.map((r) => r.text).join('')).toBe('W'.repeat(100));
    expect(rows.length).toBeGreaterThan(1);
  });

  it('a box with no room for one row draws no text', async () => {
    expect((await layoutAppearanceText(LINES, 192, 5, pitch)).rows).toEqual([]);
  });
});

describe('uprightFrame', () => {
  const rect = { x: 100, y: 200, width: 60, height: 20 };
  /** Page space → display space of a page shown turned `r`° clockwise, up to a shift: what the reader sees. */
  const shown = (p: { x: number; y: number }, r: number) => (
    { 0: [p.x, p.y], 90: [p.y, -p.x], 180: [-p.x, -p.y], 270: [-p.y, p.x] }[r] as [number, number]
  );

  it.each([0, 90, 180, 270])('/Rotate %i: the box corners, seen upright, span width × height from the bottom left', (r) => {
    const f = uprightFrame(rect, r);
    const [ox, oy] = shown(f.toPage(0, 0), r);
    expect(shown(f.toPage(f.width, 0), r)).toEqual([ox + f.width, oy]);
    expect(shown(f.toPage(0, f.height), r)).toEqual([ox, oy + f.height]);
    const corners = [f.toPage(0, 0), f.toPage(f.width, f.height)];
    expect([Math.min(...corners.map((c) => c.x)), Math.min(...corners.map((c) => c.y))]).toEqual([100, 200]);
    expect([Math.max(...corners.map((c) => c.x)), Math.max(...corners.map((c) => c.y))]).toEqual([160, 220]);
    const [ax, ay] = shown({ x: Math.round(Math.cos((f.angle * Math.PI) / 180)), y: Math.round(Math.sin((f.angle * Math.PI) / 180)) }, r);
    expect([ax + 0, ay + 0]).toEqual([1, 0]); // text drawn along `angle` runs left to right on screen
  });

  it('a negative or over-turned /Rotate means the same turn', () => {
    expect(uprightFrame(rect, -90).angle).toBe(270);
    expect(uprightFrame(rect, 450).angle).toBe(90);
  });
});
