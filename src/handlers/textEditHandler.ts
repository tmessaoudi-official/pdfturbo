import { isPhoneUi } from '../utils/compactViewport';
import type { PDFDocument } from '@cantoo/pdf-lib';
import { loadPdfDocument } from '../utils/pdfLoadGuard';
import { RedactionElement } from '../elements/redactionElement';
import { TextElement } from '../elements/textElement';
import { AddElementCmd, MacroCmd } from '../core/historyManager';
import { findTextOpAt, findTextOpUnder, deleteTextAt, replaceTextAt, changeSizeAt, changeColorAt, addDecorationAt, fillColorToHex, getPageFontBaseName, getEditableTextAt, isPath3OnlyTarget, type TextStyle, type TextOpInfo } from '../utils/contentStreamEditor';
import { extractPsName, isArabicText, needsWordSpace, orderLineWords } from '../utils/flowDoc';
import { rowIsRtl } from '../shared-kernel/text/script';
import { t } from '../utils/i18n';
import { isEnabled } from '../config/features';
import type { IAppContext } from '../core/appContext';
import type { SourcePdf } from '../core/documentModel';
import { pointViewport } from '../utils/pointViewport';
import { canvasRatio } from '../utils/pageCanvas';

/** Extra reach (PDF pts) around a text item, so a click just beside a small word still finds it. */
const CLICK_REACH = 12;

/** Max distance (PDF pts) between a pdf.js item origin and a content-stream show op. */
const TRUE_EDIT_TOLERANCE = 3;

/**
 * Fully-resolved inputs for an overlay fallback (redaction cover + text box):
 * canvas-space geometry, sampled colors, and detected font properties. Computed
 * once (at click time for the no-match path, or at inline-editor-open time for
 * the commit-time true-edit-failure fallback) so the overlay can be emitted
 * later without re-reading the canvas.
 */
interface OverlayContext extends DisplayBox {
  pageId: string;
  bgColor: string;
  textColor: string;
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  text: string;
}

/** A text box as the editor's elements hold one: display space, top-left origin, turned by `rotation` about its centre. */
interface DisplayBox { annX: number; annY: number; w: number; h: number; rotation: number }

/** Convert a #RRGGBB hex string to a [0,1]-range RGB object, or null on failure. */
function hexToRgb01(hex: string): { r: number; g: number; b: number } | null {
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return null;
  return { r: parseInt(m[1], 16) / 255, g: parseInt(m[2], 16) / 255, b: parseInt(m[3], 16) / 255 };
}

/** Map a PostScript font name to a CSS font-family stack for the inline editor. */
function psNameToCssFontFamily(psName: string): string {
  if (/(times|roman|garamond|palatino)/i.test(psName) && !/sans/i.test(psName)) {
    return '"Times New Roman", Times, serif';
  }
  if (/(courier|mono|typewriter)/i.test(psName)) {
    return '"Courier New", Courier, monospace';
  }
  return 'Arial, Helvetica, sans-serif';
}

/** A pdf.js getTextContent item (the subset of fields the handler relies on). */
interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  /** pdf.js's direction for the item ('ltr' | 'rtl' | 'ttb'); absent on older fixtures. */
  dir?: string;
}

type Point = { x: number; y: number };

/** The directions of an item's baseline and of its up side, as unit vectors in PDF space. Level and upright by default. */
export function itemAxes(transform: number[]): { along: Point; up: Point } {
  const unit = (x: number, y: number, fallback: Point): Point => {
    const n = Math.hypot(x, y);
    return n > 0 ? { x: x / n, y: y / n } : fallback;
  };
  const along = unit(transform[0], transform[1], { x: 1, y: 0 });
  return { along, up: unit(transform[2], transform[3], { x: -along.y, y: along.x }) };
}

/** A point in an item's own frame: how far along its baseline, and how far above it. */
function inItemFrame(it: PdfTextItem, p: Point): Point {
  const { along, up } = itemAxes(it.transform);
  const dx = p.x - it.transform[4], dy = p.y - it.transform[5];
  return { x: dx * along.x + dy * along.y, y: dx * up.x + dy * up.y };
}

/**
 * The text item a click means: the one whose own box it is in, or nearest to. Ranking by the distance to the box's
 * CENTRE chose the short word of the line above over the long line the click was on, whose centre is far away.
 */
export function pickTextItem<T extends PdfTextItem>(items: T[], click: Point): T | null {
  let best: T | null = null;
  let bestRank = [Infinity, Infinity];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const { x, y } = inItemFrame(it, click);
    const w = Math.abs(it.width);
    const h = Math.abs(it.height);
    if (x < -CLICK_REACH || x > Math.max(w, 20) + CLICK_REACH || y < -CLICK_REACH || y > Math.max(h, 8) + CLICK_REACH) continue;
    // Glyphs reach from the descenders to the caps, not from the baseline to the full height.
    const outside = Math.hypot(Math.max(-x, 0, x - w), Math.max(-0.2 * h - y, 0, y - 0.8 * h));
    const toCentre = Math.hypot(x - w / 2, y - 0.3 * h);
    if (outside < bestRank[0] || (outside === bestRank[0] && toCentre < bestRank[1])) {
      best = it;
      bestRank = [outside, toCentre];
    }
  }
  return best;
}

/**
 * Where a box of text that stands on a baseline is DISPLAYED: through the viewport, so the page rotation and a crop
 * origin count. The element is level at the box's centre and turned to the baseline, as the text is.
 */
function displayBox(
  viewport: { convertToViewportPoint(x: number, y: number): number[] },
  origin: Point, transform: number[], w: number, h: number,
): DisplayBox {
  const { along, up } = itemAxes(transform);
  const show = (right: number, above: number): number[] =>
    viewport.convertToViewportPoint(origin.x + along.x * right + up.x * above, origin.y + along.y * right + up.y * above);
  const [x0, y0] = show(0, h / 2);
  const [x1, y1] = show(w, h / 2);
  const rotation = Math.round(Math.atan2(y1 - y0, x1 - x0) * (180 / Math.PI) * 100) / 100;
  return { annX: (x0 + x1) / 2 - w / 2, annY: (y0 + y1) / 2 - h / 2, w, h, rotation: rotation || 0 };
}

/** A contiguous same-baseline run, in pdf.js item space (x = transform[4], y = baseline transform[5]). */
export interface BaselineRun {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * An RTL run's text in reading order, with the word space the DOCX export would put between two words whose boxes are a
 * word apart (limits row 51): pdf.js puts that space in no item on a word-level producer (LibreOffice), so joining with
 * '' gave `النسخة2.5اليوم` for the typed `النسخة 2.5 اليوم`. Glyph-per-item rows abut (gap ≈ 0) and stay closed.
 */
function _rtlRunText(run: PdfTextItem[]): string {
  const { words } = orderLineWords(run.map(it => ({
    x: it.transform[4], width: Math.abs(it.width), rtl: it.dir === 'rtl', text: it.str,
    size: Math.hypot(it.transform[0], it.transform[1]) || Math.abs(it.height) || 12,
  })));
  let out = '';
  words.forEach((w, i) => {
    if (i > 0) {
      const p = words[i - 1];
      const gap = Math.max(p.x, w.x) - Math.min(p.x + p.width, w.x + w.width); // empty space between the boxes, either side
      if (needsWordSpace(gap, p, w)) out += ' ';
    }
    out += w.text;
  });
  return out;
}

/**
 * Re-assemble the contiguous, same-baseline, same-font run of text items that
 * contains the clicked item `best`, for use as the OVERLAY text + bounding box.
 *
 * Why: on glyph-positioned PDFs (all Arabic, kerned / justified Latin) pdf.js
 * emits ONE ITEM PER GLYPH, so a single clicked item carries ~one character while
 * the historic overlay floored its cover width to 40pt — the user saw a word-wide
 * redaction cover but a one-glyph editable box (G7, the #1 reported pain). This
 * returns the whole clicked word so the cover AND the text box span it.
 *
 * Scope: OVERLAY ONLY. The in-place content-stream edit path keeps receiving the
 * original single `best` item — re-clustering its target would corrupt the
 * position-matched content-stream surgery (its prefill is a separate gap, G8).
 *
 * Thresholds (relative to the clicked glyph's font size):
 *  - fontSize = hypot(transform[0], transform[1]); falls back to item height then
 *    12 when the text matrix has no scale (so geometry-free fixtures still work).
 *  - same baseline: |transform[5] − best.transform[5]| ≤ 0.3 × fontSize.
 *  - run break: an adjacent item is whitespace-only, OR the horizontal gap to it
 *    (next.x − (cur.x + cur.width)) ≥ 1.0 × fontSize — i.e. a real inter-word space.
 *
 * RTL (limits row 40): the run's TEXT is what the Arabic overlay renderer shapes, which needs LOGICAL order. pdf.js
 * returns a glyph-positioned RTL word as one item per glyph in VISUAL order and a split RTL line as several
 * logical-order items, so joining by ascending x reversed the word (measured on a Chrome PDF: 70 of 157 runs
 * reversed). A run holding an RTL item is put in reading order by flowDoc's `orderLineWords` — the DOCX export's
 * rule, presentation forms folded included; a run with none keeps page order, unchanged. The geometry (x, width)
 * is the run's box either way.
 */
export function clusterBaselineRun(items: PdfTextItem[], best: PdfTextItem): BaselineRun {
  const fontSize = Math.hypot(best.transform[0], best.transform[1]) || Math.abs(best.height) || 12;
  const baselineBand = 0.3 * fontSize;
  const gapBreak = 1.0 * fontSize;
  const baseY = best.transform[5];

  // Same baseline + same font, keeping whitespace markers so they can act as a
  // hard break. Sorted left → right (visual order).
  const sameLine = items
    .filter(it => it.fontName === best.fontName && Math.abs(it.transform[5] - baseY) <= baselineBand)
    .sort((a, b) => a.transform[4] - b.transform[4]);

  const bestIdx = sameLine.indexOf(best);
  // `best` always has content (callers guard `best.str.trim()`); if somehow
  // absent from the line set, fall back to the lone item.
  if (bestIdx === -1) {
    const w = Math.max(Math.abs(best.width), 0);
    return { text: best.str, x: best.transform[4], y: baseY, width: w, height: Math.abs(best.height) };
  }

  const adjacentGap = (left: PdfTextItem, right: PdfTextItem): number =>
    right.transform[4] - (left.transform[4] + Math.abs(left.width));

  // Extend left from best while the neighbour is non-blank and the gap is tight.
  let lo = bestIdx;
  while (lo > 0) {
    const prev = sameLine[lo - 1];
    if (!prev.str.trim() || adjacentGap(prev, sameLine[lo]) >= gapBreak) break;
    lo--;
  }
  // Extend right from best by the same rule.
  let hi = bestIdx;
  while (hi < sameLine.length - 1) {
    const next = sameLine[hi + 1];
    if (!next.str.trim() || adjacentGap(sameLine[hi], next) >= gapBreak) break;
    hi++;
  }

  const run = sameLine.slice(lo, hi + 1);
  const text = run.some(it => it.dir === 'rtl') ? _rtlRunText(run) : run.map(it => it.str).join('');
  const x = run[0].transform[4];
  const right = Math.max(...run.map(it => it.transform[4] + Math.abs(it.width)));
  const height = Math.max(...run.map(it => Math.abs(it.height)));
  return { text, x, y: baseY, width: right - x, height };
}

export class TextEditHandler {
  /** Commits the inline editor that is open, if one is. */
  private _leaveEditor: (() => void) | null = null;
  /** The edit being written into the source, from leaving its editor until the page shows it. */
  private _writing: Promise<void> | null = null;

  /**
   * Leave the open editor and give the edit under way, or null when there is none. Whatever reads the source's bytes or
   * the history waits for it: another click, an undo, an export.
   */
  finishEdit(): Promise<void> | null {
    this._leaveEditor?.();
    return this._writing;
  }

  async handleCanvasClick(e: MouseEvent, app: IAppContext): Promise<void> {
    const rect = app.ui.canvas.getBoundingClientRect();
    const canvasX = (e.clientX - rect.left) / app.zoomScale;
    const canvasY = (e.clientY - rect.top)  / app.zoomScale;
    await this._editAt(canvasX, canvasY, e, app);
  }

  /** `canvasX`/`canvasY`: the click in page points, from the top left of the page as displayed. */
  private async _editAt(canvasX: number, canvasY: number, e: MouseEvent, app: IAppContext): Promise<void> {
    const docPage = app.documentModel.currentPage;
    if (!docPage) return;
    const src = app.documentModel.sourcePdfs.get(docPage.sourcePdfId);
    if (!src) return;

    // This click left an editor whose edit replaces the bytes read below.
    const writing = this.finishEdit();
    if (writing) {
      await writing;
      if (app.documentModel.currentPage !== docPage || app.mode !== 'editText') return;
    }

    const userRot = docPage.rotation ?? 0;
    const page = await src.doc.getPage(docPage.sourcePageNum);
    const viewport = pointViewport(page, { scale: 1, rotation: (page.rotate + userRot) % 360 });

    // Map the click from displayed (viewport, top-left) space to PDF content
    // coords (bottom-left origin). viewport.convertToPdfPoint applies the page
    // rotation; the old `pdfY = pageH - canvasY` only held at rotation 0 and
    // left edit-text unable to find any text on a rotated page (R2) — the click
    // never matched the unrotated-content-space text-item transforms. canvasX/Y
    // are already at scale 1 (zoomScale divided out) and the viewport is built
    // at scale 1, so they are in viewport space.
    const [pdfX, pdfY] = viewport.convertToPdfPoint(canvasX, canvasY);

    const content = await page.getTextContent();
    const items = content.items as PdfTextItem[];
    const styles = content.styles as Record<string, { fontFamily: string }>;

    const best = pickTextItem(items, { x: pdfX, y: pdfY });

    // editText edits EXISTING source text ONLY: a click that lands on text
    // true-edits it (below). A blank-area click does NOT create a box — that was
    // the ISSUE-5 unification, which trapped the user in editText (elements are
    // pointer-events:none outside 'select'), leaving the dropped box unselectable
    // while every further click spawned another. New text is created with the
    // dedicated draw-to-place "Add Text" tool. Re-show the hint for feedback.
    if (!best) {
      app.reportError.info(isPhoneUi() ? 'phone.hint.editText' : 'toast.modeHint.editText');
      return;
    }

    // G7: re-assemble the contiguous same-baseline run around the clicked glyph.
    // pdf.js emits one item per glyph on glyph-positioned PDFs (all Arabic, kerned
    // Latin), so `best` alone is ~one character. The run drives the OVERLAY text +
    // cover only — the in-place true-edit path below still uses the single `best`
    // item (re-clustering it would corrupt the position-matched stream edit; G8).
    // The clustering reads x and y as along and up, so an item turned in its page stands for itself.
    const origin = { x: best.transform[4], y: best.transform[5] };
    const run = itemAxes(best.transform).along.x > 0.99
      ? clusterBaselineRun(items, best)
      : { text: best.str, ...origin, width: Math.abs(best.width), height: Math.abs(best.height) };

    // G7 Arabic pre-route (the user's exact #1 case): clicking Arabic source text
    // would open the inline editor pre-filled with ONE glyph, then refuse Arabic
    // at commit (replaceTextAt → overlay) and leave a one-glyph box under a 40pt
    // cover. Skip the editor: drop the clustered overlay (whole-word redaction
    // cover + editable text box) directly. The Arabic overlay renderer lays the
    // run out RTL correctly. Latin/in-place edits are unaffected.
    if (isArabicText(run.text)) {
      const arH = Math.max(run.height, 10);
      const arCtx = this._buildOverlayContext(app, {
        ...displayBox(viewport, run, best.transform, run.width, arH),
        pageId: docPage.id,
        fontName: best.fontName,
        pdfjsFontFamily: styles[best.fontName]?.fontFamily ?? '',
        fontSize: Math.round(Math.hypot(best.transform[0], best.transform[1])) || Math.round(arH * 0.82),
        text: run.text,
      });
      this._emitOverlay(app, arCtx);
      return;
    }

    // ── True edit first: content-stream surgery on the source PDF ──
    // The edit is computed from these bytes; the commit refuses it if the source moved on while the user typed (R5-1).
    const baseBytes = src.bytes;
    let open: (() => void) | null = null;
    try {
      const libDoc = await loadPdfDocument(baseBytes, { viewerCheck: 'source' });

      const pageIndex = docPage.sourcePageNum - 1;

      // The op that starts where the clicked item does — unless it is known to end before the click: pdf.js joins
      // several shows into one item, and splits one show into several items. The op the click is over is then found by
      // the stretch of baseline it covers, never by being the nearest one: a neighbour would be edited in its place.
      const clicked = inItemFrame(best, { x: pdfX, y: pdfY });
      const { along } = itemAxes(best.transform);
      const onBaseline = Math.min(Math.max(clicked.x, 0), Math.abs(best.width));
      const under = { x: origin.x + along.x * onBaseline, y: origin.y + along.y * onBaseline };
      const size = Math.hypot(best.transform[2], best.transform[3]) || Math.abs(best.height) || 12;
      const lengthOf = (span: NonNullable<TextOpInfo['span']>): number => Math.hypot(span.to.x - span.from.x, span.to.y - span.from.y);

      const atOrigin = findTextOpAt(libDoc, pageIndex, origin, TRUE_EDIT_TOLERANCE);
      const reaches = atOrigin && (!atOrigin.span || lengthOf(atOrigin.span) >= onBaseline);
      const hit = reaches ? atOrigin : findTextOpUnder(libDoc, pageIndex, under, 0.3 * size);
      const matchedOrigin = hit && hit !== atOrigin && hit.span ? hit.span.from : origin;
      // A3a: text inside a Form XObject IS editable in place when the edit is
      // Path-1/2-safe (the engine writes the XObject stream via writeBack). Only a
      // Path-3-only XObject font is treated as a MISS → overlay (Path-3-in-XObject
      // is refused until A3b). A page-stream hit is always accepted (as before).
      const target = hit && (!hit.inXObject || !isPath3OnlyTarget(libDoc, pageIndex, hit.fontKey, hit.xObjectName)) ? hit : null;

      // #28 kill-switch: with true-edit disabled, treat a hit as a miss → overlay.
      if (target && isEnabled('trueEdit')) {
        // G8: prefill the inline editor from the MATCHED content-stream op's own
        // decoded text — exactly what replaceTextAt(matchedOrigin, …) will replace
        // — NOT `best.str`. pdf.js splits a single Tj/TJ word into one item per
        // glyph, so `best.str` is often one character while the matched op holds
        // the whole word; prefilling `best.str` then in-place-editing the whole op
        // corrupted the word down to that glyph. When the op cannot be read
        // (null) the item's own text stands in for it only if the op draws that
        // item and no more; otherwise the click gets the overlay below.
        const editable = getEditableTextAt(libDoc, pageIndex, matchedOrigin, TRUE_EDIT_TOLERANCE);
        const sameText = matchedOrigin === origin &&
          (!target.span || Math.abs(lengthOf(target.span) - Math.abs(best.width)) <= 0.5 * size);
        const originalText = editable || (sameText ? best.str : null);
        if (originalText !== null) {
          const itemHeight = Math.max(Math.abs(best.height), 10);
          const itemWidth = Math.max(target.span ? lengthOf(target.span) : Math.abs(best.width), 40);
          open = () => this._openTrueEditInput(e, app, {
            libDoc,
            baseBytes,
            src,
            pageId: docPage.id,
            pageIndex,
            origin: matchedOrigin,
            fontName: best.fontName,
            fontKey: target.fontKey,
            pdfjsFontFamily: styles[best.fontName]?.fontFamily ?? '',
            originalText,
            fontSize: Math.hypot(best.transform[0], best.transform[1]) || target.fontSize || 12,
            box: displayBox(viewport, matchedOrigin, best.transform, itemWidth, itemHeight),
            target,
          });
        }
      }
    } catch {
      // Encrypted or unparseable source PDF — overlay fallback below.
    }

    // An editor that a quicker click opened meanwhile is left now, and its edit may have replaced the bytes read above.
    await this.finishEdit();
    if (app.documentModel.currentPage !== docPage || app.mode !== 'editText') return;
    if (src.bytes !== baseBytes) return this._editAt(canvasX, canvasY, e, app);
    if (open) { open(); return; }

    // G7: cover + text from the clustered baseline RUN (not the single clicked
    // glyph). On glyph-positioned PDFs `best.width` was floored to 40pt → a
    // word-wide cover with a one-glyph box; the run gives the true word extent.
    const w  = Math.max(run.width, 40);
    const h  = Math.max(run.height, 10);

    const detectedFontSize = Math.round(Math.hypot(best.transform[0], best.transform[1]));
    const fontSize = detectedFontSize >= 6 && detectedFontSize <= 144
      ? detectedFontSize
      : Math.max(8, Math.round(h * 0.82));

    const overlayCtx = this._buildOverlayContext(app, {
      ...displayBox(viewport, run, best.transform, w, h),
      pageId: docPage.id,
      fontName: best.fontName,
      pdfjsFontFamily: styles[best.fontName]?.fontFamily ?? '',
      fontSize,
      text: run.text,
    });
    this._emitOverlay(app, overlayCtx);
  }

  /**
   * Sample the canvas background + foreground colors and resolve font family /
   * weight for an overlay covering the given canvas-space rectangle. Pure
   * computation + one canvas read pass — produces the full OverlayContext used by
   * both the click-time no-match path and the commit-time true-edit-failure
   * fallback (A1).
   */
  private _buildOverlayContext(
    app: IAppContext,
    o: DisplayBox & {
      pageId: string; fontName: string; pdfjsFontFamily: string;
      fontSize: number; text: string;
    },
  ): OverlayContext {
    const { annX, annY, w, h, rotation } = o;

    // Sample background + foreground colors from the canvas in one pass.
    let bgColor = '#ffffff';
    let textColor = '#000000';
    const offscreen = document.createElement('canvas');
    offscreen.width = 1; offscreen.height = 1;
    const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
    if (offCtx) {
      const s = app.zoomScale;
      const px = canvasRatio(app.ui.canvas); // the samples are at positions on screen, the canvas may hold more pixels
      const INSET = 2;
      // Canvas pixel at a distance from the box's centre, along its own sides.
      const angle = rotation * (Math.PI / 180);
      const pixel = (right: number, down: number): Point => ({
        x: Math.round((annX + w / 2) * s + right * Math.cos(angle) - down * Math.sin(angle)),
        y: Math.round((annY + h / 2) * s + right * Math.sin(angle) + down * Math.cos(angle)),
      });
      const [halfW, halfH] = [(w * s) / 2 - INSET, (h * s) / 2 - INSET];
      const corners = [pixel(-halfW, -halfH), pixel(halfW, -halfH), pixel(-halfW, halfH), pixel(halfW, halfH)];
      let bgBrightness = -1;
      let bestRgb = { r: 255, g: 255, b: 255 };
      for (const pt of corners) {
        offCtx.drawImage(app.ui.canvas, Math.round(pt.x * px), Math.round(pt.y * px), 1, 1, 0, 0, 1, 1);
        const d = offCtx.getImageData(0, 0, 1, 1).data;
        const brightness = d[0] + d[1] + d[2];
        if (brightness > bgBrightness) { bgBrightness = brightness; bestRgb = { r: d[0], g: d[1], b: d[2] }; }
      }
      bgColor = `#${bestRgb.r.toString(16).padStart(2, '0')}${bestRgb.g.toString(16).padStart(2, '0')}${bestRgb.b.toString(16).padStart(2, '0')}`;
      const { x: cx, y: cy } = pixel(0, 0);
      const SAMPLE_R = 2;
      let darkestBrightness = 255 * 3 + 1;
      let darkestRgb = { r: 0, g: 0, b: 0 };
      for (let dx = -SAMPLE_R; dx <= SAMPLE_R; dx++) {
        for (let dy = -SAMPLE_R; dy <= SAMPLE_R; dy++) {
          offCtx.drawImage(app.ui.canvas, Math.round((cx + dx) * px), Math.round((cy + dy) * px), 1, 1, 0, 0, 1, 1);
          const d = offCtx.getImageData(0, 0, 1, 1).data;
          const brightness = d[0] + d[1] + d[2];
          if (brightness < darkestBrightness) { darkestBrightness = brightness; darkestRgb = { r: d[0], g: d[1], b: d[2] }; }
        }
      }
      if (bgBrightness - darkestBrightness > 80) {
        textColor = `#${darkestRgb.r.toString(16).padStart(2, '0')}${darkestRgb.g.toString(16).padStart(2, '0')}${darkestRgb.b.toString(16).padStart(2, '0')}`;
      }
    }

    // Detect font family from pdfjs styles and PS font name.
    const ff = o.pdfjsFontFamily.toLowerCase();
    const psNameOverlay = extractPsName(o.fontName).toLowerCase();
    let fontFamily = 'Arial';
    if (/times|roman/i.test(ff) || /times|roman/i.test(psNameOverlay)) {
      fontFamily = 'Times New Roman';
    } else if (/courier|typewriter/i.test(ff) || /cour|mono/i.test(psNameOverlay)) {
      fontFamily = 'Courier New';
    } else if (/helvetica/i.test(ff) || /helv/i.test(psNameOverlay)) {
      fontFamily = 'Helvetica';
    } else if (/georgia/i.test(ff) || /georgia/i.test(psNameOverlay)) {
      fontFamily = 'Georgia';
    } else if (/\bmono\b/i.test(ff)) {
      fontFamily = 'Courier New';
    } else if (/\bserif\b/i.test(ff)) {
      fontFamily = 'Times New Roman';
    }

    // Detect bold/italic: check both PS name and pdfjs CSS fontFamily string.
    const overlayCheck = `${extractPsName(o.fontName)} ${o.pdfjsFontFamily}`;
    const bold   = /bold|black|heavy|semibold|demibold/i.test(overlayCheck);
    const italic = /italic|oblique/i.test(overlayCheck);

    return {
      annX, annY, w, h, rotation,
      pageId: o.pageId,
      bgColor, textColor, fontFamily,
      fontSize: o.fontSize,
      bold, italic,
      text: o.text,
    };
  }

  /**
   * Build the redaction cover + text overlay from a resolved context and execute
   * it as a single undoable MacroCmd, then select the new text element.
   */
  private _emitOverlay(app: IAppContext, ctx: OverlayContext): void {
    const cover = new RedactionElement(ctx.annX - 2, ctx.annY - 2, ctx.w + 4, ctx.h + 4, ctx.pageId, ctx.bgColor);
    // The text box is 4 larger than the text; its own corner, not its centre, stays on the text's corner when turned.
    const angle = ctx.rotation * (Math.PI / 180);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const textEl = new TextElement(ctx.annX + 2 * (cos - sin) - 2, ctx.annY + 2 * (sin + cos) - 2, ctx.pageId, {
      width: ctx.w + 4,
      height: ctx.h + 4,
      fontSize: ctx.fontSize,
      color: ctx.textColor,
      fontFamily: ctx.fontFamily,
      bold: ctx.bold,
      italic: ctx.italic,
      // A right-to-left line hangs from its right edge, so a shortened word stays at the margin it was printed at.
      align: rowIsRtl([...ctx.text]) ? 'right' : 'left',
      // It stands in for one line of the page: a wider substitute font must not push its end onto the next line.
      multiline: false,
    });
    textEl.text = ctx.text;
    cover.rotation = ctx.rotation;
    textEl.rotation = ctx.rotation;

    app.historyManager.execute(new MacroCmd([
      new AddElementCmd(app.elements, cover),
      new AddElementCmd(app.elements, textEl),
    ]));
    app.autosave();
    app.setMode('select');
    app.selectElement(textEl);
    // Honest UX (#1): this text couldn't be edited IN PLACE (Arabic / subset or
    // CID font lacking the new glyph / Form XObject / encrypted source). It's now
    // an editable overlay drawn on top — tell the user so the fallback is never a
    // silent surprise. (Arabic overlays render correctly via the #3/#3b bidi path.)
    app.reportError.info('toast.trueEditOverlay');

    const freshInput = app.ui.container.querySelector(
      `[data-id='${textEl.id}'] input, [data-id='${textEl.id}'] textarea`
    ) as HTMLElement | null;
    freshInput?.focus();
  }

  /**
   * Floating inline editor for a true content-stream edit.
   * Enter / blur applies; emptying the text deletes it; Escape cancels.
   * Style changes (size, bold, italic, font family, color) are committed via
   * in-stream ops (changeSizeAt / changeColorAt) when possible, falling back
   * to a full text replacement with the new style.
   */
  private _openTrueEditInput(
    e: MouseEvent,
    app: IAppContext,
    opts: {
      libDoc: PDFDocument;
      /** The source bytes `libDoc` was loaded from — the base the commit checks (R5-1). */
      baseBytes: Uint8Array;
      src: SourcePdf;
      pageId: string;
      pageIndex: number;
      origin: { x: number; y: number };
      fontName: string;
      fontKey: string;
      pdfjsFontFamily: string;
      originalText: string;
      fontSize: number;
      /** Where the edited text is displayed. */
      box: DisplayBox;
      target: TextOpInfo;
    }
  ): void {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'true-edit-input';
    input.value = opts.originalText;
    input.setAttribute('aria-label', t('canvas.trueEditInput'));
    input.spellcheck = false;

    const zoom = app.zoomScale;
    // An iPhone zooms into a field whose text is under 16 px, and that zoom pushes the end of the box off the screen.
    const fontPx = Math.max(isPhoneUi() ? 16 : 10, Math.round(opts.fontSize * zoom));
    const psName     = extractPsName(opts.fontName);
    const baseFontName = getPageFontBaseName(opts.libDoc, opts.pageIndex, opts.fontKey);
    const combined = `${psName} ${opts.pdfjsFontFamily} ${baseFontName}`;
    const bold   = /bold|black|heavy|semibold|demibold/i.test(combined);
    const italic = /italic|oblique/i.test(combined);
    const fontFamily = psNameToCssFontFamily(combined);
    input.style.font = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${fontPx}px ${fontFamily}`;
    const textWidth = Math.max(160, Math.round(opts.originalText.length * fontPx * 0.6));
    input.style.minWidth = `${textWidth}px`;

    // A1: capture the overlay context NOW (geometry from the matched origin +
    // colors sampled from the canvas), while the original is still on screen. If
    // the true edit fails at commit time (replaceTextAt/deleteTextAt return false
    // — e.g. Type3 / invisible / vertical fonts that only A5 detects after the
    // editor opened), commit() falls back to this overlay instead of silently
    // discarding the user's typed change.
    const overlayContext = this._buildOverlayContext(app, {
      ...opts.box,
      pageId: opts.pageId,
      fontName: opts.fontName,
      pdfjsFontFamily: opts.pdfjsFontFamily,
      fontSize: Math.round(opts.fontSize),
      text: opts.originalText,
    });

    // Reflect detected font properties in the formatting toolbar while editing.
    const { ui } = app;
    const familyToSelect: Record<string, string> = {
      '"Times New Roman", Times, serif': 'Times New Roman',
      '"Courier New", Courier, monospace': 'Courier New',
      'Arial, Helvetica, sans-serif': 'Arial',
    };
    ui.boldBtn.classList.toggle('btn-active-fmt', bold);
    ui.boldBtn.setAttribute('aria-pressed', String(bold));
    ui.boldBtn.disabled = false;
    ui.italicBtn.classList.toggle('btn-active-fmt', italic);
    ui.italicBtn.setAttribute('aria-pressed', String(italic));
    ui.italicBtn.disabled = false;
    // B2: underline/strikethrough are ADD-only during a true edit (we don't detect a
    // pre-existing decoration), so they start OFF and, when toggled on, append a
    // standalone decoration that keeps the original font. Gated by the textDecor seam.
    const decoEnabled = isEnabled('textDecor');
    ui.underlineBtn.classList.remove('btn-active-fmt');
    ui.underlineBtn.setAttribute('aria-pressed', 'false');
    ui.underlineBtn.disabled = !decoEnabled;
    ui.strikeBtn.classList.remove('btn-active-fmt');
    ui.strikeBtn.setAttribute('aria-pressed', 'false');
    ui.strikeBtn.disabled = !decoEnabled;
    ui.fontSizeInput.value = String(Math.round(opts.fontSize));
    ui.fontSizeInput.disabled = false;
    ui.fontFamily.value = familyToSelect[fontFamily] ?? 'Arial';
    ui.fontFamily.disabled = false;

    // Snapshot originals for change-detection in commit().
    const originalBold       = bold;
    const originalItalic     = italic;
    const originalFontFamily = familyToSelect[fontFamily] ?? 'Arial';
    const originalFontSize   = Math.round(opts.fontSize);
    const detectedColorHex   = opts.target.fillColor ? (fillColorToHex(opts.target.fillColor) ?? '') : '';
    // Text that sets no plain colour (black by default, a spot colour) starts from the colour it shows.
    const originalColorHex   = detectedColorHex ? `#${detectedColorHex.toLowerCase()}` : overlayContext.textColor;
    const colorForDrawing    = ui.colorInput.value;
    ui.colorInput.value = originalColorHex;

    const rect = app.ui.canvas.getBoundingClientRect();
    const level = opts.box.rotation === 0;
    const left = level ? rect.left + opts.box.annX * zoom : e.clientX;
    input.style.left = `${left}px`;
    input.style.top = `${level ? rect.top + opts.box.annY * zoom - 4 : e.clientY - fontPx}px`;
    if (isPhoneUi()) {
      // The box is fixed, so nothing scrolls its end into view: it is kept between the edges of the screen, and longer
      // text scrolls inside it. The style does the sum, not this code, so it still holds after the phone is turned.
      const edge = (side: 'left' | 'right'): string => `max(8px, env(safe-area-inset-${side}))`;
      const width = `min(max(${textWidth}px, 10em), 100vw - ${edge('left')} - ${edge('right')})`;
      input.style.minWidth = '0';
      input.style.width = width;
      input.style.left = `clamp(${edge('left')}, ${left}px, 100vw - ${edge('right')} - ${width})`;
    }

    // B1: during a true content-stream edit nothing is a selected TextElement, so the
    // toolbar's Bold/Italic clicks route to FormattingService.toggleBold/Italic which
    // early-return — leaving `btn-active-fmt` (which commit() reads) frozen. Attach
    // session-local toggles so the buttons actually flip the bold/italic restyle state
    // while editing; removed on close so they never leak to element-formatting clicks.
    const toggleFmt = (b: HTMLButtonElement) => (): void => {
      const on = !b.classList.contains('btn-active-fmt');
      b.classList.toggle('btn-active-fmt', on);
      b.setAttribute('aria-pressed', String(on));
    };
    const onBoldClick = toggleFmt(ui.boldBtn);
    const onItalicClick = toggleFmt(ui.italicBtn);
    const onUnderlineClick = toggleFmt(ui.underlineBtn);
    const onStrikeClick = toggleFmt(ui.strikeBtn);
    ui.boldBtn.addEventListener('click', onBoldClick);
    ui.italicBtn.addEventListener('click', onItalicClick);
    ui.underlineBtn.addEventListener('click', onUnderlineClick);
    ui.strikeBtn.addEventListener('click', onStrikeClick);

    // The toolbar belongs to the edit while it is open, so going to one of these controls does not leave the editor.
    // A button leaves the focus in the text. A field or a picker takes it, and leaving THAT for anything else commits.
    const session = new AbortController();
    const { signal } = session;
    const buttons = [ui.boldBtn, ui.italicBtn, ui.underlineBtn, ui.strikeBtn, ui.colorEyedropperBtn, ui.colorSwatchRow];
    const fields = [ui.fontSizeInput, ui.fontFamily, ui.colorInput];
    // Some browsers give a pressed list or picker no focus, and then name no related target either.
    let pressingField = false;
    const onLeave = (ev: FocusEvent): void => {
      const to = ev.relatedTarget as Node | null;
      const stays = pressingField ||
        document.activeElement === ev.target || // the window lost the focus (a picker of the system), not the control
        to === input || [...buttons, ...fields].some(c => c.contains(to));
      if (!stays) commit();
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
      ev.stopPropagation();
      ev.preventDefault();
      if (ev.key === 'Enter') commit(); else close();
    };
    for (const b of buttons) b.addEventListener('mousedown', ev => { ev.preventDefault(); }, { signal });
    for (const f of fields) f.addEventListener('pointerdown', () => { pressingField = true; }, { signal });
    for (const c of [...buttons, ...fields]) c.addEventListener('focusout', onLeave, { signal });
    for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, () => { pressingField = false; }, { signal });
    for (const f of [ui.fontFamily, ui.colorInput]) f.addEventListener('change', () => { input.focus(); }, { signal });
    ui.fontSizeInput.addEventListener('keydown', onKey, { signal });

    const resetToolbar = () => {
      session.abort();
      ui.colorInput.value = colorForDrawing;
      ui.boldBtn.removeEventListener('click', onBoldClick);
      ui.italicBtn.removeEventListener('click', onItalicClick);
      ui.underlineBtn.removeEventListener('click', onUnderlineClick);
      ui.strikeBtn.removeEventListener('click', onStrikeClick);
      ui.boldBtn.disabled = true;
      ui.italicBtn.disabled = true;
      ui.underlineBtn.disabled = true;
      ui.strikeBtn.disabled = true;
      ui.fontSizeInput.disabled = true;
      ui.fontFamily.disabled = true;
      ui.boldBtn.classList.remove('btn-active-fmt');
      ui.italicBtn.classList.remove('btn-active-fmt');
      ui.underlineBtn.classList.remove('btn-active-fmt');
      ui.strikeBtn.classList.remove('btn-active-fmt');
      ui.boldBtn.setAttribute('aria-pressed', 'false');
      ui.italicBtn.setAttribute('aria-pressed', 'false');
      ui.underlineBtn.setAttribute('aria-pressed', 'false');
      ui.strikeBtn.setAttribute('aria-pressed', 'false');
    };

    let done = false;
    const close = () => {
      done = true;
      this._leaveEditor = null;
      input.remove();
      resetToolbar();
    };

    const commit = (): void => {
      if (done) return;
      const writing = write()
        .catch((err: unknown) => { app.reportError.error('toast.trueEditFailed', err); })
        .finally(() => { if (this._writing === writing) this._writing = null; });
      this._writing = writing;
    };

    /** Put the edit in the source. When it is refused the person is told: what they typed is not on the page. */
    const apply = async (newBytes: Uint8Array): Promise<boolean> => {
      if (await app._applySourcePdfEdit(opts.src, newBytes, opts.pageId, opts.baseBytes)) return true;
      // A failure has said so itself. A refusal, because the source moved on meanwhile, is silent.
      if (opts.src.bytes !== opts.baseBytes && app.documentModel.sourcePdfs.get(opts.src.id) === opts.src) app.reportError.warn('toast.trueEditFailed');
      return false;
    };

    const write = async (): Promise<void> => {
      const newText = input.value;

      // Snapshot toolbar state before close() resets the controls.
      const newBold       = ui.boldBtn.classList.contains('btn-active-fmt');
      const newItalic     = ui.italicBtn.classList.contains('btn-active-fmt');
      const newUnderline  = ui.underlineBtn.classList.contains('btn-active-fmt');
      const newStrike     = ui.strikeBtn.classList.contains('btn-active-fmt');
      const typedSize     = Math.round(parseFloat(ui.fontSizeInput.value));
      const newFontSize   = typedSize >= 1 ? typedSize : originalFontSize;
      const newFontFamily = ui.fontFamily.value || originalFontFamily;
      const newColorHex   = ui.colorInput.value;

      close();

      const textChanged    = newText !== opts.originalText;
      const sizeChanged    = newFontSize !== originalFontSize;
      const boldChanged    = newBold !== originalBold;
      const italicChanged  = newItalic !== originalItalic;
      const familyChanged  = newFontFamily !== originalFontFamily;
      const colorChanged   = newColorHex !== originalColorHex;
      const styleChanged   = sizeChanged || boldChanged || italicChanged || familyChanged || colorChanged;
      // B2: underline/strike are ADD-only (start OFF) → toggled-on == decoration to add.
      const decoAdded      = (newUnderline || newStrike) && isEnabled('textDecor');

      if (!textChanged && !styleChanged && !decoAdded) return;

      // B2: append the standalone decoration(s) to the (already-edited) doc, keeping the
      // original font — no Path-3 substitution. Non-fatal: a refused add leaves the line off.
      // `addDecorationAt` is false for a refused line (tilted text) AND for a failed Form XObject
      // write (TEST-2), so `missed` — a requested line that did not land — is reported, never dropped.
      const applyDecorations = async (): Promise<{ applied: boolean; missed: boolean }> => {
        let applied = false, missed = false;
        if (!decoAdded) return { applied, missed };
        const kinds = [...(newUnderline ? ['underline' as const] : []), ...(newStrike ? ['strikethrough' as const] : [])];
        for (const kind of kinds) {
          if (await addDecorationAt(opts.libDoc, opts.pageIndex, opts.origin, kind, TRUE_EDIT_TOLERANCE)) applied = true;
          else missed = true;
        }
        return { applied, missed };
      };

      // Delete: user cleared the text field.
      if (newText.trim() === '' && textChanged) {
        const ok = await deleteTextAt(opts.libDoc, opts.pageIndex, opts.origin, TRUE_EDIT_TOLERANCE, {
          adjustDecorations: isEnabled('textDecor'),
        });
        // Unlike the replace path below, this needs no overlay fallback: a cover over text still in the
        // file would hide it, not remove it. `deleteTextAt` returns false in two cases. Its `findTarget`
        // cannot miss here — `findTextOpAt` is literally `findTarget(...)?.target` and had to succeed on
        // this same `libDoc`, `pageIndex`, `origin` and tolerance for the editor to open, and nothing
        // mutates `libDoc` in between (the first mutating branch in commit). Nor does it carry
        // `replaceTextAt`'s Type3 / invisible / vertical font gates: blanking a show op draws nothing.
        // But a target inside a Form XObject is written by `setFormXObjectContent`, which reports a
        // failed write as false (TEST-2) — nothing reached the file, so say so.
        if (!ok) {
          app.reportError.warn('toast.trueEditFailed');
          return;
        }
        const newBytes = await opts.libDoc.save();
        if (await apply(newBytes)) {
          app.reportError.info('toast.trueTextDeleted');
        }
        return;
      }

      // Style-only, no text change, no bold/italic/family change → try in-stream ops.
      if (!textChanged && !boldChanged && !italicChanged && !familyChanged) {
        let allHandled = true;
        if (sizeChanged) {
          if (!await changeSizeAt(opts.libDoc, opts.pageIndex, opts.origin, newFontSize, TRUE_EDIT_TOLERANCE)) {
            allHandled = false;
          }
        }
        if (colorChanged && allHandled) {
          const rgb = hexToRgb01(newColorHex);
          if (!rgb || !await changeColorAt(opts.libDoc, opts.pageIndex, opts.origin, rgb, TRUE_EDIT_TOLERANCE)) {
            allHandled = false;
          }
        }
        if (allHandled) {
          const deco = await applyDecorations();
          // Nothing actually changed (decoration-only commit that the engine refused,
          // e.g. tilted text) → don't write a no-op revision, and say the edit did not apply.
          if (!sizeChanged && !colorChanged && !deco.applied) {
            if (deco.missed) app.reportError.warn('toast.trueEditFailed');
            return;
          }
          const newBytes = await opts.libDoc.save();
          if (await apply(newBytes)) {
            // One toast per commit: ToastQueue replaces an info/warn on screen at once, so a second one hides the first.
            if (deco.missed) app.reportError.warn('toast.trueEditDecorationSkipped');
            else app.reportError.info('toast.trueTextEdited');
          }
          return;
        }
        // Fall through: at least one in-stream op failed; use full replacement.
      }

      // Full replacement — build style when anything changed.
      const style: TextStyle | undefined = styleChanged ? {
        ...(sizeChanged   ? { fontSize:   newFontSize }   : {}),
        ...(boldChanged   ? { bold:        newBold }       : {}),
        ...(italicChanged ? { italic:      newItalic }     : {}),
        ...(familyChanged ? { fontFamily:  newFontFamily } : {}),
        ...(colorChanged  ? { color: hexToRgb01(newColorHex) ?? undefined } : {}),
      } : undefined;

      // Canvas-sampled glyph color: only used by the Path-3 redraw when the
      // in-stream fill can't be resolved (scn/Separation/spot) and no style
      // color was set — keeps spot-colored text from being recolored black.
      const sampledFallback = hexToRgb01(overlayContext.textColor) ?? undefined;
      const result = await replaceTextAt(opts.libDoc, opts.pageIndex, opts.origin, newText, TRUE_EDIT_TOLERANCE, style, sampledFallback, {
        adjustDecorations: isEnabled('textDecor'),
      });
      if (!result) {
        // A1: the true edit refused (e.g. Type3 / invisible / vertical font, or a
        // subset-font XObject). Don't silently drop the user's change — cover the
        // original with a redaction and place an editable text box carrying the
        // typed text, using the context captured when the editor opened.
        this._emitOverlay(app, { ...overlayContext, text: newText });
        return;
      }

      const deco = await applyDecorations();
      const newBytes = await opts.libDoc.save();
      if (await apply(newBytes)) {
        // Slice B: 'substituted' means a non-standard embedded font was redrawn in
        // a base-14 substitute — tell the user honestly. Path 1/2 (font kept) → the
        // plain edited toast.
        // One toast per commit (a second hides the first); a missed line keeps the substitution notice in its own.
        if (deco.missed) app.reportError.warn(result === 'substituted' ? 'toast.trueEditFontSubstitutedDecorationSkipped' : 'toast.trueEditDecorationSkipped');
        else app.reportError.info(result === 'substituted' ? 'toast.trueEditFontSubstituted' : 'toast.trueTextEdited');
      }
    };

    input.addEventListener('keydown', ev => {
      ev.stopPropagation();
      onKey(ev);
    });
    input.addEventListener('blur', onLeave);

    document.body.appendChild(input);
    this._leaveEditor = commit;
    input.focus();
    input.select();
  }
}
