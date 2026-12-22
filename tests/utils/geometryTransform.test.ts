/** The page-rotation maths of src/utils/geometry.ts, checked against pdf.js's own viewport and not a second copy. */
import { beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import { getDocument, type PDFPageProxy } from 'pdfjs-dist';
import { inverseTransformPoint, transformCanvasPoint, transformPoint } from '../../src/utils/geometry';

const W = 595, H = 842;
const ROTATIONS = [0, 90, 180, 270];
const POINTS = [[0, 0], [100, 200], [W, H], [300, 500]] as const;
let page: PDFPageProxy;
const viewport = (rotation: number) => page.getViewport({ scale: 1, rotation });

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([W, H]);
  page = await (await getDocument({ data: await doc.save() }).promise).getPage(1);
});

describe('page rotation transforms agree with pdf.js', () => {
  it.each(ROTATIONS)('rotation %i: PDF point to canvas point, and back', (rot) => {
    for (const [x, y] of POINTS) {
      const [cx, cy] = viewport(rot).convertToViewportPoint(x, y);
      const mine = inverseTransformPoint(x, y, W, H, rot);
      expect([mine.x, mine.y]).toEqual([expect.closeTo(cx, 6), expect.closeTo(cy, 6)]);
      const back = transformPoint(cx, cy, W, H, rot);
      expect([back.x, back.y]).toEqual([expect.closeTo(x, 6), expect.closeTo(y, 6)]);
    }
  });

  it.each([[-90, 270], [450, 90], [360, 0]])('rotation %i is read as %i', (given, same) => {
    expect(transformPoint(100, 200, W, H, given)).toEqual(transformPoint(100, 200, W, H, same));
    expect(inverseTransformPoint(100, 200, W, H, given)).toEqual(inverseTransformPoint(100, 200, W, H, same));
  });

  it('a stroke point follows the page through every turn and comes home after four', () => {
    let p = { x: 200, y: 300 };
    for (const from of ROTATIONS) {
      const to = (from + 90) % 360;
      const pdf = viewport(from).convertToPdfPoint(p.x, p.y);
      const want = viewport(to).convertToViewportPoint(pdf[0], pdf[1]);
      p = transformCanvasPoint(p.x, p.y, W, H, from, to);
      expect([p.x, p.y]).toEqual([expect.closeTo(want[0], 6), expect.closeTo(want[1], 6)]);
    }
    expect([p.x, p.y]).toEqual([expect.closeTo(200, 6), expect.closeTo(300, 6)]);
  });
});
