/**
 * exportPipeline — pure shared helpers for PDF page assembly.
 *
 * Extracted from ExportService to eliminate the rotation/cropBox/watermark/ink
 * pipeline that was duplicated across downloadPDF, downloadPage, downloadPageAsImage,
 * and _rasterizePageWithRedactions.
 */

import * as pdfjsLib from 'pdfjs-dist';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString } from '@cantoo/pdf-lib';
import { renderElementToPdfLib, addUriLinkAnnotation, _rotateInElementSpace, type PdfRenderCtx } from './pdfElementRenderer';
import { copyPageFrame, detachFlattened, renderRedactedLayers, type Quad, type RedactedLayers } from './redactionLayers';
import { sanitizeLinkUrl } from '../utils/linkUrl';
import { transformPoint, hexToRgbValues, cosSinDeg, contentCropToPdfCropBox, redactionRectToPageSpace, rotatedElementFootprint } from '../utils/geometry';
import { dataUrlToUint8Array } from '../utils/binaryUtils';
import { watermarkTiles } from '../utils/watermarkDensity';
import type { PDFElement } from '../elements/annotationElement';
import type { DocumentPage, WatermarkSettings } from '../core/documentModel';
import type { InkLayer } from '../infra/inkLayer';
import type { IErrorReporter } from '../contracts/errorReporter';
import type { PdfLibOps, PdfLibDrawOps } from '../utils/pdfLibTypes';
import { drawOverlayLine, overlayMeasurer } from './arabicOverlay';
import { carryUndrawn } from './undrawn';
import { batesStampText, batesPosition, type BatesSettings } from './batesStamp';
import { isEnabled } from '../config/features';
import { carryLayers, copySourcePages } from './copySourcePages';
import { closePageContent } from './closeContent';
import { pointViewport, pageUserUnit } from '../utils/pointViewport';
import { withPdfjsAssets } from '../utils/pdfjsParams';

// ── Shared context for page overlay assembly ─────────────────────────────────

export interface BuildPageCtx {
  pdfDoc: import('@cantoo/pdf-lib').PDFDocument;
  page: import('@cantoo/pdf-lib').PDFPage;
  docPage: DocumentPage;
  elements: PDFElement[];
  pdfLib: PdfLibOps;
  userRot: number;
  sourceRot: number;
  watermark: WatermarkSettings;
  inkLayer: Pick<InkLayer, 'getStrokes'>;
  reportError: IErrorReporter;
  /** #61 Bates / page-number stamp; omitted or disabled = no stamp. */
  bates?: BatesSettings;
  /** 1-based full-document position of this page (for the stamp number). */
  pageNumber?: number;
  /** Full-document page count (for "N / total"). */
  pageCount?: number;
  /**
   * #QA-2026-06-23 — when true, skip the final `page.setCropBox` call only. The redaction
   * rasterizer sets this so it renders the FULL (uncropped) page and clips the canvas to the
   * crop window LAST — keeping the burn and content in one coordinate space so the burn can
   * never drift off the secret. All other overlay drawing is unchanged.
   */
  skipCropBox?: boolean;
  /**
   * Which entries of the page's /Contents an earlier flatten added (`watchFlattening`). Read by
   * {@link layerRedactedPage} alone, and REQUIRED there once a form or an annotation was flattened: left in the
   * source's stream, a covered value moves with whatever that stream leaves open.
   */
  flattened?: readonly number[];
}

// ── Pure geometry helper ─────────────────────────────────────────────────────

/** pdf.js's default when a page has no usable /MediaBox (`LETTER_SIZE_MEDIABOX`). */
const LETTER_BOX: readonly [number, number, number, number] = [0, 0, 612, 792];

/**
 * The page's nearest (inherited) box `key` as a normalised `[x0, y0, x1, y1]`, or null unless it is an
 * array of exactly four numbers with a positive area — pdf.js's `lookupNormalRect` plus the area check
 * in `Page.getBoundingBox`. Only the NEAREST value counts: an invalid box on the page does not fall
 * through to a valid one on an ancestor, in pdf.js or here.
 */
function readPageBox(
  page: import('@cantoo/pdf-lib').PDFPage, key: 'MediaBox' | 'CropBox',
): [number, number, number, number] | null {
  const ctx = page.node.context;
  const raw = page.node.getInheritableAttribute(PDFName.of(key));
  const arr = raw === undefined ? undefined : ctx.lookup(raw);
  if (!(arr instanceof PDFArray) || arr.size() !== 4) return null;
  const n: number[] = [];
  for (let i = 0; i < 4; i++) {
    const v = ctx.lookup(arr.get(i));
    if (!(v instanceof PDFNumber) || !Number.isFinite(v.asNumber())) return null;
    n.push(v.asNumber());
  }
  const box: [number, number, number, number] =
    [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
  return box[2] - box[0] > 0 && box[3] - box[1] > 0 ? box : null;
}

/**
 * The box pdf.js SHOWS for this page, in absolute user space — `Page.view` in
 * `pdf.worker.mjs:59361-59395` (6.5.438): a valid, non-empty /CropBox intersected with the /MediaBox;
 * the /MediaBox when there is no such CropBox or the two do not overlap; US Letter when the MediaBox
 * itself is unusable.
 *
 * Every editor coordinate is measured against that view, so this is the frame every export mapping must
 * use. It used to return pdf-lib's RAW /CropBox and, when pdf-lib threw on a malformed one, a box at
 * (0,0) — and on four shapes that made a redaction burn miss its secret (B1, 2026-09-26; pinned against
 * pdf.js itself in `tests/browser/cropbox-view-parity.browser.test.ts`).
 */
export function getPageCropBox(
  page: import('@cantoo/pdf-lib').PDFPage,
): { x: number; y: number; width: number; height: number } {
  const media = readPageBox(page, 'MediaBox') ?? LETTER_BOX;
  const crop = readPageBox(page, 'CropBox');
  let view = media;
  if (crop) {
    const x0 = Math.max(crop[0], media[0]), y0 = Math.max(crop[1], media[1]);
    const x1 = Math.min(crop[2], media[2]), y1 = Math.min(crop[3], media[3]);
    if (x1 - x0 > 0 && y1 - y0 > 0) view = [x0, y0, x1, y1];
  }
  return { x: view[0], y: view[1], width: view[2] - view[0], height: view[3] - view[1] };
}

/**
 * Does a source annotation's `/Rect` fall under a redaction, and so have to be removed before
 * the page is rasterized?
 *
 * pdf.js paints annotation appearance streams AFTER the page content and the redaction burn —
 * so an annotation over a redaction is repainted ON TOP of the burn and baked into the exported
 * pixels. That makes the "redacted" content plainly VISIBLE, not merely extractable, which is why
 * the whole annotation is dropped.
 *
 * `rect` is a PDF `/Rect` in ABSOLUTE user space (y-up); `redactions` and `pageTopY` must both
 * come from {@link redactionRectToPageSpace} / the page's `viewBox[3]`, i.e. x in absolute user
 * space and y measured down from the crop top — the same convention `imagePlacementRedacted`
 * and `isItemRedacted` use.
 *
 * Exported for direct testing. Trivial geometry, but the SAFETY depends on it.
 */
export function annotationRectRedacted(
  rect: readonly number[],
  redactions: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  pageTopY: number,
): boolean {
  if (redactions.length === 0) return false;
  const [x1, y1, x2, y2] = rect;
  if (![x1, y1, x2, y2].every(n => Number.isFinite(n))) return true; // unreadable → fail CLOSED
  // NORMALISE: a /Rect's corners may be stored in any order (the spec does not require
  // lower-left-first), and raw comparisons on a reversed pair FAIL OPEN — the annotation
  // genuinely overlaps yet is kept and repainted over the burn. Same defect shape as the
  // negative-height rect in `dropElementsUnderRedactions`, so it gets the same treatment.
  const xL = Math.min(x1, x2), xR = Math.max(x1, x2);
  // y-up user space → y-down from the crop top, matching the redaction rects' convention.
  const yTop = pageTopY - Math.max(y1, y2), yBot = pageTopY - Math.min(y1, y2);
  return redactions.some(r =>
    xL < r.x + r.width && xR > r.x && yTop < r.y + r.height && yBot > r.y);
}

/**
 * The `/Link` annotations on a page that may be carried onto its redaction raster (A4).
 *
 * `rasterizePageWithRedactions` replaces the page with one image, which drops every annotation. The
 * links worth keeping are re-created on the image page, and this decides which: only a `/Link`
 * whose action is `/S /URI`, whose URL passes {@link sanitizeLinkUrl}, and whose `/Rect` meets no
 * redaction. A link that fails any test, or that cannot be read, is simply not re-added — the
 * image page never had it, so skipping is the fail-closed direction. A `GoTo` link points into a
 * page structure that no longer exists and is skipped too.
 *
 * Only the rect and the URL are returned: the caller builds a FRESH annotation, so nothing else
 * the source dict carried (`/AA`, `/PA`, a `/Next` chain) rides into the output.
 *
 * `redactions` and `pageTopY` are in the convention of {@link annotationRectRedacted}.
 */
export function collectSafeUriLinks(
  page: import('@cantoo/pdf-lib').PDFPage,
  redactions: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  pageTopY: number,
): Array<{ rect: [number, number, number, number]; url: string }> {
  const out: Array<{ rect: [number, number, number, number]; url: string }> = [];
  let annots: PDFArray | undefined;
  try { annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray); } catch { return out; }
  if (!annots) return out;
  for (let i = 0; i < annots.size(); i++) {
    try {
      const dict = annots.lookupMaybe(i, PDFDict);
      // lookupMaybe, not get: a legal indirect /Subtype or /S would otherwise read as "12 0 R".
      if (!dict || dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() !== '/Link') continue;
      const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
      if (!action || action.lookupMaybe(PDFName.of('S'), PDFName)?.asString() !== '/URI') continue;
      const uri = action.lookupMaybe(PDFName.of('URI'), PDFString, PDFHexString);
      const url = uri ? sanitizeLinkUrl(uri.decodeText()) : null;
      if (!url) continue;
      const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
      if (!rectArr || rectArr.size() !== 4) continue;
      const [x1, y1, x2, y2] = [0, 1, 2, 3].map(k => rectArr.lookupMaybe(k, PDFNumber)?.asNumber() ?? NaN);
      if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
      const rect: [number, number, number, number] = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
      if (annotationRectRedacted(rect, redactions, pageTopY)) continue;
      out.push({ rect, url });
    } catch {
      continue; // unreadable → not re-added
    }
  }
  return out;
}

/**
 * Map a link `/Rect` (absolute user space of the rendered page) onto the redaction raster's image
 * page (A4), through the SAME steps the rasterizer uses for the crop clip: the pdf.js viewport's own
 * `convertToViewportPoint` (which carries rotation, scale and the CropBox origin), minus the clip
 * offset, divided by the scale, with y flipped. All four corners are mapped, so a rotated viewport
 * yields the right box. The result is clipped to the image page; `null` when nothing is left.
 */
export function mapLinkRectToRaster(
  rect: readonly number[],
  toCanvas: (x: number, y: number) => ArrayLike<number>,
  clipX: number,
  clipY: number,
  scale: number,
  outW: number,
  outH: number,
): { x: number; y: number; w: number; h: number } | null {
  const [x1, y1, x2, y2] = rect;
  const xs: number[] = [], ys: number[] = [];
  for (const [ux, uy] of [[x1, y1], [x2, y1], [x1, y2], [x2, y2]]) {
    const p = toCanvas(ux, uy);
    xs.push((p[0] - clipX) / scale);
    ys.push(outH - (p[1] - clipY) / scale);
  }
  const x0 = Math.max(0, Math.min(...xs)), xE = Math.min(outW, Math.max(...xs));
  const y0 = Math.max(0, Math.min(...ys)), yE = Math.min(outH, Math.max(...ys));
  if (!(xE > x0 && yE > y0)) return null;
  return { x: x0, y: y0, w: xE - x0, h: yE - y0 };
}

// ── Ink layer helper ─────────────────────────────────────────────────────────

export function renderInkForExport(
  inkLayer: Pick<InkLayer, 'getStrokes'>,
  pageId: string,
  W_orig: number,
  H_orig: number,
  totalRot: number,
  /**
   * Redaction rects on this page, in editor DISPLAY space — the same frame the ink strokes are
   * stored in. Omitted (or empty) → the baked layer is byte-identical to the pre-WS4-A output,
   * which is the path ~85% of pages take.
   *
   * WS4-A: the burn is drawn inside the element loop of {@link buildPageOverlays} and the ink layer
   * is stamped AFTER it, so a stroke crossing a redaction was composited ON TOP of the opaque box
   * and baked into the export — visibly readable, the same grade as the 2026-08-29 annotation leak
   * and worse than an extractable one. Clipping happens HERE, on the ink canvas, rather than at the
   * call site by dropping whole strokes: the covered pixels go and the rest of the same stroke
   * stays, which is why the guard carries an over-reach control.
   */
  redactions?: ReadonlyArray<{ x: number; y: number; width: number; height: number; rotation?: number }>,
): string | null {
  const strokes = inkLayer.getStrokes(pageId);
  if (!strokes.length) return null;

  const SCALE = 2;
  const c = document.createElement('canvas');
  c.width  = Math.round(W_orig * SCALE);
  c.height = Math.round(H_orig * SCALE);
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  /**
   * Display space → ink-canvas pixels. Strokes AND redaction rects both go through this one
   * function, so the clip cannot end up in a different frame from the ink it is clipping — the
   * lockstep is structural rather than a thing to remember. Every frame bug in this repo has been
   * two call sites that agreed until one of them was edited.
   */
  const toCanvas = (px: number, py: number): { x: number; y: number } => {
    const pdf = transformPoint(px, py, W_orig, H_orig, totalRot);
    return { x: pdf.x * SCALE, y: (H_orig - pdf.y) * SCALE };
  };

  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    ctx.save();
    ctx.beginPath();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = stroke.width * SCALE;
    if (stroke.type === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = stroke.color;
    }
    const pts = stroke.points.map(p => toCanvas(p.x, p.y));
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.restore();
  }

  // WS4-A — punch the redactions out of the finished ink. Done AFTER every stroke so an erase
  // stroke cannot re-open a hole in the clip, and with `destination-out` so the covered pixels are
  // removed rather than painted over: nothing downstream can recover them, and the burn shows
  // through as the burn rather than as a second black box of our own.
  if (redactions?.length) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    for (const r of redactions) {
      // All four corners, then the AABB. Rotations here are multiples of 90°, so the AABB IS the
      // rotated rect — no over-approximation. Normalising via min/max also absorbs a negative
      // width/height, which `interactionHandler.resize` can produce and which would otherwise make
      // `fillRect` a no-op and fail OPEN (the same negative-extent trap as `#bg-fill` and
      // `dropElementsUnderRedactions`).
      // WS4-B — the element's OWN rotation first (a rotated redaction protrudes from its stored
      // box), then the page's via `toCanvas`. Without the footprint the clip covers only the
      // upright box and ink under the protruding parts survives under the burn: the A fix would
      // have shipped with exactly the leak B exists to close, on the one path B does not reach.
      const fp = rotatedElementFootprint(r);
      const cs = [
        toCanvas(fp.x, fp.y), toCanvas(fp.x + fp.width, fp.y),
        toCanvas(fp.x, fp.y + fp.height), toCanvas(fp.x + fp.width, fp.y + fp.height),
      ];
      const x0 = Math.min(...cs.map(p => p.x)), x1 = Math.max(...cs.map(p => p.x));
      const y0 = Math.min(...cs.map(p => p.y)), y1 = Math.max(...cs.map(p => p.y));
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    ctx.restore();
  }

  const data = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 0) return c.toDataURL('image/png');
  }
  // Every stroke fell under a redaction → no image is stamped at all, which is the correct
  // degenerate case and not a special one: this early-out predates WS4-A.
  return null;
}

// ── Watermark helper ─────────────────────────────────────────────────────────

/**
 * Draw the watermark the editor shows (`watermarkPanel.drawOnCanvas`): the same copies, each turned
 * `angle` degrees CLOCKWISE about the middle of its baseline, on the page as the reader sees it. The page's
 * /Rotate turns whatever is drawn, so the copies are placed on the turned page and mapped back, as the
 * Bates stamp is; pdf-lib's `rotate` is counter-clockwise, hence `totalRot - angle`.
 */
export async function drawWatermarkOnPage(
  page: import('@cantoo/pdf-lib').PDFPage,
  W_orig: number,
  H_orig: number,
  cropOriginX: number,
  cropOriginY: number,
  watermark: WatermarkSettings,
  libs: PdfLibDrawOps,
  totalRot = 0,
): Promise<void> {
  const { rgb, degrees, pdfDoc, StandardFonts } = libs;
  const col = hexToRgbValues(watermark.color);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const textWidth = (await overlayMeasurer(pdfDoc, font, watermark.text))(watermark.text, watermark.fontSize);
  const swap = totalRot === 90 || totalRot === 270;
  const visW = swap ? H_orig : W_orig, visH = swap ? W_orig : H_orig;
  // From the middle of the baseline back to its start, along the turned line (y down).
  const { c, s } = cosSinDeg(watermark.angle);
  const backX = c * textWidth / 2, backY = s * textWidth / 2;
  for (const tile of watermarkTiles(textWidth, watermark.fontSize, visW, visH, watermark.density)) {
    const start = transformPoint(tile.x - backX, tile.y - backY, W_orig, H_orig, totalRot);
    await drawOverlayLine(pdfDoc, page, watermark.text, {
      x: cropOriginX + start.x,
      y: cropOriginY + start.y,
      size: watermark.fontSize,
      font,
      color: rgb(col.r, col.g, col.b),
      opacity: watermark.opacity,
      rotate: degrees(totalRot - watermark.angle),
    });
  }
}

// ── Bates / page-number helper ───────────────────────────────────────────────

export async function drawBatesOnPage(
  page: import('@cantoo/pdf-lib').PDFPage,
  W_orig: number,
  H_orig: number,
  cropOriginX: number,
  cropOriginY: number,
  bates: BatesSettings,
  pageNumber: number,
  pageCount: number,
  libs: PdfLibDrawOps,
  totalRot = 0,
): Promise<void> {
  const { rgb, pdfDoc, StandardFonts } = libs;
  const text = batesStampText(bates, pageNumber, pageCount);
  if (!text) return;
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const MARGIN = 24;
  const rot = ((totalRot % 360) + 360) % 360;

  // The user picks a corner of the VISUAL (rotated) page, so place the stamp in
  // the rotated frame (dims swapped for 90/270), then map that anchor back to
  // unrotated content space via transformPoint — the page's /Rotate re-rotates
  // the drawn text so it appears upright at the chosen corner (same mechanism
  // the element renderer uses). At rot=0 transformPoint is the identity y-flip,
  // so this is byte-identical to the pre-fix path (with or without a crop).
  const visW = (rot === 90 || rot === 270) ? H_orig : W_orig;
  const visH = (rot === 90 || rot === 270) ? W_orig : H_orig;
  // A stamp wider than the visible page between its side margins is drawn smaller so it stays on the page
  // (limits row 28); a stamp that fits keeps the chosen size, so its draw is unchanged.
  let fontSize = bates.fontSize;
  const widthAt = await overlayMeasurer(pdfDoc, font, text);
  let textWidth = widthAt(text, fontSize);
  const room = visW - 2 * MARGIN;
  if (room > 0 && textWidth > room) {
    fontSize = fontSize * room / textWidth;
    textWidth = widthAt(text, fontSize);
  }
  const { x: vx, y: vyUp } = batesPosition(bates.position, visW, visH, textWidth, fontSize, MARGIN);
  // batesPosition returns a y-UP baseline anchor in the visual box; convert to
  // display (y-down) for transformPoint, which maps display→content (y-up).
  const content = transformPoint(vx, visH - vyUp, W_orig, H_orig, rot);
  const col = hexToRgbValues(bates.color);
  await drawOverlayLine(pdfDoc, page, text, {
    x: cropOriginX + content.x,
    y: cropOriginY + content.y,
    size: fontSize,
    font,
    color: rgb(col.r, col.g, col.b),
  });
}

// ── Core pipeline: apply overlays to a pdf-lib page ─────────────────────────

export async function buildPageOverlays(ctx: BuildPageCtx): Promise<void> {
  const { pdfDoc, page, docPage, elements, pdfLib, userRot, sourceRot, watermark, inkLayer, reportError } = ctx;
  const { rgb, degrees, StandardFonts } = pdfLib;

  const totalRot = ((sourceRot + userRot) % 360 + 360) % 360;
  if (userRot) page.setRotation(degrees(totalRot));

  const cropBox = getPageCropBox(page);
  const { width: W_orig, height: H_orig, x: cropOriginX, y: cropOriginY } = cropBox;
  const w_eff = (totalRot === 90 || totalRot === 270) ? H_orig : W_orig;
  const h_eff = (totalRot === 90 || totalRot === 270) ? W_orig : H_orig;

  // #G23 crop: a user crop narrows the visible page to a sub-box. Elements + ink keep their
  // SOURCE-box coordinates (the CropBox clips them); the watermark + Bates use the cropped
  // "effective box" so they tile/anchor inside the crop. No crop → effBox === cropBox, so the
  // export is byte-identical to the pre-crop path.
  // #28 kill switch, honoured on the EXPORT path and not only in the UI. `main.ts` removes the
  // buttons when a flag is off, but crop and Bates state PERSISTS to IndexedDB and is restored on
  // load — so without these two gates a session created while the flag was on keeps being cropped
  // and stamped after the feature has been switched off. That makes the switch kill the button
  // rather than the feature, which is the opposite of what a kill switch is for, and it matters
  // most for crop: crop is destructive on a redaction-bearing page. Both flags default ON and an
  // undefined env reads as ON, so with stock configuration these are no-ops.
  const cropEnabled = isEnabled('crop');
  const effBox = (docPage.crop && cropEnabled) ? contentCropToPdfCropBox(docPage.crop, cropBox) : cropBox;

  const stamp = isEnabled('bates') && ctx.bates?.enabled && ctx.pageNumber !== undefined && ctx.pageCount !== undefined
    ? { bates: ctx.bates, number: ctx.pageNumber, count: ctx.pageCount } : undefined;
  if (elements.length > 0 || watermark.enabled || stamp || inkLayer.getStrokes(docPage.id).length > 0) closePageContent(page);

  const exportErrors: string[] = [];
  const exportErrorTypes = new Set<string>();
  for (const element of elements) {
    try {
      await renderElementToPdfLib(element, { pdfDoc, page, libs: { rgb, StandardFonts, degrees }, h: h_eff, w: w_eff, W_orig, H_orig, totalRot, cropOriginX, cropOriginY } satisfies PdfRenderCtx);
    } catch (e) {
      // Fail-CLOSED for redactions: a swallowed redaction render would leave the
      // source content it must destroy visible in the export (a security leak).
      // Better to abort the export than to ship an un-redacted page.
      if (element.type === 'redaction') throw e;
      exportErrors.push(`${element.type} (id ${element.id})`);
      exportErrorTypes.add(element.type);
    }
  }
  if (exportErrors.length > 0) {
    // Name the element type(s) so the user knows WHAT failed (not just a count).
    reportError.warn('toast.elementRenderFailed', { count: exportErrors.length, types: [...exportErrorTypes].join(', ') });
    reportError.silent(undefined, `Export render failed: ${exportErrors.join(', ')}`);
  }

  if (watermark.enabled) {
    await drawWatermarkOnPage(page, effBox.width, effBox.height, effBox.x, effBox.y, watermark, { rgb, degrees, pdfDoc, StandardFonts }, totalRot);
  }

  // WS4-A: ink is stamped after the burn, so it must be clipped to the redactions rather than
  // composited over them. The `pageId` check is DEFENSIVE and matches `stripRedactedAnnotations`
  // below: every current caller does pass this page's set, so resting on that was latent rather
  // than live — but a leak filter whose correctness depends on a comment about its callers is the
  // sibling-asymmetry shape this range has had to correct four times. [WS7 round 3, 2026-09-04]
  const inkDataUrl = renderInkForExport(
    inkLayer, docPage.id, W_orig, H_orig, totalRot,
    elements.filter(el => el.type === 'redaction' && el.pageId === docPage.id),
  );
  if (inkDataUrl) {
    const inkImg = await pdfDoc.embedPng(dataUrlToUint8Array(inkDataUrl));
    page.drawImage(inkImg, { x: cropOriginX, y: cropOriginY, width: W_orig, height: H_orig });
  }

  // #61 Bates / page number — drawn last so it sits above content; uses the
  // page's full-document position so single-page / range exports stay correct.
  if (stamp) {
    await drawBatesOnPage(page, effBox.width, effBox.height, effBox.x, effBox.y, stamp.bates, stamp.number, stamp.count, { rgb, degrees, pdfDoc, StandardFonts }, totalRot);
  }

  // #G23 crop: clip the page to the user crop. Applied LAST — after overlays draw in
  // source-box space — so element/ink positions are unaffected; the viewer then shows only
  // the crop window. The redaction rasterizer passes skipCropBox=true and clips the CANVAS
  // instead (so its full-page burn coords stay correct — #QA-2026-06-23).
  if (docPage.crop && cropEnabled && !ctx.skipCropBox) {
    page.setCropBox(effBox.x, effBox.y, effBox.width, effBox.height);
  }
}

// ── Redaction rasterizer ─────────────────────────────────────────────────────

/**
 * Remove every source annotation whose `/Rect` meets a redaction on this page.
 *
 * Operates on the pdf-lib page's `/Annots` array in place, before the page is serialised for
 * pdf.js. See {@link annotationRectRedacted} for why the whole annotation goes.
 *
 * Iterates BACKWARDS because `PDFArray.remove` shifts every later index down — a forward loop
 * skips the entry after each removal, which on two adjacent covered annotations would leave the
 * second one live. Fail-CLOSED on an unreadable `/Rect`: this page carries a redaction, so an
 * annotation we cannot place is one we cannot prove is safe.
 */
// oxlint-disable-next-line require-await -- kept async: both callers await it, and the pdf-lib classes it once imported lazily are now static imports
export async function stripRedactedAnnotations(
  page: import('@cantoo/pdf-lib').PDFPage,
  elements: PDFElement[],
  pageId: string,
  cropBox: { x: number; y: number; width: number; height: number },
  totalRot: number,
): Promise<void> {
  const viewBox = [cropBox.x, cropBox.y, cropBox.x + cropBox.width, cropBox.y + cropBox.height];
  const redactions = elements
    .filter(el => el.pageId === pageId && el.type === 'redaction')
    .map(el => redactionRectToPageSpace(
      el, viewBox, totalRot,
    ));
  if (redactions.length === 0) return;

  // Same throw-on-wrong-type caveat as below. If `/Annots` is present but is not an array we
  // cannot enumerate it, and this page carries a redaction — so drop the whole entry rather
  // than render annotations we could not test. Malformed and rare; over-approximating is the
  // safe direction, and it keeps a `catch` from degrading the thumbnail path to a plain
  // un-redacted raster (pageThumbnailPanel falls back to `generateThumbnail` on a null result).
  let annots: import('@cantoo/pdf-lib').PDFArray | undefined;
  try {
    annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  } catch {
    page.node.delete(PDFName.of('Annots'));
    return;
  }
  if (!annots) return;

  for (let i = annots.size() - 1; i >= 0; i--) {
    // The lookup is INSIDE the try: a wrong-TYPE entry (a bare number in /Annots, say) throws
    // exactly as a wrong-typed /Rect does. Left uncaught it propagated, and on the thumbnail
    // path a throw degrades to a plain UN-REDACTED raster — the degradation the wholesale
    // delete above exists to avoid. An entry we cannot read is one we cannot prove is safe.
    let dict: import('@cantoo/pdf-lib').PDFDict | undefined;
    try {
      dict = annots.lookupMaybe(i, PDFDict);
    } catch {
      annots.remove(i);
      continue;
    }
    // No dict (a dangling ref) → nothing renders, so leaving it cannot leak; skip rather than
    // remove, keeping this pass byte-neutral for anything it does not understand.
    if (!dict) continue;
    // `lookupMaybe` returns undefined only for an ABSENT or null object — on a present-but-
    // wrong-TYPE object it THROWS `UnexpectedObjectTypeError` (PDFContext.js:62-81). So a
    // malformed `/Rect` (a string, or `[0 0 100 /Foo]`) escapes the NaN path entirely. Catching
    // here and removing is what makes the "fail CLOSED" claim actually true for every shape,
    // rather than only for a missing or null rect.
    let redacted: boolean;
    try {
      const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
      const rect = rectArr && rectArr.size() === 4
        ? [0, 1, 2, 3].map(k => rectArr.lookupMaybe(k, PDFNumber)?.asNumber() ?? NaN)
        : [NaN, NaN, NaN, NaN];
      redacted = annotationRectRedacted(rect, redactions, viewBox[3]);
    } catch {
      redacted = true; // unreadable on a redacted page → cannot be proven safe
    }
    if (redacted) annots.remove(i);
  }
}

/** The layers of a split page, plus the two pages a caller may still need to read. */
export interface LayeredPage extends RedactedLayers {
  overlayPage: import('@cantoo/pdf-lib').PDFPage;
  /** The source annotations that survived the strip; undefined when the page has none left. */
  annotationPage?: import('@cantoo/pdf-lib').PDFPage;
}

/**
 * Split a redaction-bearing page — the only page of `ctx.pdfDoc` — into the ones {@link renderRedactedLayers}
 * paints one over the other: the source content alone, what a flatten drew into it (`ctx.flattened`), every
 * overlay (redactions included) in stacking order, and the source annotations clear of every redaction. Nothing of
 * ours stays in the source's stream, so nothing that stream leaves open, or cuts short, reaches the burn or moves
 * a covered value out from under it.
 *
 * Every page that carries a redaction and is about to be rasterised goes through here: the PDF exports by way
 * of {@link rasterizePageWithRedactions}, the page image and the thumbnail by way of `_applyOverlaysToPage`.
 */
export async function layerRedactedPage(ctx: BuildPageCtx): Promise<LayeredPage> {
  const { pdfDoc, page, docPage, sourceRot, userRot } = ctx;
  // A box with a negative width or height is drawn beside its place, while every filter reads it as the box between
  // its corners: burn that one.
  const elements = ctx.elements.map(el => {
    if (el.type !== 'redaction' || (el.width >= 0 && el.height >= 0)) return el;
    const upright = {
      x: Math.min(el.x, el.x + el.width), y: Math.min(el.y, el.y + el.height),
      width: Math.abs(el.width), height: Math.abs(el.height),
    };
    return Object.assign(Object.create(Object.getPrototypeOf(el) as object) as PDFElement, el, upright);
  });
  // Read before `buildPageOverlays`, which narrows the crop box and turns the page; the elements are in this frame.
  const view = getPageCropBox(page);
  const totalRot = ((sourceRot + userRot) % 360 + 360) % 360;
  // pdf.js paints annotations after the page, so one that meets a redaction goes, whole.
  await stripRedactedAnnotations(page, elements, docPage.id, view, totalRot);

  const overlayPage = pdfDoc.addPage();
  copyPageFrame(page, overlayPage);
  await buildPageOverlays({ ...ctx, elements, page: overlayPage });
  copyPageFrame(overlayPage, page);

  const flattenedAt = detachFlattened(pdfDoc, page, ctx.flattened ?? [], view) && pdfDoc.getPageCount();

  let annotationPage: LayeredPage['annotationPage'];
  const annotsKey = PDFName.of('Annots');
  const annots = page.node.get(annotsKey);
  if (annots) {
    page.node.delete(annotsKey);
    const list = pdfDoc.context.lookup(annots);
    if (list instanceof PDFArray && list.size() > 0) {
      annotationPage = pdfDoc.addPage();
      copyPageFrame(overlayPage, annotationPage);
      annotationPage.node.set(annotsKey, annots);
    }
  }

  const redactions = elements.filter(el => el.type === 'redaction' && el.pageId === docPage.id).map((el): Quad => {
    const cx = el.x + el.width / 2, cy = el.y + el.height / 2;
    return [[el.x, el.y], [el.x + el.width, el.y], [el.x + el.width, el.y + el.height], [el.x, el.y + el.height]].map(([px, py]) => {
      const r = _rotateInElementSpace(px, py, cx, cy, el.rotation ?? 0);
      const c = transformPoint(r.x, r.y, view.width, view.height, totalRot);
      return [view.x + c.x, view.y + c.y] as const;
    });
  });
  return { overlayPage, annotationPage, flattenedAt, annotationsAt: annotationPage && pdfDoc.getPageCount(), redactions };
}

/**
 * THE decision whether the assembly rebuilds a page as an image (`rasterizePageWithRedactions`) instead of copying
 * it: a source page carrying a redaction. A blank page is never rasterised (its redactions drop the covered
 * elements instead). One function, because the sign-rect prefill (limits row 16) must map onto whichever page the
 * signer will see, and two copies of this test agreeing by text is the drift this repo keeps shipping.
 */
export function pageIsRasterised(
  docPage: Pick<DocumentPage, 'id' | 'sourcePdfId'>,
  elements: ReadonlyArray<Pick<PDFElement, 'pageId' | 'type'>>,
): boolean {
  return docPage.sourcePdfId !== 'blank' && elements.some(el => el.pageId === docPage.id && el.type === 'redaction');
}

export async function rasterizePageWithRedactions(
  srcDoc: import('@cantoo/pdf-lib').PDFDocument,
  docPage: DocumentPage,
  elements: PDFElement[],
  targetPdfDoc: import('@cantoo/pdf-lib').PDFDocument,
  libs: PdfLibOps,
  watermark: WatermarkSettings,
  inkLayer: Pick<InkLayer, 'getStrokes'>,
  reportError: IErrorReporter,
  bates?: BatesSettings,
  pageNumber?: number,
  pageCount?: number,
  flattened?: BuildPageCtx['flattened'],
): Promise<void> {
  const { PDFDocument, rgb, StandardFonts } = await import('@cantoo/pdf-lib');
  void rgb; void StandardFonts;

  const tempDoc = await PDFDocument.create();
  // The layer settings travel too, or pdf.js rasterises a layer the source switches OFF (WS8 step 5).
  const { pages: [tempPage], ocProperties } = await copySourcePages(tempDoc, srcDoc, [docPage.sourcePageNum - 1]);
  tempDoc.addPage(tempPage);
  if (ocProperties) await carryLayers(tempDoc, ocProperties);

  const userRot  = docPage.rotation ?? 0;
  const srcRot   = tempPage.getRotation().angle as number;

  // ALL elements (redactions included) keep their array/stacking order: an overlay placed ON TOP of a
  // redaction renders above the burn (the user-requested behavior) while one placed under it stays under.
  // The burn is an OPAQUE filled rect (renderRedaction), so the SOURCE content beneath it is destroyed once
  // flattened. A redaction render failure is fail-CLOSED in buildPageOverlays (re-throws).
  const layers = await layerRedactedPage({
    pdfDoc: tempDoc,
    page: tempPage,
    docPage,
    elements,
    pdfLib: libs,
    userRot,
    sourceRot: srcRot,
    watermark,
    inkLayer,
    reportError,
    bates, pageNumber, pageCount,
    flattened,
    // Render the FULL (uncropped) page; the crop is applied as a canvas clip below so the
    // overlay/burn coords stay in full-page space (#QA-2026-06-23 leak fix).
    skipCropBox: true,
  });

  carryUndrawn(tempDoc, targetPdfDoc);

  const totalRot = ((srcRot + userRot) % 360 + 360) % 360;
  const cropBoxR = getPageCropBox(tempPage);
  const { width: W_orig, height: H_orig } = cropBoxR;
  const w_eff = (totalRot === 90 || totalRot === 270) ? H_orig : W_orig;
  const h_eff = (totalRot === 90 || totalRot === 270) ? W_orig : H_orig;

  const tempBytes  = await tempDoc.save({ useObjectStreams: false });
  const renderDoc  = await pdfjsLib.getDocument(withPdfjsAssets({ data: tempBytes })).promise;
  const renderPage = await renderDoc.getPage(1);
  // Pixels per POINT. The viewport is a points viewport, so a /UserUnit page multiplies the raster
  // scale by its UserUnit to keep 2 px per PHYSICAL point — every pixel↔point conversion below
  // (crop clip, link re-add) divides by this same SCALE, so they stay in one frame.
  const userUnit = pageUserUnit(renderPage);
  const SCALE = 2 * userUnit;
  const vp = pointViewport(renderPage, { scale: SCALE });

  // Throws rather than return a page whose redaction is not covered: no image page, so no file.
  let offscreen: HTMLCanvasElement;
  try {
    offscreen = await renderRedactedLayers(renderDoc, layers, SCALE);
  } finally {
    // #QA-2026-06-23 P2: release the pdf.js worker doc (doc.destroy() is a v6 no-op — the
    // loadingTask owns the worker). Matches the _compressLossy cleanup in exportService.
    const task = (renderDoc as { loadingTask?: { destroy?: () => Promise<void> } }).loadingTask;
    if (task && typeof task.destroy === 'function') void task.destroy().catch(() => {});
  }

  // #QA-2026-06-23 — apply the crop by clipping the rendered CANVAS (not via setCropBox before
  // render). Everything above is drawn in full-page coords matching the full render, so it can
  // never drift off its target; here we extract only the crop window. No crop → embed the full
  // canvas (byte-identical to the pre-fix uncropped path).
  let outCanvas: HTMLCanvasElement = offscreen;
  let outW = w_eff, outH = h_eff;
  // The clip offset is shared with the link re-add below (A4): one frame, never a second mapping.
  let clipX = 0, clipY = 0;
  // Same #28 gate as the vector path above — the raster path clips the CANVAS instead of setting
  // a CropBox, so it needs its own check or a disabled crop would still apply here.
  if (docPage.crop && isEnabled('crop')) {
    const effBox = contentCropToPdfCropBox(docPage.crop, cropBoxR);
    // Map the crop window's user-space corners to canvas pixels — convertToViewportPoint
    // applies the viewport's rotation + scale, so this is correct for /Rotate'd pages too.
    const [ax, ay] = vp.convertToViewportPoint(effBox.x, effBox.y);
    const [bx, by] = vp.convertToViewportPoint(effBox.x + effBox.width, effBox.y + effBox.height);
    clipX = Math.round(Math.min(ax, bx));
    clipY = Math.round(Math.min(ay, by));
    const clipW = Math.max(1, Math.round(Math.abs(bx - ax)));
    const clipH = Math.max(1, Math.round(Math.abs(by - ay)));
    const clip = document.createElement('canvas');
    clip.width = clipW;
    clip.height = clipH;
    const cctx = clip.getContext('2d') as CanvasRenderingContext2D;
    cctx.drawImage(offscreen, -clipX, -clipY);
    outCanvas = clip;
    outW = clipW / SCALE;
    outH = clipH / SCALE;
  }

  const pngBytes = await new Promise<Uint8Array>((resolve, reject) => {
    outCanvas.toBlob((blob) => {
      if (!blob) { reject(new Error('canvas toBlob failed')); return; }
      blob.arrayBuffer().then(ab => resolve(new Uint8Array(ab)), reject);
    }, 'image/png');
  });

  const pngImg  = await targetPdfDoc.embedPng(pngBytes);
  const newPage = targetPdfDoc.addPage([outW, outH]);
  newPage.drawImage(pngImg, { x: 0, y: 0, width: outW, height: outH });
  // The page is sized in points (the viewport is a points viewport); keep the source's /UserUnit so
  // it exports at the same physical size as its copied neighbours.
  if (userUnit !== 1) newPage.node.set(PDFName.of('UserUnit'), PDFNumber.of(userUnit));

  // A4 — the image page has no annotations, so every link would be lost. Re-create the SAFE ones:
  // the source links that survived the strip, then the overlay links renderText added. The redaction
  // test is re-run on every link, because an overlay text box stacked under a redaction still renders
  // here and still carries its link. Same redaction inputs as the strip (pristine CropBox — skipCropBox kept it so).
  const linkViewBox = [cropBoxR.x, cropBoxR.y, cropBoxR.x + cropBoxR.width, cropBoxR.y + cropBoxR.height];
  const linkRedactions = elements
    .filter(el => el.pageId === docPage.id && el.type === 'redaction')
    .map(el => redactionRectToPageSpace(el, linkViewBox, totalRot));
  for (const linkPage of [layers.annotationPage, layers.overlayPage]) {
    if (!linkPage) continue;
    for (const { rect, url } of collectSafeUriLinks(linkPage, linkRedactions, linkViewBox[3])) {
      const r = mapLinkRectToRaster(rect, (x, y) => vp.convertToViewportPoint(x, y), clipX, clipY, SCALE, outW, outH);
      if (r) addUriLinkAnnotation(newPage, targetPdfDoc.context, r, url);
    }
  }
}
