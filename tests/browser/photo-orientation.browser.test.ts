/**
 * A phone photo is stored lying on its side with an EXIF tag saying how to turn it. The editor shows it through an
 * `<img>`, which obeys the tag; a PDF reader ignores it, so the export drew the photo sideways, squashed into the
 * upright box (real Chrome). The oracle for all eight orientations is Chrome's own `<img>`.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument, rgb, StandardFonts, degrees } from '@cantoo/pdf-lib';
import { renderElementToPdfLib } from '../../src/export/pdfElementRenderer';
import { ImageElement } from '../../src/elements/imageElement';
import { docModelToPdfBytes } from '../../src/docx/docxToPdf';
import { DocumentLoader } from '../../src/ui/documentLoader';
import { dataUrlToUint8Array } from '../../src/utils/binaryUtils';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

/** 120 × 80, every quadrant its own colour. */
function photo(): Uint8Array {
  const c = document.createElement('canvas');
  c.width = 120; c.height = 80;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  [['#ff0000', 0, 0], ['#00ff00', 60, 0], ['#0000ff', 0, 40], ['#000000', 60, 40]].forEach(([col, x, y]) => {
    g.fillStyle = col as string; g.fillRect(x as number, y as number, 60, 40);
  });
  return dataUrlToUint8Array(c.toDataURL('image/jpeg', 1));
}

/** The same JPEG with an EXIF APP1 naming `orientation`, in either byte order. */
function tagged(jpeg: Uint8Array, orientation: number, bigEndian = false): Uint8Array {
  const tiff = bigEndian
    ? [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]
    : [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...payload, ...jpeg.slice(2)]);
}

const toDataUrl = (b: Uint8Array) => `data:image/jpeg;base64,${btoa(String.fromCharCode(...b))}`;

/** Quadrant centres of the box [x, y, w, h] on a canvas, as nearest pure colours. */
function quadrants(c: HTMLCanvasElement, x: number, y: number, w: number, h: number): string[] {
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  return [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([fx, fy]) => {
    const d = g.getImageData(Math.round(x + w * fx), Math.round(y + h * fy), 1, 1).data;
    return [d[0], d[1], d[2]].map(v => (v > 128 ? 1 : 0)).join('');
  });
}

/** What the browser shows for the file. */
async function shown(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  (c.getContext('2d') as CanvasRenderingContext2D).drawImage(img, 0, 0);
  return { w: c.width, h: c.height, quads: quadrants(c, 0, 0, c.width, c.height) };
}

async function raster(bytes: Uint8Array): Promise<HTMLCanvasElement> {
  const page = await (await pdfjsLib.getDocument({ data: bytes }).promise).getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const c = document.createElement('canvas');
  c.width = vp.width; c.height = vp.height;
  await page.render({ canvas: c, viewport: vp }).promise;
  return c;
}

async function bakeImage(src: string, w: number, h: number, pageRot = 0): Promise<HTMLCanvasElement> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  if (pageRot) page.setRotation(degrees(pageRot));
  await renderElementToPdfLib(new ImageElement(50, 70, w, h, 'p', src), {
    pdfDoc: doc, page, libs: { rgb, StandardFonts, degrees },
    h: 300, w: 300, W_orig: 300, H_orig: 300, totalRot: pageRot, cropOriginX: 0, cropOriginY: 0,
  });
  return raster(await doc.save());
}

describe('a photo with an EXIF orientation is exported as it is shown', () => {
  it('PRECONDITION: Chrome turns orientation 6 upright', async () => {
    const s = await shown(toDataUrl(tagged(photo(), 6)));
    expect([s.w, s.h]).toEqual([80, 120]);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('placed on a page, orientation %i', async (o) => {
    const src = toDataUrl(tagged(photo(), o));
    const s = await shown(src);
    expect(quadrants(await bakeImage(src, s.w, s.h), 50, 70, s.w, s.h)).toEqual(s.quads);
    expect(quadrants(await bakeImage(src, s.w, s.h, 90), 50, 70, s.w, s.h)).toEqual(s.quads);
  });

  it.each([1, 3, 6, 8])('opened as a document, orientation %i', async (o) => {
    const jpeg = tagged(photo(), o, true);
    const s = await shown(toDataUrl(jpeg));
    const loader = new DocumentLoader({} as never);
    const { bytes } = await loader.imagesToPdf([new File([jpeg as BlobPart], 'p.jpg', { type: 'image/jpeg' })]);
    const c = await raster(bytes);
    expect([c.width, c.height]).toEqual([s.w, s.h]);
    expect(quadrants(c, 0, 0, s.w, s.h)).toEqual(s.quads);
  });

  it.each([1, 3, 6, 8])('in a Word document exported to PDF, orientation %i', async (o) => {
    const src = toDataUrl(tagged(photo(), o));
    const s = await shown(src);
    // The size the editor shows, then none at all: the picture's own upright size.
    for (const [widthPt, heightPt] of [[s.w, s.h], [0, 0]]) {
      const image = { dataB64: src.split(',')[1], mime: 'image/jpeg' as const, widthPt, heightPt };
      const { bytes } = await docModelToPdfBytes({ paragraphs: [], blocks: [{ kind: 'image', image, anchorId: 0 }] });
      expect(quadrants(await raster(bytes), 72, 72, s.w, s.h)).toEqual(s.quads);
    }
  });
});
