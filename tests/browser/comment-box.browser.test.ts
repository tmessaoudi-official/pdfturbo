/**
 * A note's text stays inside its box in the export (real Chrome). The editor's note scrolls; the export used to keep
 * printing below the box, over the document, and a word wider than the box ran out of its side.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { CommentElement } from '../../src/elements/commentElement';
import { bakeElementToPdf } from './_bakeHelper';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const LONG = 'The quick brown fox jumps over the lazy dog near the river bank. '.repeat(7).trim(); // 454 characters

async function bake(text: string, box: { x?: number; y?: number; width?: number; height?: number; rotation?: number } = {}) {
  const el = new CommentElement(box.x ?? 100, box.y ?? 100, 'p', { text, width: box.width, height: box.height });
  el.rotation = box.rotation ?? 0;
  const page = await (await pdfjsLib.getDocument({ data: await bakeElementToPdf(el) }).promise).getPage(1);
  const text1 = ((await page.getTextContent()).items as Array<{ str?: string }>).map(i => i.str ?? '').join(' ');
  const S = 2, vp = page.getViewport({ scale: S });
  const canvas = document.createElement('canvas');
  canvas.width = vp.width; canvas.height = vp.height;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport: vp }).promise;
  const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
  // Every dark pixel, as an offset outside the box in the box's own frame (its border is 1pt, half outside).
  const cx = el.x + el.width / 2, cy = el.y + el.height / 2, a = (el.rotation * Math.PI) / 180;
  let outside = 0;
  for (let j = 0; j < canvas.height; j++) for (let i = 0; i < canvas.width; i++) {
    const o = (j * canvas.width + i) * 4;
    if (px[o] > 200 && px[o + 1] > 200) continue;
    const dx = (i + 0.5) / S - cx, dy = (j + 0.5) / S - cy;
    const u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(u) > el.width / 2 + 1.2 || Math.abs(v) > el.height / 2 + 1.2) outside++;
  }
  return { text: text1, outside };
}

describe('a note in the export', () => {
  it('long text stops at the bottom of the box, with an ellipsis', async () => {
    const r = await bake(LONG);
    expect(r.outside).toBe(0);
    expect(r.text.trimEnd().endsWith('…')).toBe(true);
    expect(r.text).toContain('The quick brown fox');
  });

  it('a rotated note too', async () => {
    expect((await bake(LONG, { rotation: 30 })).outside).toBe(0);
  });

  it('a word wider than the box is broken, not run out of its side', async () => {
    const url = 'https://example.com/a/very/long/address/that/does/not/fit/on/one/line/of/a/note';
    const r = await bake('see ' + url);
    expect(r.outside).toBe(0);
    expect(r.text.replace(/ /g, '')).toContain(url);
  });

  it('CONTROL: text that fits is drawn whole, with no ellipsis', async () => {
    const r = await bake('A short comment\non two lines');
    expect(r.text).toContain('on two lines');
    expect(r.text).not.toContain('…');
    expect(r.outside).toBe(0);
  });
});
