/**
 * Where an annotation's appearance is drawn: its /BBox, under its /Matrix, fitted onto the annotation's /Rect. One rule
 * for the notes and the form fields the export draws into the page, the same as pdf.js uses for the editor. pdf-lib only
 * moves an appearance to the corner of /Rect, so a field whose appearance has other coordinates was printed beside the
 * place the editor shows it, and beside the redaction that covered it there.
 */
import { PDFArray, PDFName, PDFNumber, type PDFContext, type PDFObject, type PDFStream } from '@cantoo/pdf-lib';
import type { Matrix } from '../shared-kernel/geometry/matrix';

/** pdf.js `getTransformMatrix`: map the appearance's BBox, under its /Matrix, onto /Rect (§12.5.5, steps 1–2). */
export function appearanceTransform(
  rect: readonly number[], bbox: readonly number[], matrix: readonly number[],
): Matrix {
  const [a, b, c, d, e, f] = matrix;
  const xs: number[] = [], ys: number[] = [];
  for (const [x, y] of [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]]) {
    xs.push(a * x + c * y + e);
    ys.push(b * x + d * y + f);
  }
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  if (minX === maxX || minY === maxY) return [1, 0, 0, 1, rect[0], rect[1]];
  const xr = (rect[2] - rect[0]) / (maxX - minX);
  const yr = (rect[3] - rect[1]) / (maxY - minY);
  return [xr, 0, 0, yr, rect[0] - minX * xr, rect[1] - minY * yr];
}

/** `count` numbers of an array, or null when it is not one of exactly that. */
export function numbers(ctx: PDFContext, arr: PDFObject | undefined, count: number): number[] | null {
  if (!(arr instanceof PDFArray) || arr.size() !== count) return null;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const v = ctx.lookup(arr.get(i));
    if (!(v instanceof PDFNumber)) return null;
    out.push(v.asNumber());
  }
  return out;
}

/**
 * The matrix that draws `appearance` on `rect` (its lower left corner first).
 *
 * `Do` needs a Form XObject with a BBox; pdf.js reads the stream as a form whatever it declares, and defaults an absent or
 * invalid BBox to the rect's size and an invalid Matrix to identity. The stream belongs to a throwaway load of the
 * source, so it is safe to complete it.
 */
export function fitAppearance(ctx: PDFContext, appearance: PDFStream, rect: readonly number[]): Matrix {
  const { dict } = appearance;
  dict.set(PDFName.of('Subtype'), PDFName.of('Form'));
  let bbox = numbers(ctx, dict.lookup(PDFName.of('BBox')), 4);
  if (!bbox) {
    bbox = [0, 0, rect[2] - rect[0], rect[3] - rect[1]];
    dict.set(PDFName.of('BBox'), ctx.obj(bbox));
  }
  const matrix = numbers(ctx, dict.lookup(PDFName.of('Matrix')), 6);
  if (!matrix) dict.delete(PDFName.of('Matrix'));
  return appearanceTransform(rect, bbox, matrix ?? [1, 0, 0, 1, 0, 0]);
}
