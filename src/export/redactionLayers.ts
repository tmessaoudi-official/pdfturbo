/**
 * Renders a redaction-bearing page from separate PDF pages — source content, what a flatten drew into it,
 * overlays (the burn among them), source annotations — onto one canvas, in that order.
 *
 * Why separate. The burn used to be operators appended to the source page's own content stream, so its
 * place and its very existence depended on that stream ending cleanly. An unclosed `q` after a `cm` or a
 * clip moved or clipped it, an extra `Q` undid the wrapper, an unclosed hidden layer hid it, and a stream
 * cut inside a string swallowed it: the covered content was exported in clear. A page of our own cannot
 * inherit any of that. The order is the one pdf.js gives a single page (content, then what was appended
 * to it, then annotations), so an ordinary page keeps its pixels.
 *
 * What a flatten draws — a typed form value, an annotation's appearance — is appended to the source's stream by
 * pdf-lib, before the split, and was displaced the same way: out from under the burn, in clear. Hence
 * {@link watchFlattening}, which finds it, and {@link detachFlattened}, which takes it back out.
 *
 * Then {@link sealRedactions} makes the result independent of the source: inside a redaction every pixel
 * is the overlay layer's, and an overlay layer that is not opaque there is an error, never a file.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFArray, PDFContentStream, PDFName, type PDFObject } from '@cantoo/pdf-lib';
import { pointViewport } from '../utils/pointViewport';

/** A redaction did not cover its area. The export must stop: no file, and a message saying why. */
export class RedactionNotCoveredError extends Error {
  constructor() {
    super('a redaction does not cover its area in the rendered page');
    this.name = 'RedactionNotCoveredError';
  }
}

/** Four corners of a redaction, in order around it. */
export type Quad = ReadonlyArray<readonly [number, number]>;

/** What {@link renderRedactedLayers} needs to know about the document's pages. */
export interface RedactedLayers {
  /** Page 1 holds the source content, page 2 the overlays. The page numbers of the others, when there are any: */
  flattenedAt?: number;
  annotationsAt?: number;
  /** Each redaction as drawn, in the page's absolute user space. */
  redactions: Quad[];
}

type LibPage = import('@cantoo/pdf-lib').PDFPage;
type LibDoc = import('@cantoo/pdf-lib').PDFDocument;

/** Give `to` the same boxes, rotation and /UserUnit as `from`, copied as written so pdf.js reads one frame. */
export function copyPageFrame(from: LibPage, to: LibPage): void {
  for (const name of ['MediaBox', 'CropBox', 'Rotate', 'UserUnit']) {
    const key = PDFName.of(name);
    const value = from.node.getInheritableAttribute(key);
    if (value === undefined) to.node.delete(key);
    else to.node.set(key, value);
  }
}

function contentEntries(page: LibPage): PDFObject[] {
  const raw = page.node.get(PDFName.of('Contents'));
  const contents = page.node.context.lookup(raw);
  if (contents instanceof PDFArray) return contents.asArray();
  return raw ? [raw] : [];
}

/**
 * Call before a form or annotations are flattened into the pages of `doc`; the function returned tells, for each
 * page, which entries of its /Contents the flattening added. By identity, not by count: pdf-lib also puts a `q` and
 * a `Q` stream around the source's, and two pages may share one /Contents array.
 */
export function watchFlattening(doc: LibDoc): () => number[][] {
  const before = doc.getPages().map(page => new Set(contentEntries(page)));
  return () => {
    const { context } = doc;
    const wrapper = new Set<PDFObject>([context.getPushGraphicsStateContentStream(), context.getPopGraphicsStateContentStream()]);
    return doc.getPages().map((page, i) =>
      contentEntries(page).flatMap((entry, at) => (before[i].has(entry) || wrapper.has(entry) ? [] : [at])));
  };
}

/** Cut a stream a flatten wrote into its items: one `q … Q` each, with its layer's `BDC … EMC` around it if it has one. */
function flattenedItems(stream: PDFContentStream): string[] {
  const items: string[] = [];
  let depth = 0, item = '';
  for (const op of stream.getContentsString().split('\n')) {
    if (!op) continue;
    item += `${op}\n`;
    if (op === 'q' || op.endsWith(' BDC')) depth++;
    else if (op === 'Q' || op === 'EMC') depth--;
    if (depth === 0) { items.push(item); item = ''; }
  }
  if (item) throw new Error('a flattened item does not end');
  return items;
}

/**
 * Move the entries `at` of `page`'s /Contents ({@link watchFlattening}) onto a page of their own, added to `doc`
 * with `page`'s frame. Undefined when there is nothing to move.
 *
 * Each item becomes the appearance of an annotation as large as the page (`box`, the page view in user space),
 * because pdf.js draws each annotation from a clean state: an item's own drawing comes from the file as well, and
 * one that closes more states than it opened would move the items after it.
 */
export function detachFlattened(
  doc: LibDoc, page: LibPage, at: readonly number[], box: { x: number; y: number; width: number; height: number },
): LibPage | undefined {
  if (!at.length) return undefined;
  const { context } = doc;
  const contents = contentEntries(page), ours = new Set(at);
  page.node.set(PDFName.of('Contents'), context.obj(contents.filter((_, i) => !ours.has(i))));

  const rect = [box.x, box.y, box.x + box.width, box.y + box.height];
  const resources = page.node.getInheritableAttribute(PDFName.of('Resources'));
  const annots = PDFArray.withContext(context);
  for (const i of at) {
    const stream = context.lookup(contents[i]);
    if (!(stream instanceof PDFContentStream)) throw new Error('flattened content is not a stream of ours');
    for (const item of flattenedItems(stream)) {
      const form = context.stream(item, { Type: 'XObject', Subtype: 'Form', BBox: rect });
      if (resources) form.dict.set(PDFName.of('Resources'), resources);
      annots.push(context.register(context.obj({
        Type: 'Annot', Subtype: 'Stamp', Rect: rect, F: 4, AP: { N: context.register(form) },
      })));
    }
  }
  const flattened = doc.addPage();
  copyPageFrame(page, flattened);
  flattened.node.set(PDFName.of('Annots'), annots);
  return flattened;
}

function canvas2d(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas context');
  return { canvas, ctx };
}

/**
 * Inside every redaction, make `target` equal to the overlay layer.
 *
 * On an ordinary page this writes back the pixels already there. It bites when a source annotation
 * painted past its /Rect — pdf.js moves the rectangle of an Ink, Line, PolyLine or Polygon that has no
 * appearance onto its strokes — and so escaped the /Rect test of `stripRedactedAnnotations`.
 *
 * The outermost ring (a pixel whose centre is less than 1 px inside) may be partly transparent from
 * anti-aliasing; it is left alone, as it always was. Any deeper pixel that is not opaque means the burn
 * is not there: {@link RedactionNotCoveredError}.
 */
function sealRedactions(
  target: CanvasRenderingContext2D, overlay: CanvasRenderingContext2D, quads: ReadonlyArray<Quad>,
): void {
  for (const q of quads) {
    const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(target.canvas.width, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(target.canvas.height, Math.ceil(Math.max(...ys)));
    if (!(x1 > x0 && y1 > y0)) continue; // off the page, so nothing of it is shown
    // One inward half-plane per side. `turn` is the winding: a rotated page or a box drawn right to left flips it.
    const area = q.reduce((sum, [ax, ay], i) => { const [bx, by] = q[(i + 1) % 4]; return sum + ax * by - bx * ay; }, 0);
    if (Math.abs(area) < 1e-6) continue; // no area to cover
    const turn = Math.sign(area);
    const sides = q.map(([ax, ay], i) => {
      const [bx, by] = q[(i + 1) % 4];
      const len = Math.hypot(bx - ax, by - ay);
      return { nx: -turn * (by - ay) / len, ny: turn * (bx - ax) / len, ax, ay };
    });
    const w = x1 - x0, h = y1 - y0;
    const from = overlay.getImageData(x0, y0, w, h), to = target.getImageData(x0, y0, w, h);
    const src = new Uint32Array(from.data.buffer), dst = new Uint32Array(to.data.buffer);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const px = x0 + x + 0.5, py = y0 + y + 0.5;
        let depth = Infinity;
        for (const s of sides) depth = Math.min(depth, (px - s.ax) * s.nx + (py - s.ay) * s.ny);
        if (depth <= 0) continue;
        if (from.data[i * 4 + 3] === 255) dst[i] = src[i];
        else if (depth >= 1) throw new RedactionNotCoveredError();
      }
    }
    target.putImageData(to, x0, y0);
  }
}

/**
 * Render the layered document at `scale` pixels per point ({@link pointViewport}'s scale) and return the
 * composed canvas, already sealed.
 */
export async function renderRedactedLayers(
  renderDoc: PDFDocumentProxy, layers: RedactedLayers, scale: number,
): Promise<HTMLCanvasElement> {
  const contentPage = await renderDoc.getPage(1);
  const vp = pointViewport(contentPage, { scale });
  const width = Math.max(1, Math.round(vp.width)), height = Math.max(1, Math.round(vp.height));
  const clear = 'rgba(0,0,0,0)'; // pdf.js fills with white unless told otherwise

  // A canvas of its own: the composed one never sees a state the source content left behind. Its context is taken
  // here, before pdf.js would make it an opaque one: text on an opaque canvas can get coloured fringes.
  const { canvas: content } = canvas2d(width, height);
  await contentPage.render({ canvas: content, viewport: vp }).promise;

  const overlay = canvas2d(width, height);
  const overlayPage = await renderDoc.getPage(2);
  await overlayPage.render({ canvas: overlay.canvas, viewport: pointViewport(overlayPage, { scale }), background: clear }).promise;

  const out = canvas2d(width, height);
  // Straight onto the composed page, so an annotation that multiplies (a highlight) still sees the text under it.
  const renderOnto = async (pageNumber: number): Promise<void> => {
    const page = await renderDoc.getPage(pageNumber);
    await page.render({ canvas: out.canvas, viewport: pointViewport(page, { scale }), background: clear }).promise;
  };
  out.ctx.drawImage(content, 0, 0);
  content.width = content.height = 0;
  if (layers.flattenedAt) await renderOnto(layers.flattenedAt);
  out.ctx.drawImage(overlay.canvas, 0, 0);
  if (layers.annotationsAt) await renderOnto(layers.annotationsAt);

  sealRedactions(out.ctx, overlay.ctx, layers.redactions.map(q => q.map(([x, y]) => {
    const p = vp.convertToViewportPoint(x, y);
    return [p[0], p[1]] as const;
  })));
  overlay.canvas.width = overlay.canvas.height = 0;
  return out.canvas;
}
