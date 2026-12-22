/**
 * The exported watermark is the one the editor shows: same tilt, same tiles, on a turned page too (real Chrome).
 *
 * The editor turned the text clockwise and the file counter-clockwise, so every angle but 0 came out mirrored —
 * the default -45 included — and on a rotated page the file turned it by the page's rotation again. Nothing
 * compared the two. Here the editor's own painter draws one canvas, the real export draws the other, and their
 * ink must coincide.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { WatermarkPanel, type IWatermarkContext } from '../../src/ui/watermarkPanel';
import { buildPageOverlays } from '../../src/export/exportPipeline';
import { InkLayer } from '../../src/infra/inkLayer';
import type { DocumentPage, WatermarkSettings } from '../../src/core/documentModel';
import type { IErrorReporter } from '../../src/contracts/errorReporter';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const W = 420, H = 600, SCALE = 1.5;
const settings = (angle: number, density = 3): WatermarkSettings =>
  ({ enabled: true, text: 'DRAFT', color: '#ff0000', fontSize: 64, opacity: 1, angle, density });

type Pic = { d: Uint8ClampedArray; w: number; h: number };
const read = (c: HTMLCanvasElement): Pic =>
  ({ d: (c.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height });

/** What the editor paints over a page shown `w` × `h` points. */
function editor(w: number, h: number, wm: WatermarkSettings): Pic {
  const c = document.createElement('canvas');
  c.width = Math.round(w * SCALE); c.height = Math.round(h * SCALE);
  const cx = c.getContext('2d') as CanvasRenderingContext2D;
  cx.fillStyle = '#fff';
  cx.fillRect(0, 0, c.width, c.height);
  new WatermarkPanel({ zoomScale: SCALE } as unknown as IWatermarkContext).drawOnCanvas(cx, c.width, c.height, wm);
  return read(c);
}

/** What the export writes, as pdf.js shows it. The page box has an origin of its own. */
async function exported(sourceRot: number, userRot: number, wm: WatermarkSettings): Promise<Pic> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([W, H]);
  page.setMediaBox(50, 20, W, H);
  page.setRotation(degrees(sourceRot));
  const silent = { info() {}, warn() {}, error() {}, silent() {} } as unknown as IErrorReporter;
  await buildPageOverlays({
    pdfDoc: doc, page, docPage: { id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: userRot } as DocumentPage,
    elements: [], pdfLib: { rgb, degrees, StandardFonts } as never, userRot, sourceRot,
    watermark: wm, inkLayer: new InkLayer(), reportError: silent,
  });
  const pdf = await pdfjsLib.getDocument({ data: await doc.save() }).promise;
  const pg = await pdf.getPage(1);
  const vp = pg.getViewport({ scale: SCALE });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await pg.render({ canvas: c, viewport: vp }).promise;
  return read(c);
}

/** Shared ink over all ink. Two mirrored tilts share little; the same text in two Helveticas shares most. */
function overlap(a: Pic, b: Pic): number {
  expect([a.w, a.h]).toEqual([b.w, b.h]);
  let both = 0, either = 0;
  for (let i = 1; i < a.d.length; i += 4) {
    const ia = a.d[i] < 128, ib = b.d[i] < 128;
    if (ia && ib) both++;
    if (ia || ib) either++;
  }
  expect(either).toBeGreaterThan(2000);
  return both / either;
}

describe('the watermark in the file is the watermark on screen', () => {
  const CASES: Array<[string, number, number, WatermarkSettings]> = [
    ['the default tilt', 0, 0, settings(-45)],
    ['a tilt of 30', 0, 0, settings(30)],
    ['level', 0, 0, settings(0)],
    ['level, the most copies', 0, 0, settings(0, 10)],
    ['a tilt of 20, few copies', 0, 0, settings(20, 1)],
    ['a /Rotate 90 page', 90, 0, settings(-45)],
    ['a page turned 90 by the user', 0, 90, settings(30)],
    ['a page turned 180', 0, 180, settings(30)],
    ['a /Rotate 180 page turned 90 by the user', 180, 90, settings(-20)],
  ];
  for (const [name, src, user, wm] of CASES) {
    it(name, async () => {
      const turned = (src + user) % 180 !== 0;
      const score = overlap(editor(turned ? H : W, turned ? W : H, wm), await exported(src, user, wm));
      expect(score).toBeGreaterThan(0.8);
    });
  }
});
