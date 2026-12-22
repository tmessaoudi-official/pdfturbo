/**
 * A shape is exported as the editor draws it (real Chrome). The oracle is the editor's own SVG, painted by Chrome at the
 * same place; the export is rendered by pdf.js. The arrow head used to be two thin strokes instead of a filled triangle,
 * a thick border stuck out of its box by half its width, and a freehand shape lost its fill.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument, rgb, StandardFonts, degrees } from '@cantoo/pdf-lib';
import { renderElementToPdfLib } from '../../src/export/pdfElementRenderer';
import { ShapeElement } from '../../src/elements/shapeElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const PAGE = 300, S = 2;

function blank(): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = PAGE * S; c.height = PAGE * S;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  return g;
}

/** The editor's drawing: its SVG at the element's place, turned about the box centre as its CSS turns it. */
async function editor(el: ShapeElement): Promise<CanvasRenderingContext2D> {
  const svg = el.render(document.createElement('div'), { left: 0, top: 0 }, 1).querySelector('svg') as SVGSVGElement;
  const cx = el.x + el.width / 2, cy = el.y + el.height / 2;
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE * S}" height="${PAGE * S}" viewBox="0 0 ${PAGE} ${PAGE}">`
    + `<g transform="rotate(${el.rotation} ${cx} ${cy}) translate(${el.x} ${el.y})">${svg.innerHTML}</g></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml,${encodeURIComponent(doc)}`;
  await img.decode();
  const g = blank();
  g.drawImage(img, 0, 0);
  return g;
}

async function exported(el: ShapeElement, pageRot = 0): Promise<CanvasRenderingContext2D> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE, PAGE]);
  if (pageRot) page.setRotation(degrees(pageRot));
  await renderElementToPdfLib(el, {
    pdfDoc: doc, page, libs: { rgb, StandardFonts, degrees },
    h: PAGE, w: PAGE, W_orig: PAGE, H_orig: PAGE, totalRot: pageRot, cropOriginX: 0, cropOriginY: 0,
  });
  const p = await (await pdfjsLib.getDocument({ data: await doc.save() }).promise).getPage(1);
  const g = blank();
  await p.render({ canvas: g.canvas, viewport: p.getViewport({ scale: S }) }).promise;
  return g;
}

/** Share of the pixels painted by either drawing whose colour agrees in both. */
function agreement(a: CanvasRenderingContext2D, b: CanvasRenderingContext2D): number {
  const da = a.getImageData(0, 0, PAGE * S, PAGE * S).data, db = b.getImageData(0, 0, PAGE * S, PAGE * S).data;
  let any = 0, same = 0;
  for (let i = 0; i < da.length; i += 4) {
    const white = (d: Uint8ClampedArray) => d[i] > 240 && d[i + 1] > 240 && d[i + 2] > 240;
    if (white(da) && white(db)) continue;
    any++;
    if (Math.abs(da[i] - db[i]) < 90 && Math.abs(da[i + 1] - db[i + 1]) < 90 && Math.abs(da[i + 2] - db[i + 2]) < 90) same++;
  }
  return any ? same / any : 0;
}

const RED = '#ff0000', GREEN = '#00ff00';
const CASES: Array<[string, () => ShapeElement]> = [
  ['a thin arrow', () => new ShapeElement('arrow', 60, 80, 150, 90, 'p', { strokeColor: RED, strokeWidth: 2, x1: 60, y1: 170, x2: 210, y2: 80 })],
  ['a thick arrow', () => new ShapeElement('arrow', 60, 80, 150, 90, 'p', { strokeColor: RED, strokeWidth: 10, x1: 60, y1: 80, x2: 210, y2: 170 })],
  ['a rectangle with a 20 point border', () => new ShapeElement('rect', 80, 90, 120, 80, 'p', { strokeColor: RED, fillColor: GREEN, strokeWidth: 20 })],
  ['an ellipse with a 20 point border', () => new ShapeElement('ellipse', 80, 90, 120, 80, 'p', { strokeColor: RED, fillColor: GREEN, strokeWidth: 20 })],
  ['a filled freehand shape', () => new ShapeElement('freehand', 80, 90, 100, 80, 'p', { strokeColor: RED, fillColor: GREEN, strokeWidth: 6, points: [{ x: 80, y: 90 }, { x: 180, y: 90 }, { x: 180, y: 170 }, { x: 80, y: 170 }, { x: 80, y: 90 }] })],
  ['an unfilled freehand line', () => new ShapeElement('freehand', 80, 90, 100, 80, 'p', { strokeColor: RED, strokeWidth: 6, points: [{ x: 80, y: 90 }, { x: 180, y: 100 }, { x: 120, y: 170 }] })],
];

describe('shapes: the export draws what the editor shows', () => {
  it.each(CASES)('%s', async (_name, make) => {
    const el = make();
    const upright = agreement(await editor(el), await exported(el));
    expect(upright, `agreement ${upright}`).toBeGreaterThan(0.93);
    el.rotation = 30;
    const turned = agreement(await editor(el), await exported(el));
    expect(turned, `agreement at 30° ${turned}`).toBeGreaterThan(0.93);
    const onTurnedPage = agreement(await editor(el), await exported(el, 90));
    expect(onTurnedPage, `agreement on a 90° page ${onTurnedPage}`).toBeGreaterThan(0.93);
  });
});
