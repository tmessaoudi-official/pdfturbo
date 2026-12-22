/**
 * The edit-text tool with a real page picture and a real pointer. The box that covers the old text is laid out by the
 * browser the way the editor lays out an element, and must sit on the pixels pdf.js drew; the toolbar is clicked, so
 * focus moves as it does for a user (a synthetic click moves none).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { openTextEdit } from '../handlers/_textEditHarness';
import { makeContentPdf, type ContentPdfOptions } from '../utils/_contentPdfFixture';

pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

let page: Awaited<ReturnType<typeof openTextEdit>> | undefined;

afterEach(async () => {
  localStorage.clear();
  await page?.close();
  page = undefined;
});

async function open(content: string, o: ContentPdfOptions = {}, rotation = 0) {
  const bytes = await makeContentPdf(content, o);
  const p = page = await openTextEdit(bytes, rotation);
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const pdfPage = await (await task.promise).getPage(1);
    const viewport = pdfPage.getViewport({ scale: 1, rotation: (pdfPage.rotate + rotation) % 360 });
    p.ui.canvas.width = viewport.width;
    p.ui.canvas.height = viewport.height;
    await pdfPage.render({ canvas: p.ui.canvas, viewport }).promise;
  } finally {
    await task.destroy();
  }
  return p;
}

type Box = { left: number; top: number; right: number; bottom: number };

function inkBox(canvas: HTMLCanvasElement): Box {
  const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!data) throw new Error('no ctx');
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] + data[i + 1] + data[i + 2] > 500) continue;
    const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
    box.left = Math.min(box.left, x); box.right = Math.max(box.right, x + 1);
    box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y + 1);
  }
  return box;
}

/** Where the browser puts an element: its box, turned about its centre. */
function laidOut(e: { x: number; y: number; width: number; height: number; rotation?: number }): Box {
  const div = document.createElement('div');
  div.style.cssText = `position:absolute;left:${e.x}px;top:${e.y}px;width:${e.width}px;height:${e.height}px;transform:rotate(${e.rotation ?? 0}deg)`;
  const layer = document.createElement('div');
  layer.style.cssText = 'position:absolute;left:0;top:0';
  layer.appendChild(div);
  document.body.appendChild(layer);
  const [r, o] = [div.getBoundingClientRect(), layer.getBoundingClientRect()];
  layer.remove();
  return { left: r.left - o.left, top: r.top - o.top, right: r.right - o.left, bottom: r.bottom - o.top };
}

describe('the fallback box covers the ink it replaces (trueedit-7)', () => {
  it.each<[string, ContentPdfOptions, number]>([
    ['an ordinary page', {}, 0],
    ['a cropped page', { cropBox: [100, 200, 512, 792] }, 0],
    ['a page turned 90', { rotate: 90 }, 0],
    ['a page turned 180', { rotate: 180 }, 0],
    ['a page turned 270', { rotate: 270 }, 0],
    ['a cropped page the user turned', { cropBox: [100, 200, 512, 792] }, 90],
  ])('on %s', async (_n, o, rotation) => {
    localStorage.setItem('pdfturbo.feature.trueEdit', 'off');
    const p = await open('BT /F1 24 Tf 150 650 Td (Heading) Tj ET', o, rotation);
    const ink = inkBox(p.ui.canvas);
    expect(ink.right).toBeGreaterThan(ink.left);
    await p.click((ink.left + ink.right) / 2, (ink.top + ink.bottom) / 2);
    const [cover, text] = await p.overlay();
    for (const box of [laidOut(cover), laidOut(text)]) {
      // The box stands on the baseline, 2 pt out: the tail of the "g" hangs below it, as it always has.
      expect(box.left).toBeLessThanOrEqual(ink.left + 5);
      expect(box.top).toBeLessThanOrEqual(ink.top + 5);
      expect(box.right).toBeGreaterThanOrEqual(ink.right - 5);
      expect(box.bottom).toBeGreaterThanOrEqual(ink.bottom - 5);
      expect((box.right - box.left) * (box.bottom - box.top)).toBeLessThan(2 * (ink.right - ink.left) * (ink.bottom - ink.top));
    }
  });
});
