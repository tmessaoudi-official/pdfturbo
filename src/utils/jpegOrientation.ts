/**
 * Drawing a JPEG the way a browser shows it.
 *
 * A camera stores the sensor's pixels as they are and says in the EXIF `Orientation` tag how to turn them. A browser
 * obeys the tag; a PDF reader ignores it. So the tag is read here and turned into the image's transform on the page —
 * the pixels are embedded untouched, nothing is decoded or compressed again.
 */
import {
  concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, toDegrees,
  type PDFImage, type PDFPage, type Rotation,
} from '@cantoo/pdf-lib';
import { cosSinDeg } from './geometry';

/** The EXIF orientation of a JPEG, 1 (as stored) to 8; 1 when there is none or it cannot be read. */
export function jpegOrientation(jpeg: Uint8Array): number {
  const v = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return 1;
  // Marker segments up to the scan; EXIF is an APP1 (FFE1) that starts "Exif\0\0" and holds a TIFF block.
  for (let at = 2; at + 4 <= v.byteLength && v.getUint8(at) === 0xff && v.getUint8(at + 1) !== 0xda; at += 2 + v.getUint16(at + 2)) {
    if (v.getUint8(at + 1) !== 0xe1 || at + 18 > v.byteLength) continue;
    if (v.getUint32(at + 4) !== 0x45786966 || v.getUint16(at + 8) !== 0) continue;
    return tiffOrientation(v, at + 10, Math.min(v.byteLength, at + 2 + v.getUint16(at + 2)));
  }
  return 1;
}

/** Tag 0x0112 of the first image directory of the TIFF block at `tiff`. */
function tiffOrientation(v: DataView, tiff: number, end: number): number {
  const little = v.getUint16(tiff) === 0x4949;
  if (!little && v.getUint16(tiff) !== 0x4d4d) return 1;
  const dir = tiff + v.getUint32(tiff + 4, little);
  if (dir + 2 > end) return 1;
  const count = v.getUint16(dir, little);
  for (let i = 0, at = dir + 2; i < count && at + 12 <= end; i++, at += 12) {
    if (v.getUint16(at, little) !== 0x0112) continue;
    const value = v.getUint16(at + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** Whether an orientation lays the stored rows out as columns, so width and height trade places. */
export function orientationSwapsSides(orientation: number): boolean {
  return orientation >= 5;
}

/**
 * The turn or flip of each orientation inside the unit square an image is drawn in (y up). 6, the usual phone
 * portrait, sends the stored top-left corner (0, 1) to the top right (1, 1).
 */
const UNIT_SQUARE: Record<number, [number, number, number, number, number, number]> = {
  2: [-1, 0, 0, 1, 1, 0],
  3: [-1, 0, 0, -1, 1, 1],
  4: [1, 0, 0, -1, 0, 1],
  5: [0, -1, -1, 0, 1, 1],
  6: [0, -1, 1, 0, 0, 1],
  7: [0, 1, 1, 0, 0, 0],
  8: [0, 1, -1, 0, 1, 0],
};

/** `page.drawImage` for an image to be shown at `orientation`; `box` is the upright picture's. */
export function drawOrientedImage(
  page: PDFPage, img: PDFImage, orientation: number,
  box: { x: number; y: number; width: number; height: number; rotate?: Rotation },
): void {
  const turn = UNIT_SQUARE[orientation];
  if (!turn) { page.drawImage(img, box); return; }
  const { c, s } = cosSinDeg(box.rotate ? toDegrees(box.rotate) : 0);
  const name = page.node.newXObject('Image', img.ref);
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(c * box.width, s * box.width, -s * box.height, c * box.height, box.x, box.y),
    concatTransformationMatrix(...turn),
    drawObject(name),
    popGraphicsState(),
  );
}
