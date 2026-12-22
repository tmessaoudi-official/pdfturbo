/**
 * ExportService — all PDF/image/docx/markdown export operations extracted from PDFTurboApp.
 *
 * Depends only on IExportContext (the narrow slice of app state it needs), not on the
 * concrete PDFTurboApp class, so it can be tested and evolved independently.
 */

import * as pdfjsLib from 'pdfjs-dist';
import { annotationRectRedacted, buildPageOverlays, layerRedactedPage, pageIsRasterised, rasterizePageWithRedactions, type BuildPageCtx, type LayeredPage } from './exportPipeline';
import { renderRedactedLayers, watchFlattening } from './redactionLayers';
import { resolveGoToDest, type DestDoc } from './linkDest';
import { flattenDocumentAnnotations } from './flattenAnnotations';
import { reconstructPage, bidiCellText, translateItemsToCropOrigin, assignHeadings, flattenOutline, applyRepeatedBands, pickImageMime, decomposeImageCtm, textElementsToFlowParagraphs, ocrTextToFlowDoc, interleaveByReadingOrder, isItemRedacted, resolveLinkAnchors, type FlowDoc, type FlowPage, type LinkTarget, type FlowImage, type FlowLinkRect, type FontInfoMap, type MarkedContentMarker, type OverlayTextLike, type RawTextItem, type RedactionRect, type RuleRect, type StructTreeNodeLike } from '../utils/flowDoc';
import { redactionRectToPageSpace, rotatedElementFootprint, type RotatableRect } from '../utils/geometry';
import { walkPageOps, type ImagePlacement } from './opStreamWalker';
import { FormHiddenTextFinder, type FormTextItem } from './formHiddenText';
import { encryptPdf } from './encryption';
import { isPdfLoadRefusal, loadPdfDocument } from '../utils/pdfLoadGuard';
import { viewerVerdict } from '../utils/viewerVerdict';
import { closePageContent } from './closeContent';
import { carryLayers, copySourcePages, ExportLayersConflictError, listedAnnots, resolveStandIns } from './copySourcePages';
import { pickSaveTarget, writeToHandle, type SaveTarget, type SaveFileType } from '../utils/fileSystemAccess';
import { buildTableGrid, gridToCsv, type TableGrid, type TableTextItem } from '../utils/tableExtract';
import { inferBorderlessGrid } from '../utils/borderlessTable';
import { stripDocMetadata, dpiToScale, clampDpi, clampQuality, COMPRESS_DPI_DEFAULT, COMPRESS_QUALITY_DEFAULT, type CompressOptions } from './compress';
import { downsampleImages, browserJpegReencode } from './imageDownsample';
import { buildXfdf, type XfdfAnnot } from '../utils/xfdf';
import { elementToXfdfAnnot, xfdfPageFrame } from './xfdfMapping';
import { collectFormWidgets, fieldsForExport } from './xfdfFields';
import { flowDocToDocxBlob, flowDocToMarkdown } from '../utils/flowDocWriters';
import { PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFTextField, type PDFForm } from '@cantoo/pdf-lib';
import type { PDFElement } from '../elements/annotationElement';
import type { TextElement } from '../elements/textElement';
import { textDrawnFootprint, type ArabicMeasurer } from './textExtent';
import { arabicMeasurer } from './arabicOverlay';
import { carryOutline, hasOutline, type OutputPage } from './outline';
import { prepareFieldAppearances } from './formAppearance';
import { flattenShown, placeWidgets } from './formWidgets';
import { cutNotes, undrawnChars } from './undrawn';
import type { DocumentModel, DocumentPage, SourcePdf } from '../core/documentModel';
import type { InkLayer, InkStroke } from '../infra/inkLayer';
import type { IErrorReporter } from '../contracts/errorReporter';
import type { IProgressManager } from '../contracts/progressManager';
import { pointViewport, pageUserUnit } from '../utils/pointViewport';
import { withPdfjsAssets } from '../utils/pdfjsParams';

// ── Context interface ────────────────────────────────────────────────────────

/** A page copied for one export, with its ink as it was then: the live ink layer is emptied when the document is left. */
interface DrawnPage extends DocumentPage {
  ink: InkStroke[];
}
const inkOf = (page: DrawnPage): Pick<InkLayer, 'getStrokes'> => ({ getStrokes: () => page.ink });

/** One export's view of the document — see `ExportService._snapshotNow`. */
interface ExportSnapshot {
  pages: DocumentPage[];
  elements: PDFElement[];
  sources: Map<string, SourcePdf>;
}
/** What is stamped on every page: the watermark and the page numbers. */
type PageMarks = Pick<DocumentModel, 'watermark' | 'bates'>;
interface DrawnSnapshot extends ExportSnapshot {
  pages: DrawnPage[];
  marks: PageMarks;
}

export interface IExportContext {
  documentModel: DocumentModel;
  elements: PDFElement[];
  reportError: IErrorReporter;
  progress: IProgressManager;
  currentFilename: string | null;
  exportPassword: { user: string; owner: string } | null;
  formValues: Record<string, Record<string, string>>;
  inkLayer: InkLayer;
  cleanEmptyTextElements(): void;
  renderCurrentPage(): Promise<void>;
  rebuildElementLayer(): void;
}

// ── Form-field fill (G14) ──────────────────────────────────────────────────

/**
 * Apply one persisted form value to its AcroForm field, dispatching on the
 * field's actual pdf-lib type (the value store is type-blind: a flat
 * `fieldName → string` map, no schema). String encoding per type:
 *   - text     : the raw string                               → setText
 *   - checkbox : the field's on-value when ticked, "" untick   → check / uncheck
 *   - radio    : the selected option's export (button) value   → select
 *   - dropdown : the selected export value                      → select
 *   - listbox  : selected export values joined by "\n" (multi)  → select([...])
 *
 * A name that does not resolve to a field (getField throws), or a field type
 * the lib cannot fill, is a silent no-op — never throws, never drops a value
 * onto the wrong field. Push-buttons and signatures carry no fillable value, so
 * they fall through here (and are excluded from the interactive overlay too).
 */
export function applyFormFieldValue(form: PDFForm, fieldName: string, value: string): boolean {
  let field;
  try {
    field = form.getField(fieldName);
  } catch {
    return true; // field missing in this source — there is no value to drop
  }
  try {
    if (field instanceof PDFTextField) {
      field.setText(value);
    } else if (field instanceof PDFCheckBox) {
      if (value) field.check();
      else field.uncheck();
    } else if (field instanceof PDFRadioGroup) {
      if (value) field.select(value);
      else field.clear();
    } else if (field instanceof PDFDropdown) {
      if (value) field.select(value);
      else field.clear();
    } else if (field instanceof PDFOptionList) {
      const opts = value === '' ? [] : value.split('\n');
      if (opts.length > 0) field.select(opts);
      else field.clear();
    }
    // else: push-button / signature / unknown — no fillable value.
    return true;
  } catch {
    // B1: a value that doesn't match the field's options (stale option, type
    // mismatch) must not abort the whole export — skip just this field, but
    // return false so the caller can surface the silently-dropped value.
    return false;
  }
}

// ── Save file types (#54/G19) ──────────────────────────────────────────────
// Advertised in the native Save dialog's type filter + reused as the Blob MIME
// for the anchor-download fallback, so every export path carries the right
// extension whichever save route the browser takes.
const SAVE_PDF: SaveFileType = { description: 'PDF document', mime: 'application/pdf', ext: '.pdf' };
const SAVE_PNG: SaveFileType = { description: 'PNG image', mime: 'image/png', ext: '.png' };
const SAVE_JPG: SaveFileType = { description: 'JPEG image', mime: 'image/jpeg', ext: '.jpg' };
const SAVE_CSV: SaveFileType = { description: 'CSV spreadsheet', mime: 'text/csv', ext: '.csv' };
const SAVE_XLSX: SaveFileType = {
  description: 'Excel workbook',
  mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ext: '.xlsx',
};

// ── Page-image export options (G20) ────────────────────────────────────────
export type ImageExportFormat = 'png' | 'jpeg';
export interface ImageExportOptions {
  /** Render scale → resolution. 2 ≈ 144 DPI (the historic default). Clamped to [1, 6] (~72–432 DPI). */
  scale?: number;
  /** Output encoding. 'png' (lossless, default) or 'jpeg' (smaller). */
  format?: ImageExportFormat;
  /** JPEG quality, ignored for PNG. Clamped to [0.5, 1]. Default 0.92. */
  quality?: number;
}
const IMG_SCALE_MIN = 1;
const IMG_SCALE_MAX = 6;
const IMG_QUALITY_MIN = 0.5;
const IMG_QUALITY_MAX = 1;
const IMG_DEFAULTS: Required<ImageExportOptions> = { scale: 2, format: 'png', quality: 0.92 };

/**
 * Does a source image XObject placement fall under a redaction, and so have to be kept out of the
 * flow (DOCX/MD/TXT) export?
 *
 * `ctm` is the placement's draw matrix from `walkPageOps`; `redactions` and `pageTopY` must both
 * come from {@link redactionRectToPageSpace} / the page's `viewBox[3]`, i.e. x in absolute user
 * space and y measured down from the crop top.
 *
 * Exported for direct testing. Trivial geometry, but the SAFETY depends on it — the same reason
 * {@link dropElementsUnderRedactions} is exported.
 */
export function imagePlacementRedacted(
  ctm: readonly number[],
  redactions: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  pageTopY: number,
): boolean {
  if (redactions.length === 0) return false;
  const [a, b, c, d, e, f] = ctm;
  // PDF paints an image XObject through the UNIT SQUARE, so the true footprint is that square
  // under the CTM. All four corners are transformed rather than reading |a|/|d| as the size:
  // for a rotated or sheared placement an |a|/|d| box is too SMALL, and under-dropping is the
  // one direction a leak filter must never err in. Over-approximating is safe here.
  const xs = [e, a + e, c + e, a + c + e];
  const ys = [f, b + f, d + f, b + d + f];
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  // y-up user space → y-down from the crop top, matching the redaction rects' convention.
  const yTop = pageTopY - Math.max(...ys), yBot = pageTopY - Math.min(...ys);
  return redactions.some(r =>
    x0 < r.x + r.width && x1 > r.x && yTop < r.y + r.height && yBot > r.y);
}

/**
 * Drop every non-redaction element whose box intersects a redaction on the same page, keeping the
 * redactions themselves. Used for BLANK pages, which have no source document to rasterise, so this is
 * the only way a redaction there can actually REMOVE rather than merely cover (see the call site).
 *
 * Intersection, not containment: a word only partly under the box still has part of itself hidden, so
 * leaving it would leak that part — the same rule `isItemRedacted` applies to source text.
 *
 * Both sides are tested by {@link rotatedElementFootprint}, not by the stored box: an element's own
 * `rotation` is applied when it is DRAWN but was not applied when it was TESTED until WS4-B, so a
 * rotated element could protrude into a redaction — or a rotated redaction cover an element — with
 * neither side noticing. That helper also does the negative-extent normalisation this used to do
 * inline (a negative width/height is reachable via `interactionHandler.resize` and would make the
 * raw comparisons fail OPEN).
 * Exported for direct testing; the geometry is trivial but the SAFETY depends on it.
 *
 * (This block sat ABOVE `imagePlacementRedacted`'s own jsdoc until 2026-09-04, so it documented
 * nothing — TypeScript attached it to no symbol and a reader at that line was reading the contract
 * of a different function. A casualty of the WS4-B edit.)
 */
export async function dropElementsUnderRedactions(pageElements: PDFElement[]): Promise<PDFElement[]> {
  const reds = pageElements.filter(el => el.type === 'redaction');
  if (reds.length === 0) return pageElements;
  // NORMALISE before testing. A negative width/height is reachable (`interactionHandler.resize` can
  // produce one when an element sits past the canvas edge) and would make the raw comparisons FAIL OPEN —
  // the footprint genuinely overlaps, yet the element is kept and drawn as live text. Same defect shape as
  // the `#bg-fill` negative-height rect in § Gotchas, so it gets the same treatment.
  // WS4-B — the footprint, not the stored box: an element's `rotation` is applied when it is
  // drawn but was never applied when it was tested, so a rotated element could protrude into a
  // redaction (or a rotated redaction could cover an element) with neither side noticing.
  // `rotatedElementFootprint` also does the negative-extent normalisation this used to do inline.
  const box = (e: RotatableRect) => {
    const f = rotatedElementFootprint(e);
    return { x0: f.x, x1: f.x + f.width, y0: f.y, y1: f.y + f.height };
  };
  const redBoxes = reds.map(box);
  // A5 — a TEXT element is tested where its lines are DRAWN, not by its stored box: the box has a
  // fixed height and the bake never clips, so a second row already lands below it.
  // See `textExtent.ts`. Arabic lines are measured with the bake's own font; the font is embedded
  // into a throwaway document, created only when an Arabic line is actually met.
  let measurer: ReturnType<ArabicMeasurer> | null = null;
  const loadArabic: ArabicMeasurer = () => (measurer ??=
    import('@cantoo/pdf-lib').then(m => m.PDFDocument.create()).then(arabicMeasurer));
  const kept: PDFElement[] = [];
  for (const el of pageElements) {
    if (el.type === 'redaction') { kept.push(el); continue; }
    let e = box(el);
    if (el.type === 'text') {
      const f = await textDrawnFootprint(el as TextElement, loadArabic);
      e = { x0: f.x, x1: f.x + f.width, y0: f.y, y1: f.y + f.height };
    }
    if (!redBoxes.some(r => e.x0 < r.x1 && e.x1 > r.x0 && e.y0 < r.y1 && e.y1 > r.y0)) kept.push(el);
  }
  return kept;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Human-readable byte size for toast messages (e.g. "1.2 MB", "840 KB"). */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Encode a canvas as JPEG bytes at the given quality (#60 lossy compress). */
function canvasToJpegBytes(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) { reject(new Error('JPEG encode failed')); return; }
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf))).catch(reject);
      },
      'image/jpeg',
      quality,
    );
  });
}
const SAVE_DOCX: SaveFileType = {
  description: 'Word document',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ext: '.docx',
};

// ── ExportService ────────────────────────────────────────────────────────────

/** A load-guard refusal gets its own message: it is deterministic, so the caller's "failed" would invite a
 * retry that can never succeed (WS7 round 15). Any other failure keeps the caller's key. */
function failureKey(err: unknown, fallback: string): string {
  if (err instanceof Error && err.name === 'ExportLayersConflictError') return 'toast.exportLayersConflict';
  if (err instanceof Error && err.name === 'ExportResourcesUnreadableError') return 'toast.exportResourcesUnreadable';
  if (err instanceof Error && err.name === 'RedactionNotCoveredError') return 'toast.redactionNotCovered';
  return isPdfLoadRefusal(err) ? 'toast.pdfLoadRefused' : fallback;
}

/** Add the page a blank document page stands for: its own size, painted white. */
function addBlankPage(
  pdfDoc: BuildPageCtx['pdfDoc'], docPage: DocumentPage, rgb: BuildPageCtx['pdfLib']['rgb'],
): BuildPageCtx['page'] {
  const width = docPage.blankWidth ?? 595, height = docPage.blankHeight ?? 842;
  const page = pdfDoc.addPage([width, height]);
  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1), borderWidth: 0 });
  return page;
}

export class ExportService {
  constructor(private readonly _ctx: IExportContext) {}

  // ── Public export entry points ───────────────────────────────────────────

  /**
   * The document as it is NOW: the page list and the element list, copied TOGETHER, and each page and element
   * copied too. Both arrays are live — `closeDocument` empties the element array in place, an undo splices either —
   * so an export that read them across its awaits saw a redaction vanish mid-export and copied the redacted page as
   * vector text (M2 panel round 2). Taking one list and reading the other live was the same leak by another route:
   * a page delete undone mid-export came back WITHOUT the redaction the element copy never held (M2R3-1). And the
   * undo commands write the page or element object itself (`RotatePageCmd`, `SetPageCropCmd`, `MoveResizeCmd`,
   * `RotateElementCmd`, `TransformAnnotationsCmd`), so a copy of the arrays alone still let an in-place undo reach a
   * running export, pairing one state's page rotation with the other's boxes (M2 panel round 3).
   *
   * Every export takes ONE snapshot, synchronously, before any await that follows its last user-visible check, and
   * reads only it. One level deep is enough: every command REPLACES a nested value (`crop`, `points`) rather than
   * editing it, and the crop is copied anyway. An element keeps its prototype, so `instanceof` and its methods work.
   * The source PDFs too (M2 round 4, R4-1): `ReplaceSourcePdfBytesCmd` writes `bytes` and `doc` on the live source
   * object, so a true-edit delete undone mid-export put the deleted text back into a file whose element copy no longer
   * held the redaction removed after the edit. A shallow copy holds, because the command REPLACES both fields.
   * The form values are copied at the same moment by the exports that write them (`_formValuesNow`), and an export that
   * draws pages takes the ink, the watermark and the page-number settings with them (`_drawnSnapshotNow`). The Lock PDF password is forgotten with the document it
   * was set for, so every export reads it in the same step as its snapshot and hands it to `_saveForExport`; read at the
   * end, a document left mid-export was written with no password. The file name (`_exportBaseName`) is read before any
   * await too: at the end it is the name of whatever document is open by then.
   */
  private _snapshotNow(): ExportSnapshot {
    const { pages, sourcePdfs } = this._ctx.documentModel;
    return {
      pages: pages.map(p => (p.crop ? { ...p, crop: { ...p.crop } } : { ...p })),
      elements: this._ctx.elements.map(el => Object.assign(Object.create(Object.getPrototypeOf(el) as object) as PDFElement, el)),
      sources: new Map([...sourcePdfs].map(([id, src]) => [id, { ...src }])),
    };
  }

  /**
   * The form values as they are NOW. Taken together with `_snapshotNow`, for the same reason: opening another document
   * replaces them and an undo edits them in place, and an export that read them once its sources had loaded saved the
   * original value of a field the user had cleared.
   */
  private _formValuesNow(): IExportContext['formValues'] {
    return Object.fromEntries(Object.entries(this._ctx.formValues).map(([id, values]) => [id, { ...values }]));
  }

  /**
   * `_snapshotNow` for an export that draws the pages: each one carries its ink, which leaving the document clears, and the
   * watermark and page numbers are those of now. Read page by page, they were missing from the pages still to come when the
   * document was closed mid-export, and those of the next document when another was opened.
   */
  private _drawnSnapshotNow(): DrawnSnapshot {
    const snap = this._snapshotNow();
    const { watermark, bates } = this._ctx.documentModel;
    return {
      ...snap,
      pages: snap.pages.map(p => ({ ...p, ink: this._ctx.inkLayer.getStrokes(p.id).map(s => ({ ...s })) })),
      marks: { watermark: { ...watermark }, bates: { ...bates } },
    };
  }

  async downloadPDF(): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    if (!documentModel.pageCount) return;
    const filename = this._exportBaseName() + '-edited.pdf';
    // #54: acquire the save target within the click's activation window, BEFORE
    // the slow assembly — showSaveFilePicker requires transient user activation.
    // 'cancelled' (user dismissed the dialog) is a silent no-op; 'download' is
    // the fallback for browsers without the File System Access API.
    const target = await pickSaveTarget(filename);
    if (target === 'cancelled') return;
    this._ctx.cleanEmptyTextElements();
    const _prog = progress.begin('progress.generatingPdf');
    try {
      const lock = this._ctx.exportPassword;
      const pdfDoc = await this._assemblePdfDoc(
        (done, total) => _prog.setFraction(total ? done / total : null),
        undefined,
        { cleanMetadata: true },
      );
      // Pages assembled; the final save/encrypt step has no page granularity.
      _prog.setFraction(null);
      const bytes = await this._saveForExport(pdfDoc, lock);
      await this._saveBytesTo(target, bytes, filename);
      if (target === 'download') reportError.info('toast.pdfDownloaded');
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error(failureKey(err, 'toast.pdfExportFailed'), err);
      _prog.failed();
    } finally {
      await this._ctx.renderCurrentPage();
      this._ctx.rebuildElementLayer();
    }
  }

  /**
   * Extract the given pages (0-based document indices, in the supplied order)
   * into a new PDF with all edits/overlays baked in, then save it (native picker
   * or download). Out-of-range indices are dropped; empty selection warns. #59.
   */
  async downloadPageRange(indices: number[]): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    // The SELECTION is fixed here, before the picker; `_assemblePdfDoc` exports each selected page as its snapshot
    // has it, by id — so a page deleted while the dialog is open drops out rather than the indices retargeting.
    const pages = indices
      .map(i => documentModel.pages[i])
      .filter((p): p is NonNullable<typeof p> => !!p);
    if (!pages.length) { reportError.warn('toast.extractNoPages'); return; }
    const filename = `${this._exportBaseName()}-extract.pdf`;
    const target = await pickSaveTarget(filename);
    if (target === 'cancelled') return;
    this._ctx.cleanEmptyTextElements();
    const _prog = progress.begin('progress.generatingPdf');
    try {
      const lock = this._ctx.exportPassword;
      const pdfDoc = await this._assemblePdfDoc(
        (done, total) => _prog.setFraction(total ? done / total : null),
        pages,
        { cleanMetadata: true },
      );
      _prog.setFraction(null);
      // The count is what was EXPORTED (R4-5): a page deleted during the dialog dropped out above, and when every
      // selected page did, nothing is written — the picked handle is abandoned, as the table exports do on a miss.
      const exported = pdfDoc.getPageCount();
      if (!exported) { reportError.warn('toast.extractNoPages'); _prog.done(); return; }
      const bytes = await this._saveForExport(pdfDoc, lock);
      await this._saveBytesTo(target, bytes, filename);
      if (target === 'download') reportError.info('toast.extractDone', { count: exported });
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error(failureKey(err, 'toast.pdfExportFailed'), err);
      _prog.failed();
    } finally {
      await this._ctx.renderCurrentPage();
      this._ctx.rebuildElementLayer();
    }
  }

  /**
   * Flatten and save (#62). Like downloadPDF, but flattens EVERY source's
   * AcroForm — not just the ones the user typed into — so all interactive form
   * fields (and their widget annotations) are baked into static page content.
   * The app's own overlay annotations are already baked flat by the overlay
   * pipeline; source annotations with an appearance (notes/stamps authored
   * elsewhere) are drawn into their page (limits row 23, `flattenAnnotations`).
   * Save target acquired pre-assembly (#54 activation).
   */
  async downloadFlattened(): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    if (!documentModel.pageCount) return;
    const filename = this._exportBaseName() + '-flattened.pdf';
    const target = await pickSaveTarget(filename);
    if (target === 'cancelled') return;
    this._ctx.cleanEmptyTextElements();
    const _prog = progress.begin('progress.generatingPdf');
    try {
      const lock = this._ctx.exportPassword;
      const pdfDoc = await this._assemblePdfDoc(
        (done, total) => _prog.setFraction(total ? done / total : null),
        undefined,
        { flattenAllForms: true, cleanMetadata: true },
      );
      _prog.setFraction(null);
      const bytes = await this._saveForExport(pdfDoc, lock);
      await this._saveBytesTo(target, bytes, filename);
      if (target === 'download') reportError.info('toast.flattenDone');
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error(failureKey(err, 'toast.pdfExportFailed'), err);
      _prog.failed();
    } finally {
      await this._ctx.renderCurrentPage();
      this._ctx.rebuildElementLayer();
    }
  }

  /**
   * Sanitize the assembled (edits-baked-in) document and download a clean copy:
   * strips /Info metadata, XMP and /PieceInfo on every object, /OpenAction, /AA wherever it
   * appears (a reader inherits it through /Parent), JavaScript at every action-chain position,
   * the non-JavaScript egress actions (SubmitForm/Launch/GoToR/GoToE/ImportData), embedded
   * files and paperclip attachments with their bytes cut on the Filespec itself (see
   * utils/pdfSanitizer). Operates on the share-ready export
   * rather than the raw source, so the downloaded copy carries the user's edits.
   */
  async sanitizeAndDownload(): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    if (!documentModel.pageCount) return;
    const filename = this._exportBaseName() + '-sanitized.pdf';
    // #54: pick the save target BEFORE assembling + sanitizing (both async).
    const target = await pickSaveTarget(filename, SAVE_PDF);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.sanitizing');
    try {
      const lock = this._ctx.exportPassword;
      const assembled = await this.assemblePdfBytes();
      const { sanitizePdf, anyRemoved } = await import('../utils/pdfSanitizer');
      const sanitized = await sanitizePdf(assembled);
      const { report } = sanitized;
      // Lock PDF applies here too (WS7 round 11): without it a locked document's sanitized copy opened
      // with no password. Re-loaded WITHOUT the metadata stamp, or pdf-lib re-injects the /Info the
      // sanitizer just removed; `_saveForExport` then encrypts with object streams like every export.
      const bytes = lock
        ? await this._saveForExport(await loadPdfDocument(sanitized.bytes, { updateMetadata: false, viewerCheck: false }), lock)
        : sanitized.bytes;
      await this._saveOrDownload(target, bytes, filename, 'application/pdf');
      if (target !== 'download') {
        reportError.info('toast.pdfSaved', { name: target.name });
      } else if (anyRemoved(report)) {
        reportError.info('toast.sanitized', { count: Object.values(report).filter(Boolean).length });
      } else {
        reportError.info('toast.sanitizeNothing');
      }
      _prog.done();
    } catch (err) {
      // The sanitizer REFUSES a file holding an object it cannot parse — say that, not "failed".
      // Keyed on the name: importing the class here would pull the lazy sanitizer into this chunk.
      const refused = err instanceof Error && err.name === 'SanitizeRefusedError';
      reportError.error(refused ? 'toast.sanitizeRefusedInvalidObject' : failureKey(err, 'toast.sanitizeFailed'), err);
      _prog.failed();
    }
  }

  /**
   * Compress the assembled (edits-baked-in) document and save a smaller copy (#60).
   *
   *  - LOSSLESS "quick optimize" — re-serialize with object streams + strip /Info
   *    and XMP metadata. Selectable text / vectors / form fields survive.
   *  - LOSSY "flatten to images" — render each page to a JPEG at the chosen
   *    DPI/quality and rebuild an image-only PDF. Big win on scans; selectable text
   *    is dropped (a documented trade-off shown in the modal).
   *
   * Operates on `assemblePdfBytes()` so the user's edits are baked in first. The
   * export password (if set) is applied to the SAME save as the object-stream
   * optimization, so encrypting never undoes the size win. Save target is acquired
   * BEFORE the async assembly (#54 transient-activation).
   */
  async compressAndDownload(opts: CompressOptions): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    if (!documentModel.pageCount) return;
    const filename = this._exportBaseName() + '-compressed.pdf';
    const target = await pickSaveTarget(filename, SAVE_PDF);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.compressing');
    try {
      const lock = this._ctx.exportPassword;
      // Flatten to images writes only renders, so it assembles without the prune — the way out of its refusal.
      const assembled = await this.assemblePdfBytes(opts.mode === 'lossy' ? { rasterOnly: true } : undefined);
      const onStep = (d: number, t: number) => _prog.setFraction(t ? d / t : null);
      const out = opts.mode === 'lossy'
        ? await this._compressLossy(assembled, opts, onStep, lock)
        : await this._compressLossless(assembled, lock, opts.mode === 'images' ? opts : undefined, onStep);
      _prog.setFraction(null);
      await this._saveOrDownload(target, out, filename, 'application/pdf');
      const saved = assembled.length - out.length;
      if (target !== 'download') {
        reportError.info('toast.pdfSaved', { name: target.name });
      } else if (saved > 0) {
        reportError.info('toast.compressDone', { size: formatBytes(out.length), percent: Math.round((saved / assembled.length) * 100) });
      } else {
        reportError.info('toast.compressNoGain', { size: formatBytes(out.length) });
      }
      _prog.done();
    } catch (err) {
      reportError.error(failureKey(err, 'toast.compressFailed'), err);
      _prog.failed();
    } finally {
      await this._ctx.renderCurrentPage();
      this._ctx.rebuildElementLayer();
    }
  }

  /**
   * Lossless re-serialize: strip metadata + write object streams, applying the
   * export password (if any) to the same save so the encryption doesn't undo the
   * size win. Loads with updateMetadata:false to avoid pdf-lib's load-time
   * Producer/ModDate re-stamp (which would re-inject the metadata we strip).
   */
  private async _compressLossless(
    assembled: Uint8Array,
    lock: IExportContext['exportPassword'],
    shrinkImages?: CompressOptions,
    onImage?: (done: number, total: number) => void,
  ): Promise<Uint8Array> {
    const doc = await loadPdfDocument(assembled, { updateMetadata: false, viewerCheck: false });
    await stripDocMetadata(doc);
    // "Shrink images" (limits row 27) is quick optimize plus an in-place JPEG downsample on the same document,
    // so the metadata strip, the password and the object-stream save stay one code path.
    if (shrinkImages) {
      await downsampleImages(doc, clampDpi(shrinkImages.dpi ?? COMPRESS_DPI_DEFAULT),
        clampQuality(shrinkImages.quality ?? COMPRESS_QUALITY_DEFAULT), browserJpegReencode, onImage);
    }
    await this._applyExportPassword(doc, lock);
    return doc.save({ useObjectStreams: true });
  }

  /**
   * Lossy "flatten to images": rasterize every page of the assembled PDF to a
   * JPEG at the requested DPI (pdf.js viewport honours page rotation, so the
   * raster is already correctly oriented) and rebuild an image-only PDF whose
   * pages keep their original point dimensions. Selectable text is dropped. The
   * temporary pdf.js doc is destroyed so the worker doesn't leak.
   */
  private async _compressLossy(
    assembled: Uint8Array,
    opts: CompressOptions,
    onPage: (done: number, total: number) => void,
    lock: IExportContext['exportPassword'],
  ): Promise<Uint8Array> {
    const { PDFDocument, PDFName, PDFNumber } = await import('@cantoo/pdf-lib');
    const scale = dpiToScale(opts.dpi ?? COMPRESS_DPI_DEFAULT);
    const quality = clampQuality(opts.quality ?? COMPRESS_QUALITY_DEFAULT);
    // Its bookmarks and page labels are read before pdf.js takes the bytes over.
    const source = await loadPdfDocument(assembled, { updateMetadata: false, viewerCheck: false });
    let renderDoc: pdfjsLib.PDFDocumentProxy | undefined;
    try {
      renderDoc = await pdfjsLib.getDocument(withPdfjsAssets({ data: assembled })).promise;
      const out = await PDFDocument.create();
      const total = renderDoc.numPages;
      for (let i = 1; i <= total; i++) {
        const page = await renderDoc.getPage(i);
        const userUnit = pageUserUnit(page);
        const ptVp = pointViewport(page, { scale: 1 });        // page size in points
        // Raster resolution: the DPI is per PHYSICAL inch, so a /UserUnit page scales by its unit.
        const vp = pointViewport(page, { scale: scale * userUnit });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable for compression raster');
        await page.render({ canvas, viewport: vp }).promise;
        const jpeg = await canvasToJpegBytes(canvas, quality);
        const img = await out.embedJpg(jpeg);
        const p = out.addPage([ptVp.width, ptVp.height]);
        p.drawImage(img, { x: 0, y: 0, width: ptVp.width, height: ptVp.height });
        // Sized in points; keep the source's /UserUnit so the page keeps its physical size.
        if (userUnit !== 1) p.node.set(PDFName.of('UserUnit'), PDFNumber.of(userUnit));
        onPage(i, total);
      }
      await carryOutline(out, out.getPages().map((p, index) => ({ source, index, ref: p.ref, redrawn: true })));
      await this._applyExportPassword(out, lock);
      return out.save({ useObjectStreams: true });
    } finally {
      const task = (renderDoc as { loadingTask?: { destroy?: () => Promise<void> } } | undefined)?.loadingTask;
      if (task && typeof task.destroy === 'function') void task.destroy().catch(() => {});
    }
  }

  /**
   * Export the document's annotations as an Adobe XFDF file (#57) — shareable
   * markup without the PDF, round-trippable with Acrobat. Walks every page,
   * converts each supported element from editor display space to PDF user space
   * through the page's frame (rotation and CropBox origin included — row 26), adds
   * the form field values (`<fields>`, row 26 — any field under a redaction left
   * out), and downloads a plain `.xfdf`. Unsupported element types are skipped; a
   * document with nothing to export warns rather than emitting an empty file.
   */
  async exportXfdf(): Promise<void> {
    const { reportError } = this._ctx;
    const { pages, elements, sources } = this._snapshotNow();
    const formValues = this._formValuesNow();
    const name = this._exportBaseName(); // now: another document can be opened before the file is ready
    if (!pages.length) return;
    try {
      const annots: XfdfAnnot[] = [];
      for (let i = 0; i < pages.length; i++) {
        const docPage = pages[i];
        // Redacted overlays are dropped here too: an XFDF carries the annotation's TEXT, so exporting a
        // comment or text box the user had covered would hand it back in a plain-text sidecar file.
        const pageEls = await dropElementsUnderRedactions(elements.filter(el => el.pageId === docPage.id));
        if (!pageEls.length) continue;
        const frame = await xfdfPageFrame(docPage, sources);
        for (const el of pageEls) {
          const a = elementToXfdfAnnot(el.toJSON(), i, frame);
          if (a) annots.push(a);
        }
      }
      const fields = fieldsForExport(await collectFormWidgets(pages, sources, elements), formValues);
      if (!annots.length && !fields.length) { reportError.warn('toast.xfdfNoAnnots'); return; }
      const xml = buildXfdf(annots, fields);
      this._downloadBlob(new Blob([xml], { type: 'application/vnd.adobe.xfdf' }), name + '.xfdf');
      // The count covers annotations and field values alike (the existing key — no new string to translate).
      reportError.info('toast.xfdfExported', { count: annots.length + fields.length });
    } catch (err) {
      reportError.error('toast.exportFailed', err);
    }
  }

  /**
   * Resolve a page's table grid: ruled (lattice) FIRST, then whitespace inference (EH-E).
   *
   * The precedence lives HERE and nowhere else, so CSV and XLSX can never drift apart — this repo has
   * been bitten by triplicated export logic before (see CLAUDE.md § Export paths are consolidated).
   * Lattice first means a ruled table's output is byte-identical to before EH-E; the borderless
   * detector runs only where the answer would otherwise be "no table found", and refuses rather than
   * guesses (`src/utils/borderlessTable.ts`). That fallback is acceptable on these two exports because
   * the user explicitly asked for a table by invoking them, and is deliberately NOT in the DOCX flow,
   * where a false positive would silently turn prose into a table.
   */
  private async _resolveTableGrid(
    docPage: DocumentPage,
    // A caller without a snapshot gets one taken here, before any await — never the live lists (M2R3-2, R4-1).
    snap: ExportSnapshot = this._snapshotNow(),
  ): Promise<TableGrid | null> {
    const data = await this._extractPageTableData(docPage, snap);
    if (!data) return null;
    return buildTableGrid(data.hRules, data.vRules, data.items, undefined, bidiCellText)
      ?? inferBorderlessGrid(data.items, { cellText: bidiCellText });
  }

  /**
   * Extract a table from a page into a real .xlsx workbook and download it (#56b). Same detection as
   * the CSV export; the difference is on the way out — numeric cells become actual numbers, so the
   * result can be summed instead of merely read. No new dependency: XLSX is OPC, and this repo already
   * writes OPC zips with fflate (`src/export/xlsxWriter.ts`, dynamically imported to keep it lazy).
   */
  async exportTableXlsx(pageIdx?: number): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    const idx = pageIdx ?? documentModel.currentPageIndex;
    const docPage = documentModel.pages[idx];
    if (!docPage || docPage.sourcePdfId === 'blank') { reportError.warn('toast.noTableFound'); return; }
    const filename = `${this._exportBaseName()}-table.xlsx`;
    // #54: acquire the picker BEFORE the async extraction, inside the transient-activation window.
    const target = await pickSaveTarget(filename, SAVE_XLSX);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.extractingTable');
    try {
      // The page as it is once the dialog closes, with the elements of that same moment (M2R3-2: the elements were
      // read after the page text loaded, so an undone redaction there exported the cell it covered).
      const snap = this._snapshotNow();
      // A page deleted while the dialog was open is not found and reads as "no table found" — no file is written, but
      // the message names the wrong cause (R4-5, a stated bound: the native picker is modal).
      const page = snap.pages.find(p => p.id === docPage.id);
      const grid = page ? await this._resolveTableGrid(page, snap) : null;
      if (!grid) { reportError.warn('toast.noTableFound'); _prog.done(); return; }
      const { buildXlsxBytes } = await import('./xlsxWriter');
      const bytes = await buildXlsxBytes(grid);
      const blob = new Blob([bytes as BlobPart], { type: SAVE_XLSX.mime });
      await this._saveOrDownload(target, blob, filename, SAVE_XLSX.mime);
      if (target === 'download') reportError.info('toast.tableExtracted', { rows: grid.rows, cols: grid.cols });
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error('toast.tableExtractFailed', err);
      _prog.failed();
    }
  }

  /**
   * Extract a table from a page into CSV and download it (#56). Clusters the page's horizontal +
   * vertical grid rules into cells and assigns the page text to them; when there is no ruled grid,
   * falls back to whitespace inference (EH-E, `borderlessTable.ts`), which refuses rather than guesses.
   * Warns when neither finds a table. Source-PDF text only. Plain download (CSV is small).
   */
  async exportTableCsv(pageIdx?: number): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    const idx = pageIdx ?? documentModel.currentPageIndex;
    const docPage = documentModel.pages[idx];
    if (!docPage || docPage.sourcePdfId === 'blank') { reportError.warn('toast.noTableFound'); return; }
    const filename = `${this._exportBaseName()}-table.csv`;
    // #54: pick the save target BEFORE the async pdf.js text/op extraction. When
    // no grid is found we simply never write — the picked handle is abandoned
    // (no file is created until createWritable+write), so the only cost of a
    // miss after picking is the dialog itself.
    const target = await pickSaveTarget(filename, SAVE_CSV);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.extractingTable');
    try {
      // The page as it is once the dialog closes, with the elements of that same moment (M2R3-2: the elements were
      // read after the page text loaded, so an undone redaction there exported the cell it covered).
      const snap = this._snapshotNow();
      // A page deleted while the dialog was open is not found and reads as "no table found" — no file is written, but
      // the message names the wrong cause (R4-5, a stated bound: the native picker is modal).
      const page = snap.pages.find(p => p.id === docPage.id);
      const grid = page ? await this._resolveTableGrid(page, snap) : null;
      if (!grid) { reportError.warn('toast.noTableFound'); _prog.done(); return; }
      // Prepend a UTF-8 BOM (#QA-2026-06-23 P3 #28) so Excel auto-detects UTF-8 and renders
      // accented/non-ASCII cells correctly instead of mojibake.
      const blob = new Blob(['﻿' + gridToCsv(grid)], { type: 'text/csv;charset=utf-8' });
      await this._saveOrDownload(target, blob, filename, 'text/csv;charset=utf-8');
      if (target === 'download') reportError.info('toast.tableExtracted', { rows: grid.rows, cols: grid.cols });
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error('toast.tableExtractFailed', err);
      _prog.failed();
    }
  }

  /**
   * Pull a page's table inputs from pdf.js: horizontal + vertical grid rules (the
   * op-walk) and positioned text items (text content, baseline origin in PDF
   * user space, y-up). Returns null when the source/op-list is unavailable.
   */
  private async _extractPageTableData(
    docPage: import('../core/documentModel').DocumentPage,
    snap: ExportSnapshot = this._snapshotNow(),
  ): Promise<{ hRules: RuleRect[]; vRules: RuleRect[]; items: TableTextItem[] } | null> {
    const { elements } = snap;
    const src = snap.sources.get(docPage.sourcePdfId);
    if (!src) return null;
    const page = await src.doc.getPage(docPage.sourcePageNum);
    const [content, opList] = await Promise.all([
      page.getTextContent(),
      page.getOperatorList().catch(() => null),
    ]);
    if (!opList) return null;
    const ops = walkPageOps(opList, pdfjsLib.OPS as unknown as Record<string, number>);

    // REDACTION LEAK FIX: drop any source text item sitting under a redaction box, exactly as
    // `_extractFlowDoc` does for DOCX/MD/TXT. Without this the CSV and XLSX exports read the RAW
    // `getTextContent()` and hand redacted text straight back — measured: redact a name in a ruled
    // table, export to Excel, and the name is a cell. The flow path had the guard and this one did
    // not, which is the shape a green test suite cannot catch: two sibling extractors, one filtered.
    // `rotation: 0` is LOAD-BEARING. `redactionRectToContent` and `isItemRedacted` both want the
    // UNROTATED content dimensions (see the former's docstring, and `PageService._pageGeom`, which is
    // the repo's canonical accessor). `getViewport({ scale: 1 })` defaults `rotation` to `page.rotate`,
    // so on a `/Rotate 90|270` page it returns SWAPPED dims and the filter silently no-ops — measured:
    // the secret still exports and, at some rotations, innocent cells get dropped instead. Mirroring a
    // sibling call site is not verification of it; this convention was checked against the contract.
    // The `viewBox` term is the SECOND half of this mapping and is just as load-bearing as
    // `rotation: 0`. pdf.js reports items in ABSOLUTE user space while a redaction rect is
    // relative to the rendered (crop) box, so on a page with a non-zero CropBox ORIGIN the two
    // are compared in different frames, nothing matches, and the secret exports into the CSV /
    // XLSX. Measured on `/CropBox [50 50 350 350]`: `SECRETWORD|PUBLICWORD`. Same class as the
    // `/Rotate` bug above — see `redactionRectToPageSpace`, which handles both together.
    const vp = pointViewport(page, { scale: 1, rotation: 0 });
    const totalRot = (((page.rotate ?? 0) + (docPage.rotation ?? 0)) % 360 + 360) % 360;
    const contentRedactions = elements
      .filter(el => el.pageId === docPage.id && el.type === 'redaction')
      .map(el => redactionRectToPageSpace(
        el, vp.viewBox, totalRot,
      ));

    const hidden = ops.formTextOutsideClip
      ? await this._formHiddenItems(new FormHiddenTextFinder(), src.bytes, docPage.sourcePageNum - 1, content.items as RawTextItem[])
      : null;
    const items: TableTextItem[] = (content.items as RawTextItem[])
      .filter((_, i) => !hidden?.has(i))
      .filter(it => typeof it.str === 'string' && it.str.trim().length > 0 && Array.isArray(it.transform))
      .filter(it => !contentRedactions.some(r => isItemRedacted(it, r, vp.viewBox[3])))
      // rtl + size (limits row 42): an Arabic cell is built with the flow's line machinery; size is the flow's formula.
      .map(it => ({
        x: it.transform[4], y: it.transform[5], text: it.str, width: it.width, rtl: it.dir === 'rtl',
        size: Math.hypot(it.transform[0], it.transform[1]) || Math.abs(it.height) || 12,
      }));
    return { hRules: ops.rules, vRules: ops.vRules, items };
  }

  /**
   * A2: indices into `items` (a page's `getTextContent` stream, markers included) of the text items a
   * Form XObject's `/BBox` hides. Called only when the walk saw form text outside its clip. Any failure
   * keeps every item — the behaviour before this filter existed — and is reported silently.
   */
  private async _formHiddenItems(
    finder: FormHiddenTextFinder, srcBytes: Uint8Array, pageIndex: number,
    items: ReadonlyArray<RawTextItem | MarkedContentMarker>,
  ): Promise<Set<number> | null> {
    const textAt: number[] = [];
    items.forEach((it, i) => { if (!('type' in it)) textAt.push(i); });
    try {
      const hidden = await finder.hiddenItemIndices(
        srcBytes, pageIndex, textAt.map(i => items[i] as unknown as FormTextItem),
      );
      return new Set([...hidden].map(k => textAt[k]));
    } catch (err) {
      this._ctx.reportError.silent(err, 'ExportService: hidden form text not identified; exporting it as before');
      return null;
    }
  }

  /**
   * Return the current document — every edit, annotation, overlay, redaction,
   * form-fill and watermark baked in — as PDF bytes. Shares downloadPDF()'s
   * assembly pipeline so callers operate on the user's EDITED document, not the
   * raw source. Exposed for the e-signing flow ("sign WITH edits").
   *
   * Encryption is intentionally NOT applied: the signer needs a plain byte
   * stream to compute its /ByteRange, and encrypt-then-sign is out of v1 scope.
   *
   * `rasterOnly` is for a caller that only ever RENDERS these bytes and writes the pixels (Compress → flatten to
   * images): it skips the shared-resources prune, which can refuse (M1-S1), because a render shows only what a page
   * draws. Never pass it for bytes that leave the app.
   *
   * @throws {Error} when no document is loaded.
   */
  async assemblePdfBytes(opts?: { rasterOnly?: boolean }): Promise<Uint8Array> {
    if (!this._ctx.documentModel.pageCount) {
      throw new Error('No document loaded to assemble.');
    }
    this._ctx.cleanEmptyTextElements();
    const pdfDoc = await this._assemblePdfDoc(undefined, undefined, { keepSharedResources: opts?.rasterOnly });
    return pdfDoc.save({ useObjectStreams: false });
  }

  /**
   * Limits row 16 (C9). The box of page `pageIndex` exactly as the signer will see it in `assemblePdfBytes()` —
   * read, never reproduced. The page is assembled ALONE through the same `_assemblePdfDoc`: a page's frame depends
   * only on that page (a raster page is rebuilt from its own view), so this is the same box without rasterising
   * every other redaction-bearing page, saving, or running `assemblePdfBytes`'s empty-text cleanup. Measured at
   * load 31: a raster page 0.5–1.8 s warm, and saving ten of them another 7 s — a cost a sign pick should not pay.
   */
  async assembledPageBox(pageIndex: number): Promise<{ x: number; y: number; width: number; height: number }> {
    const docPage = this._ctx.documentModel.pages[pageIndex];
    if (!docPage) throw new Error(`No page ${pageIndex} to assemble.`);
    // Only the box is read, and nothing is saved, so the shared-resource prune (and its refusal) is not paid here.
    const pdfDoc = await this._assemblePdfDoc(undefined, [docPage], { keepSharedResources: true, boxOnly: true });
    return pdfDoc.getPage(0).getCropBox();
  }

  /**
   * Build the flattened, edits-baked-in pdf-lib document (no save, no encrypt).
   * @param onPage optional per-page progress callback (done, total) — used by
   *   downloadPDF to drive the determinate overlay bar; the sign path omits it.
   * @param pagesSubset optional explicit list of pages to include, in output
   *   order (defaults to the whole document). Used by the Extract-pages feature.
   */
  private async _assemblePdfDoc(
    onPage?: (done: number, total: number) => void,
    pagesSubset?: import('../core/documentModel').DocumentPage[],
    opts?: { flattenAllForms?: boolean; cleanMetadata?: boolean; keepSharedResources?: boolean; /** No file is made of it. */ boxOnly?: boolean },
  ): Promise<import('@cantoo/pdf-lib').PDFDocument> {
    const { reportError } = this._ctx;
    const snap = this._drawnSnapshotNow();
    const formValues = this._formValuesNow();
    const { elements, marks } = snap;
    // A subset (an extract range, the sign-rect box) names its pages; each is exported as the snapshot has it.
    const docPages = pagesSubset
      ? pagesSubset.flatMap(p => snap.pages.find(s => s.id === p.id) ?? [])
      : snap.pages;
    const { PDFDocument, rgb, StandardFonts, degrees } = await import('@cantoo/pdf-lib');
    {
      // P3 (QA sweep 2026-06-19): with opts.cleanMetadata, build the doc with
      // updateMetadata:false so pdf-lib does NOT stamp its own /Producer + /Creator
      // ("…Hopding/pdf-lib") + CreationDate/ModDate at save time. Only the user-facing
      // download paths (downloadPDF / range / flattened) opt in; assemblePdfBytes keeps
      // the default, so the sign/compress/sanitize paths see byte-identical input (the
      // sanitize feature still has the producer stamp to strip).
      const pdfDoc = await PDFDocument.create(opts?.cleanMetadata ? { updateMetadata: false } : {});

      // Load each source PDF the exported pages come from, once
      const srcDocs = new Map<string, import('@cantoo/pdf-lib').PDFDocument>();
      const used = new Set(docPages.map(p => p.sourcePdfId));
      for (const [id, src] of snap.sources) {
        if (used.has(id)) srcDocs.set(id, await loadPdfDocument(src.bytes, { viewerCheck: 'source' }));
      }
      // SEC-1 round 7 (R7-S-12): flattening below takes annotations out of each page's /Annots in place, so the copy
      // is told what each page listed BEFORE — a removed page's flattened note, still named by a kept reply, is the
      // removed page's.
      const annotsBefore = new Map<string, import('@cantoo/pdf-lib').PDFRef[][]>();
      const pdfLib = await import('@cantoo/pdf-lib');
      for (const [id, srcDoc] of srcDocs) annotsBefore.set(id, srcDoc.getPages().map(p => listedAnnots(pdfLib, p)));

      // Fill and flatten form fields. By default this only touches sources the
      // user actually typed into (their entries are baked static); with
      // flattenAllForms (#62 — the "Flatten & download" button) EVERY source's
      // form is flattened regardless, so an opened PDF's untouched interactive
      // fields are baked into static content and the export carries no widgets.
      //
      // TEST-3: no catch here. pdf-lib's getForm() CREATES an empty form for a source without one, so nothing
      // benign throws; what does is a form pdf-lib cannot read or draw (a non-dictionary /AcroForm, a widget with
      // neither /Rect nor an appearance). Swallowing that shipped "flattened" copies with live fields, and typed
      // values never baked. The export fails instead — srcDocs are loaded fresh above, so a source half-flattened
      // before the throw never reaches the model.
      // A page of its own content leaves nothing open for them to inherit. A page with a redaction does not need it.
      for (const p of docPages) {
        const srcDoc = srcDocs.get(p.sourcePdfId);
        const fills = opts?.flattenAllForms || Object.keys(formValues[p.sourcePdfId] ?? {}).length > 0;
        if (srcDoc && fills && !pageIsRasterised(p, elements)) closePageContent(srcDoc.getPage(p.sourcePageNum - 1));
      }
      // What this and the annotation flatten below draw into a page is told apart from the page's own content: a
      // page with a redaction renders the two separately (`layerRedactedPage`).
      const watched = [...srcDocs].map(([id, srcDoc]) => [id, watchFlattening(srcDoc)] as const);
      await this._bakeFormValues(srcDocs, formValues, pdfDoc, docPages, opts?.flattenAllForms);

      // Limits row 23 (D12): with flattenAllForms every source annotation that has an appearance is drawn into its
      // page too. It runs on the source, before any page is copied or rasterised, so an annotation under a redaction
      // becomes content under the burn. Ones with no appearance stay annotations and are counted.
      if (opts?.flattenAllForms) {
        let skipped = 0;
        for (const srcDoc of srcDocs.values()) skipped += (await flattenDocumentAnnotations(srcDoc)).skipped;
        if (skipped) this._ctx.reportError.warn('toast.flattenAnnotationsSkipped', { count: skipped });
      }
      const flattened = new Map(watched.map(([id, added]) => [id, added()]));

      // Pre-copy all needed pages from each source (one copySourcePages call per source).
      //
      // REDACTION LEAK FIX (P0) — do NOT remove this filter. A redaction-bearing page must not be
      // pre-copied: it takes the rasterise branch below and its copy is never `addPage`d, but pdf-lib
      // does not garbage-collect, so `save()` still serialises it. The un-redacted page content stream
      // then ships inside the exported file as an orphan — absent from `/Pages`, so `getTextContent()`
      // reports the secret gone, while the text is recoverable from the raw bytes.
      //
      // MEASURED, and the measurement is worth the warning: reverting this line makes
      // `tests/browser/redaction-orphan-leak.browser.test.ts` fail with the source text present in the
      // exported bytes. An earlier revision of this comment claimed the leak "does not reproduce
      // end-to-end" — that was wrong, and wrong because the test's own scan was inert: pdf.js's
      // `getDocument({ data })` TRANSFERS the buffer, so scanning the same `Uint8Array` afterwards reads
      // zero bytes and always answers "clean". The scan now slices, and refuses an empty buffer.
      //
      // The filter alone is not enough: a COPIED page that references the redacted one carried it back through
      // the reference (SEC-1, 2026-10-08), which `copySourcePages` now answers instead of following.
      //
      // Keyed on the DOC PAGE, not the source index, so a source page used twice — once redacted,
      // once not — is still copied for the clean instance: the filter keeps any index that at least
      // one non-redacted doc page needs.
      const pageHasRedaction = (p: typeof docPages[number]): boolean => pageIsRasterised(p, elements);
      const copiedPages = new Map<string, import('@cantoo/pdf-lib').PDFPage>();
      const pendingStandIns = new Map<string, import('@cantoo/pdf-lib').PDFRef>();
      const imagePageOf = new Map<string, import('@cantoo/pdf-lib').PDFRef>();
      // WS8 step 5: each source's layer settings travel with its pages (see `copySourcePages`).
      const layered: Array<{ id: string; ocProperties: import('@cantoo/pdf-lib').PDFDict }> = [];
      for (const [id, srcDoc] of srcDocs) {
        const indices = [...new Set(
          docPages
            .filter(p => p.sourcePdfId === id && !pageHasRedaction(p))
            .map(p => p.sourcePageNum - 1)
        )].sort((a, b) => a - b);
        if (indices.length === 0) continue;
        // SEC-1: a redacted page is replaced by its image page, so a link to it from a copied page is held on a
        // stand-in and pointed at that image once it exists (below); every other page not copied is cut.
        const redacted = [...new Set(
          docPages
            .filter(p => p.sourcePdfId === id && pageHasRedaction(p))
            .map(p => p.sourcePageNum - 1)
        )];
        const { pages, ocProperties, standIns } = await copySourcePages(pdfDoc, srcDoc, indices, { standIns: redacted, pruneSharedResources: !opts?.keepSharedResources, annotsBefore: annotsBefore.get(id) });
        indices.forEach((idx: number, i: number) => copiedPages.set(`${id}:${idx}`, pages[i]));
        standIns.forEach((ref, idx) => pendingStandIns.set(`${id}:${idx}`, ref));
        if (ocProperties) layered.push({ id, ocProperties });
      }
      if (layered.length === 1) {
        await carryLayers(pdfDoc, layered[0].ocProperties);
      } else if (layered.length > 1) {
        // The verdicts are cached: every source was just loaded with the viewer check.
        for (const { id } of layered) {
          const bytes = snap.sources.get(id)?.bytes;
          if (bytes && (await viewerVerdict(bytes)).hiddenLayers) throw new ExportLayersConflictError();
        }
      }

      // Add pages in document order and draw overlays
      const totalPages = docPages.length;
      let pagesDone = 0;
      // Bates / page numbers reflect the page's FULL-document position (not its
      // index within a subset), so a range export still reads "page 5 of 10".
      const docTotal = snap.pages.length;
      const pageNumberOf = new Map(snap.pages.map((p, i) => [p.id, i + 1]));
      const outputs: OutputPage[] = [];
      for (const docPage of docPages) {
        const pageElements = elements.filter(el => el.pageId === docPage.id);
        const hasRedaction = pageIsRasterised(docPage, pageElements);
        const pageNumber = pageNumberOf.get(docPage.id) ?? 0;

        // Blank page: create fresh page at specified dimensions
        if (docPage.sourcePdfId === 'blank') {
          const blankPage = addBlankPage(pdfDoc, docPage, rgb);
          // REDACTION LEAK FIX (P0): this branch is checked BEFORE `hasRedaction`, so a blank page's
          // redaction never reaches the rasteriser — it was baked as an opaque vector rect over live,
          // fully extractable overlay text. There is no source document to rasterise here, so removal
          // is achieved the only other way available: the covered elements are not drawn at all. The
          // rect is opaque, so for a fully-covered element the visual result is identical. Two bounds are
          // real and are disclosed in SECURITY.md rather than claimed away: a PARTIALLY covered element
          // disappears entirely, and so does one the user deliberately stacked ABOVE the redaction (the
          // raster path draws that one above the burn, so the two paths differ by design). Nothing
          // surfaces either at export time — the earlier claim that the loss is "visible to the user" was
          // wrong, they have to open the file.
          const blankElements = await dropElementsUnderRedactions(pageElements);
          await buildPageOverlays({
            pdfDoc, page: blankPage, docPage,
            elements: blankElements,
            pdfLib: { rgb, degrees, StandardFonts },
            userRot: 0, sourceRot: 0,
            watermark: marks.watermark,
            inkLayer: inkOf(docPage),
            reportError,
            bates: marks.bates, pageNumber, pageCount: docTotal,
          });
        } else if (hasRedaction) {
          const srcDoc = srcDocs.get(docPage.sourcePdfId);
          if (srcDoc) {
            const before = pdfDoc.getPageCount();
            await rasterizePageWithRedactions(srcDoc, docPage, pageElements, pdfDoc, { rgb, StandardFonts, degrees }, marks.watermark, inkOf(docPage), reportError, marks.bates, pageNumber, docTotal, flattened.get(docPage.sourcePdfId)?.[docPage.sourcePageNum - 1]);
            const key = `${docPage.sourcePdfId}:${docPage.sourcePageNum - 1}`;
            if (pdfDoc.getPageCount() > before && !imagePageOf.has(key)) imagePageOf.set(key, pdfDoc.getPage(before).ref);
          }
        } else {
          const key = `${docPage.sourcePdfId}:${docPage.sourcePageNum - 1}`;
          const page = copiedPages.get(key);
          if (page) {
            pdfDoc.addPage(page);
            await this._applyOverlaysToPage(pdfDoc, page, docPage, pageElements, { rgb, degrees, StandardFonts }, marks, pageNumber, docTotal);
          }
        }
        if (pdfDoc.getPageCount() > outputs.length) {
          outputs.push({ source: srcDocs.get(docPage.sourcePdfId), index: docPage.sourcePageNum - 1, ref: pdfDoc.getPage(outputs.length).ref });
        }
        onPage?.(++pagesDone, totalPages);
      }
      // SEC-1: every stand-in now names its image page, or — its page never rasterised — is cut.
      await resolveStandIns(pdfDoc, new Map([...pendingStandIns].map(([key, ref]) => [ref, imagePageOf.get(key)])));

      // A title can repeat what a redaction hides, on whatever page: with one anywhere in the document there are none.
      if (!opts?.boxOnly) {
        if (!elements.some(el => el.type === 'redaction')) await carryOutline(pdfDoc, outputs);
        else if (await hasOutline(srcDocs.values())) reportError.warn('toast.bookmarksLeftOut');
      }

      if (!opts?.boxOnly) this._warnUndrawn(pdfDoc);
      return pdfDoc;
    }
  }

  /** Say which characters came out as `?` and how many notes were cut, once per export. */
  private _warnUndrawn(pdfDoc: import('@cantoo/pdf-lib').PDFDocument): void {
    const cut = cutNotes(pdfDoc);
    if (cut) this._ctx.reportError.warn('toast.notesCut', { count: cut });
    const chars = undrawnChars(pdfDoc);
    if (!chars.length) return;
    this._ctx.reportError.warn('toast.charsNotDrawn', { chars: chars.slice(0, 12).join(' ') + (chars.length > 12 ? ' …' : '') });
  }

  /**
   * Write the values typed into each source's form and flatten it. A source nobody typed into is left alone unless
   * `all` is set. Shared by every export that copies a source page, so none can ship the original value of a field
   * the user changed or cleared (SEC-3b: the single-page exports did).
   */
  private async _bakeFormValues(
    srcDocs: ReadonlyMap<string, import('@cantoo/pdf-lib').PDFDocument>,
    formValues: IExportContext['formValues'],
    pdfDoc: import('@cantoo/pdf-lib').PDFDocument,
    exportedPages: readonly DocumentPage[],
    all = false,
  ): Promise<void> {
    const droppedFields: string[] = [];
    for (const [id, srcDoc] of srcDocs) {
      const vals = formValues[id];
      const hasVals = !!vals && Object.keys(vals).length > 0;
      if (!hasVals && !all) continue;
      const form = srcDoc.getForm();
      if (hasVals) {
        // G14: dispatch on the field's real type (text / checkbox / radio /
        // dropdown / listbox) so every persisted choice bakes in, not just text.
        for (const [fieldName, value] of Object.entries(vals)) {
          // B1: a value that doesn't match a dropdown/radio/listbox option is
          // skipped (never aborts the export) — collect it so we can warn.
          if (!applyFormFieldValue(form, fieldName, value)) droppedFields.push(fieldName);
        }
      }
      const exported = new Set(exportedPages.filter(p => p.sourcePdfId === id).map(p => p.sourcePageNum - 1));
      const shown = placeWidgets(srcDoc);
      await prepareFieldAppearances(srcDoc, form, pdfDoc, field => field.acroField.getWidgets().some((widget) => {
        const pages = shown.get(widget.dict);
        return !!pages?.some(page => exported.has(srcDoc.getPages().indexOf(page)));
      }));
      form.updateFieldAppearances();
      flattenShown(srcDoc, form, shown);
    }
    // B1: surface silently-dropped form values once, rather than losing them
    // without a trace. A warn (not an error) — the export still succeeds.
    if (droppedFields.length) {
      this._ctx.reportError.warn('toast.formValueDropped', { count: droppedFields.length });
    }
  }

  /** Save one page as a PDF, assembled like every other export — so a blank page has one too. */
  async downloadPage(pageIdx: number): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    // The page is chosen here, before the picker; it is exported as the assembly's snapshot has it.
    const docPage = documentModel.pages[pageIdx];
    if (!docPage) return;
    const filename = `${this._exportBaseName()}-page${pageIdx + 1}.pdf`;
    // #54: pick the save target inside the click's activation window, BEFORE the
    // async source load + page assembly (those awaits would outlive activation).
    const target = await pickSaveTarget(filename, SAVE_PDF);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.exportingPage');
    try {
      // Read with the assembly's snapshot: leaving the document forgets its password.
      const lock = this._ctx.exportPassword;
      const pdfDoc = await this._assemblePdfDoc(undefined, [docPage]);
      // Deleted while the dialog was open: nothing to write, and the user is told.
      if (!pdfDoc.getPageCount()) { reportError.warn('toast.extractNoPages'); _prog.failed(); return; }
      const bytes = await this._saveForExport(pdfDoc, lock);
      await this._saveOrDownload(target, bytes, filename, 'application/pdf');
      if (target === 'download') reportError.info('toast.pageDownloaded', { page: pageIdx + 1 });
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error(failureKey(err, 'toast.pageExportFailed'), err);
      _prog.failed();
    }
  }

  /**
   * Render a page to a raster image and save it. G20: resolution + format are
   * caller-controlled via `opts` — `scale` drives the pdf.js viewport (clamped to
   * [1,6], ~72–432 DPI), `format` picks PNG (lossless) vs JPEG, `quality` is the
   * JPEG encoder quality (clamped [0.5,1], ignored for PNG). A no-arg / no-opts
   * call is byte-identical to the historic export: scale 2, PNG, `.png` name.
   * Overlays still composite via the shared buildPageOverlays path; the save
   * target is acquired BEFORE the async raster (#54 transient-activation).
   */
  async downloadPageAsImage(pageIdx?: number, opts?: ImageExportOptions): Promise<void> {
    const { documentModel, reportError, progress } = this._ctx;
    const { pages, elements, sources, marks } = this._drawnSnapshotNow();
    const formValues = this._formValuesNow();
    const idx = pageIdx ?? documentModel.currentPageIndex;
    const docPage = pages[idx];
    if (!docPage) return;
    const scale  = clamp(opts?.scale ?? IMG_DEFAULTS.scale, IMG_SCALE_MIN, IMG_SCALE_MAX);
    const format: ImageExportFormat = opts?.format ?? IMG_DEFAULTS.format;
    const quality = clamp(opts?.quality ?? IMG_DEFAULTS.quality, IMG_QUALITY_MIN, IMG_QUALITY_MAX);
    const type = format === 'jpeg' ? SAVE_JPG : SAVE_PNG;
    // PNG ignores the quality arg; pass undefined so the call matches the historic
    // single-arg toBlob (and the lossless encoder isn't handed a no-op number).
    const blobQuality = format === 'jpeg' ? quality : undefined;
    const filename = `${this._exportBaseName()}-page${idx + 1}${type.ext}`;
    // #54: pick the save target BEFORE the pdf-lib assembly + pdf.js raster +
    // toBlob — all async, each would outlive the click's transient activation.
    const target = await pickSaveTarget(filename, type);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.exportingImage');
    try {
      const { PDFDocument, rgb, StandardFonts, degrees } = await import('@cantoo/pdf-lib');
      const pdfDoc = await PDFDocument.create();
      let page: BuildPageCtx['page'];
      let flattened: BuildPageCtx['flattened'];
      if (docPage.sourcePdfId === 'blank') {
        page = addBlankPage(pdfDoc, docPage, rgb);
      } else {
        const srcEntry = sources.get(docPage.sourcePdfId);
        if (!srcEntry) {
          reportError.error('toast.exportSourceNotFound');
          _prog.failed();
          return;
        }
        const srcDoc = await loadPdfDocument(srcEntry.bytes, { viewerCheck: 'source' });
        if (!pageIsRasterised(docPage, elements)) closePageContent(srcDoc.getPage(docPage.sourcePageNum - 1));
        const added = watchFlattening(srcDoc);
        await this._bakeFormValues(new Map([[docPage.sourcePdfId, srcDoc]]), formValues, pdfDoc, [docPage]);
        flattened = added()[docPage.sourcePageNum - 1];
        const copied = await copySourcePages(pdfDoc, srcDoc, [docPage.sourcePageNum - 1]);
        page = copied.pages[0];
        pdfDoc.addPage(page);
        if (copied.ocProperties) await carryLayers(pdfDoc, copied.ocProperties);
      }

      const pageElements = elements.filter(el => el.pageId === docPage.id);
      const layers = await this._applyOverlaysToPage(pdfDoc, page, docPage, pageElements, { rgb, degrees, StandardFonts }, marks, idx + 1, pages.length, flattened);
      this._warnUndrawn(pdfDoc);

      const pdfBytes   = await pdfDoc.save({ useObjectStreams: false });
      const renderDoc  = await pdfjsLib.getDocument(withPdfjsAssets({ data: pdfBytes })).promise;
      // `scale` is ~72 DPI per unit, per PHYSICAL inch — a /UserUnit page scales by its unit.
      let offscreen: HTMLCanvasElement | null;
      try {
        offscreen = await this._renderBaked(renderDoc, layers, unit => scale * unit);
      } finally {
        // #QA-2026-06-23 P2: release the pdf.js worker doc now that the canvas is rasterized
        // (the async toBlob below works on the canvas, not the doc).
        const task = (renderDoc as { loadingTask?: { destroy?: () => Promise<void> } }).loadingTask;
        if (task && typeof task.destroy === 'function') void task.destroy().catch(() => {});
      }
      if (!offscreen) { reportError.error('toast.canvasUnavailable'); _prog.failed(); return; }

      offscreen.toBlob((blob) => {
        if (!blob) { reportError.error('toast.imageExportFailed'); _prog.failed(); return; }
        // Target was acquired pre-raster; write/anchor it now. Save errors must
        // settle the progress bar, so route the async save through .then/.catch.
        this._saveOrDownload(target, blob, filename, type.mime)
          .then(() => {
            if (target === 'download') reportError.info('toast.imageExported', { page: idx + 1, format: format === 'jpeg' ? 'JPEG' : 'PNG' });
            else reportError.info('toast.pdfSaved', { name: target.name });
            _prog.done();
          })
          .catch((err) => { reportError.error('toast.imageExportFailed', err); _prog.failed(); });
      }, type.mime, blobQuality);
    } catch (err) {
      reportError.error(failureKey(err, 'toast.imageExportFailed'), err);
      _prog.failed();
    }
  }

  /**
   * G17 — render a page thumbnail that INCLUDES the user's overlay annotations
   * (every element type) + ink, by reusing the same compositor as the PNG export
   * (`_applyOverlaysToPage` → `buildPageOverlays`) at thumbnail scale.
   *
   * Returns `null` when the page has no overlay elements AND no ink: the caller
   * then falls back to the plain source raster, so an unedited thumbnail is
   * byte-identical to the pre-G17 path and costs nothing extra. A redaction is
   * composited as its visible fill rect. Source annotations under a redaction ARE stripped
   * here (via `_applyOverlaysToPage`), the same as on the PNG export — an earlier version of
   * this comment called the thumbnail "a preview, not the true content-stripping export path"
   * and paired it with the PNG export, which SECURITY.md grades as removal-grade.
   *
   * Mirrors `downloadPageAsImage` but returns a JPEG data URL (matching
   * `PDFRenderer.generateThumbnail`'s format/quality) and destroys the temporary
   * pdf.js doc — this path runs repeatedly as the user edits, so the worker must
   * not leak.
   */
  async renderThumbnailWithOverlays(pageIdx: number, thumbScale = 0.15): Promise<string | null> {
    const { reportError } = this._ctx;
    const { pages, elements, sources, marks } = this._drawnSnapshotNow();
    const docPage = pages[pageIdx];
    if (!docPage) return null;

    const pageElements = elements.filter(el => el.pageId === docPage.id);
    const hasInk = docPage.ink.length > 0;
    // Nothing to composite → let the caller use the cheaper source-only raster.
    if (pageElements.length === 0 && !hasInk) return null;
    // A6 — null means "use the plain source raster", which for a REDACTED page shows on screen exactly
    // what the redaction hides. So every failure below rejects for such a page (the panel then shows
    // "preview unavailable"), and only an unredacted page keeps the null fallback.
    const redacted = pageElements.some(el => el.type === 'redaction');

    let renderDoc: pdfjsLib.PDFDocumentProxy | undefined;
    try {
      const { PDFDocument, rgb, StandardFonts, degrees } = await import('@cantoo/pdf-lib');
      const pdfDoc = await PDFDocument.create();
      const libs = { rgb, degrees, StandardFonts };
      const pageNumber = pageIdx + 1;
      let layers: LayeredPage | null;

      if (docPage.sourcePdfId === 'blank') {
        const blankPage = addBlankPage(pdfDoc, docPage, rgb);
        layers = await this._applyOverlaysToPage(pdfDoc, blankPage, docPage, pageElements, libs, marks, pageNumber, pages.length);
      } else {
        const srcEntry = sources.get(docPage.sourcePdfId);
        if (!srcEntry) throw new Error(`source document ${docPage.sourcePdfId} is not loaded`);
        const srcDoc = await loadPdfDocument(srcEntry.bytes, { viewerCheck: 'source' });
        const { pages: [page], ocProperties } = await copySourcePages(pdfDoc, srcDoc, [docPage.sourcePageNum - 1]);
        pdfDoc.addPage(page);
        if (ocProperties) await carryLayers(pdfDoc, ocProperties);
        layers = await this._applyOverlaysToPage(pdfDoc, page, docPage, pageElements, libs, marks, pageNumber, pages.length);
      }

      const pdfBytes = await pdfDoc.save({ useObjectStreams: false });
      renderDoc = await pdfjsLib.getDocument(withPdfjsAssets({ data: pdfBytes })).promise;
      const canvas = await this._renderBaked(renderDoc, layers, () => thumbScale);
      if (!canvas) throw new Error('no 2d canvas context');
      return canvas.toDataURL('image/jpeg', 0.7);
    } catch (err) {
      reportError.silent(err, `renderThumbnailWithOverlays failed for page ${pageIdx}`);
      // A redacted page must fail CLOSED; an unredacted one falls back to the source-only raster.
      if (redacted) throw new Error(`thumbnail of redacted page ${pageIdx + 1} could not be rendered`);
      return null;
    } finally {
      const task = (renderDoc as { loadingTask?: { destroy?: () => Promise<void> } } | undefined)?.loadingTask;
      if (task && typeof task.destroy === 'function') void task.destroy().catch(() => {});
    }
  }

  async exportAsDocx(): Promise<void> {
    const { reportError, progress } = this._ctx;
    const filename = this._exportBaseName() + '.docx';
    // #54: pick the save target BEFORE the heavy flow extraction + DOCX build.
    // A content-less document never writes (the handle is abandoned, so no empty
    // file is created) — the dialog is the only cost of that rare miss.
    const target = await pickSaveTarget(filename, SAVE_DOCX);
    if (target === 'cancelled') return;
    const _prog = progress.begin('progress.generatingDocx');
    try {
      const flowDoc = await this._extractFlowDoc();
      // Emit a DOCX when there is text OR images. Only a document with neither
      // (e.g. a scanned PDF before OCR) is rejected — and even then with a
      // visible toast, never a silent no-op.
      const hasContent = flowDoc.pages.some(
        p => p.paragraphs.length > 0 || (p.images?.length ?? 0) > 0,
      );
      if (!hasContent) {
        reportError.warn('toast.exportNoText');
        _prog.done();
        return;
      }
      const blob = await flowDocToDocxBlob(flowDoc);
      await this._saveOrDownload(target, blob, filename, SAVE_DOCX.mime);
      if (target === 'download') reportError.info('toast.docxExported');
      else reportError.info('toast.pdfSaved', { name: target.name });
      _prog.done();
    } catch (err) {
      reportError.error('toast.exportFailed', err);
      _prog.failed();
    }
  }

  async exportAsMarkdown(): Promise<void> {
    const { reportError, progress } = this._ctx;
    const name = this._exportBaseName(); // now: another document can be opened before the text is ready
    const _prog = progress.begin('progress.generatingMarkdown');
    try {
      const flowDoc = await this._extractFlowDoc();
      const md = flowDocToMarkdown(flowDoc);
      if (!md.trim()) {
        reportError.warn('toast.exportNoText');
        _prog.done();
        return;
      }
      this._downloadBlob(new Blob([md], { type: 'text/markdown' }), name + '.md');
      reportError.info('toast.mdExported');
      _prog.done();
    } catch (err) {
      reportError.error('toast.exportFailed', err);
      _prog.failed();
    }
  }

  /**
   * Export recognized OCR text as a plain-text download, and best-effort copy it
   * to the clipboard. READ-ONLY: does NOT modify the document (unlike the in-page
   * 'visible'/'searchable' OCR modes). Empty text → warn, never an empty file.
   *
   * The clipboard write is a progressive enhancement — `navigator.clipboard` is
   * absent in insecure contexts and `writeText` legitimately rejects when the
   * permission is denied. Neither must block or fail the guaranteed .txt download,
   * so the failure is swallowed and reflected only in which toast is shown.
   */
  async exportOcrText(text: string): Promise<void> {
    const { reportError } = this._ctx;
    const body = text.trim();
    if (!body) { reportError.warn('toast.exportNoText'); return; }
    const name = this._exportBaseName(); // now: another document can be opened while this one's text is written
    let copied = false;
    try {
      const clip = navigator.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        await clip.writeText(body);
        copied = true;
      }
    } catch {
      copied = false;
    }
    this._downloadBlob(new Blob([body], { type: 'text/plain;charset=utf-8' }), name + '.txt');
    reportError.info(copied ? 'toast.ocrTextCopied' : 'toast.ocrTextExported');
  }

  /**
   * Export recognized OCR text as an editable Word (.docx) — the clean, editable
   * deliverable for a scanned page. Builds a linear, reading-order transcription
   * (the scan's column/table layout is NOT reconstructed — documented ceiling).
   * Empty text → warn, never an empty file.
   */
  async exportOcrDocx(text: string): Promise<void> {
    const { reportError, progress } = this._ctx;
    const body = text.trim();
    if (!body) { reportError.warn('toast.exportNoText'); return; }
    const name = this._exportBaseName(); // now: another document can be opened while this one's text is written
    const _prog = progress.begin('progress.generatingDocx');
    try {
      const blob = await flowDocToDocxBlob(ocrTextToFlowDoc(body));
      this._downloadBlob(blob, name + '.docx');
      reportError.info('toast.docxExported');
      _prog.done();
    } catch (err) {
      reportError.error('toast.exportFailed', err);
      _prog.failed();
    }
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private _exportBaseName(): string {
    return (this._ctx.currentFilename || 'document').replace(/\.pdf$/i, '');
  }

  /**
   * Write already-serialized PDF bytes to a resolved save target (#54): a file
   * handle (native save) or the anchor download. `target` must not be 'cancelled'
   * (callers handle that earlier). Returns which path was taken so the caller can
   * pick the right toast by branching on `target` themselves (which narrows it).
   *
   * PDF-bytes shim over `_saveOrDownload` — kept so the historic PDF callers
   * (downloadPDF / downloadPageRange / downloadFlattened) read unchanged.
   */
  private async _saveBytesTo(target: Exclude<SaveTarget, 'cancelled'>, bytes: Uint8Array, filename: string): Promise<void> {
    await this._saveOrDownload(target, bytes, filename, 'application/pdf');
  }

  /**
   * Write export output to a resolved save target (#54/G19): a file handle
   * (native "Save As") or the anchor-download fallback. Accepts PDF/image bytes
   * (`Uint8Array`) or a ready Blob (CSV / DOCX / PNG) — the download path wraps
   * bytes in a `mime` Blob; the handle path writes either as-is. `target` must
   * not be 'cancelled' (callers handle the user-cancel no-op before any work).
   */
  private async _saveOrDownload(
    target: Exclude<SaveTarget, 'cancelled'>,
    data: Uint8Array | Blob,
    filename: string,
    mime: string,
  ): Promise<void> {
    if (target === 'download') {
      const blob = data instanceof Blob ? data : new Blob([data.buffer as ArrayBuffer], { type: mime });
      this._downloadBlob(blob, filename);
    } else {
      await writeToHandle(target, data);
    }
    // The file that was opened had a password and this copy does not, unless Lock PDF gave it one.
    const locked = mime === 'application/pdf' && this._ctx.exportPassword;
    if (!locked && [...this._ctx.documentModel.sourcePdfs.values()].some(s => s.lock)) {
      queueMicrotask(() => { this._ctx.reportError.warn('toast.savedWithoutPassword'); }); // after "Saved to …", which it would replace
    }
  }

  private _downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Serialise a user-facing PDF export, encrypting it when `lock` — the export password as it was when the export took
   * its snapshot, never the live one — is set.
   *
   * With a password the save uses OBJECT STREAMS, and that is the encryption, not an optimisation.
   * pdf-lib's writer encrypts `PDFStream` objects only; every other string (a link's /URI, a note's
   * /Contents) was written in plaintext while /Encrypt told a reader all strings were encrypted —
   * so the file leaked them to a text editor AND a reader holding the password decrypted them into
   * garbage (pdf.js read the annotations as ""). Inside an object stream they are encrypted with it.
   * What stays outside one, and so stays plaintext, is bounded in SECURITY.md.
   *
   * Without a password the save stays classic: `assemblePdfBytes` feeds the signer, whose
   * `assertClassicXref` refuses xref streams, and every unencrypted export keeps its existing bytes.
   * One seam for the export paths — the four downloads and, since WS7 round 11, sanitize; a copy of this
   * conditional per path is how they would drift. [WS7 round 10]
   */
  private async _saveForExport(pdfDoc: BuildPageCtx['pdfDoc'], lock: IExportContext['exportPassword']): Promise<Uint8Array> {
    if (!lock) return pdfDoc.save({ useObjectStreams: false });
    await this._applyExportPassword(pdfDoc, lock);
    return pdfDoc.save({ useObjectStreams: true });
  }

  private async _applyExportPassword(pdfDoc: BuildPageCtx['pdfDoc'], pw: IExportContext['exportPassword']): Promise<void> {
    if (!pw) return;
    // CORE-P0-2: AES-256 + full usage permissions (see export/encryption.ts).
    await encryptPdf(pdfDoc, { userPassword: pw.user, ownerPassword: pw.owner });
  }

  /**
   * Bake the overlays of one page. A page with a redaction is never baked in place: it is split into layers
   * (`layerRedactedPage`, which also drops the source annotations the redaction meets), `pdfDoc` then holds those
   * pages, and the caller must render them with `_renderBaked` — a plain render of page 1 is the uncovered source.
   * The PDF exports never get here with a redaction; they go through `rasterizePageWithRedactions`.
   */
  private async _applyOverlaysToPage(
    pdfDoc: BuildPageCtx['pdfDoc'],
    page: BuildPageCtx['page'],
    docPage: DrawnPage,
    pageElements: BuildPageCtx['elements'],
    pdfLib: BuildPageCtx['pdfLib'],
    marks: PageMarks,
    pageNumber?: number,
    pageCount?: number,
    flattened?: BuildPageCtx['flattened'],
  ): Promise<LayeredPage | null> {
    const ctx: BuildPageCtx = {
      pdfDoc, page, docPage,
      elements: pageElements,
      pdfLib,
      userRot: docPage.rotation ?? 0,
      sourceRot: page.getRotation().angle as number,
      watermark: marks.watermark,
      inkLayer: inkOf(docPage),
      reportError: this._ctx.reportError,
      bates: marks.bates, pageNumber, pageCount, flattened,
    };
    if (pageElements.some(el => el.type === 'redaction')) return layerRedactedPage(ctx);
    await buildPageOverlays(ctx);
    return null;
  }

  /** Render the page `_applyOverlaysToPage` baked, at `scale` pixels per point. Null when there is no 2D canvas. */
  private async _renderBaked(
    renderDoc: pdfjsLib.PDFDocumentProxy, layers: LayeredPage | null, scaleFor: (userUnit: number) => number,
  ): Promise<HTMLCanvasElement | null> {
    const page = await renderDoc.getPage(1);
    const scale = scaleFor(pageUserUnit(page));
    if (layers) return renderRedactedLayers(renderDoc, layers, scale);
    const vp = pointViewport(page, { scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    if (!canvas.getContext('2d')) return null;
    await page.render({ canvas, viewport: vp }).promise;
    return canvas;
  }

  /**
   * Reconstruct a flow-document model from source PDF text layers for DOCX/MD export.
   * Blank pages and pages without a source are skipped.
   */
  private async _extractFlowDoc(): Promise<FlowDoc> {
    const { pages, elements, sources } = this._snapshotNow();
    const flowDoc: FlowDoc = { pages: [] };
    const formHidden = new FormHiddenTextFinder();
    // Limits row 22 (D11): internal links resolve after every page is built — a link may point forward. `goTo` holds
    // each link's target (source page + view top, crop frame); `flowPageOf` the first exported page per source page.
    const goTo = new Map<string, { srcKey: string; top?: number }>();
    const flowPageOf = new Map<string, FlowPage>();
    for (const docPage of pages) {
      // Text the user TYPED on this page (overlay TextElements). `el.text` is logical
      // Unicode, so this exports correctly in DOCX/MD — including Arabic (#4).
      // Interleaved into the source text by reading order on a source page (G12);
      // emitted alone on a blank page. The reading-order `y` is attached below for
      // a source page (it needs the source page height, known after getPage).
      // `dropElementsUnderRedactions` FIRST: the PDF export removes overlay text under a redaction, and
      // this path must agree. Without it, redacting a typed note removed it from the exported PDF while
      // "Export to Word" on the same page handed it back — promoted to a heading if it was styled as one.
      // Both this and the redaction live in editor display space, so no conversion is involved.
      const overlayEls: OverlayTextLike[] = (await dropElementsUnderRedactions(
        elements.filter(el => el.pageId === docPage.id),
      ))
        .filter((el): el is TextElement => el.type === 'text')
        .map((el) => ({
          text: el.text, x: el.x, y: el.y, fontSize: el.fontSize,
          color: el.color, fontFamily: el.fontFamily, bold: el.bold, italic: el.italic,
        }));
      const src = sources.get(docPage.sourcePdfId);
      if (!src || !docPage.sourcePageNum) {
        // Blank page (no source) carrying typed text: emit it so the text isn't dropped
        // — this is the "blank page + typed Arabic → empty DOCX" bug. No pageHeight is
        // passed: overlay-only order is already correct via the function's x/y sort, so
        // these paragraphs carry no reading-order `y` (G12 only matters when merging
        // with source paragraphs).
        const blankParas = textElementsToFlowParagraphs(overlayEls);
        if (blankParas.length > 0) {
          flowDoc.pages.push({
            width: docPage.blankWidth ?? 595,
            height: docPage.blankHeight ?? 842,
            paragraphs: blankParas,
          });
        }
        continue;
      }
      const page = await src.doc.getPage(docPage.sourcePageNum);

      // Redaction-aware extraction: drop any source text item that sits under a
      // redaction box on this page so redacted text never leaks into the flow
      // export (DOCX/MD/TXT). Rects live in editor DISPLAYED space (top-left origin,
      // rotated orientation); reconstructPage un-rotates them via `totalRot` so they
      // match pdf.js's UNROTATED content-space text items (CORE-P0-1 — without this,
      // redacted text leaked on rotated pages). The raster PDF path is unaffected.
      const totalRot = (((page.rotate ?? 0) + (docPage.rotation ?? 0)) % 360 + 360) % 360;
      const redactions: RedactionRect[] = elements
        .filter(el => el.pageId === docPage.id && el.type === 'redaction')
        .map(el => ({ x: el.x, y: el.y, width: el.width, height: el.height, rotation: el.rotation }));

      // B1: a tagged PDF carries a struct tree. When present, request the
      // marked-content text variant (markers tie struct leaves to text items) so
      // reconstructPage can take the exact-replace path. Untagged pages keep the
      // plain getTextContent() call → byte-identical extraction (~85% of files).
      const structTree = (await page.getStructTree().catch(() => null)) as StructTreeNodeLike | null;
      const useStruct = !!structTree?.children?.length;
      const [content, opList, annotations] = await Promise.all([
        page.getTextContent(useStruct ? { includeMarkedContent: true } : undefined),
        page.getOperatorList().catch(() => null),
        page.getAnnotations().catch(() => [] as unknown[]),
      ]);

      // `rotation: 0` — pdf.js reports text items in UNROTATED content space, and `reconstructPage`
      // uses these dims both to flip y for `isItemRedacted` and to un-rotate the redaction rects. With
      // the default (`page.rotate`) the dims are swapped on a `/Rotate 90|270` page, so the redaction
      // filter mis-maps and redacted source text leaked into DOCX/MD/TXT. CORE-P0-1's comment claimed
      // rotated pages were covered; it had only fixed 0/180, where the error cancels.
      const vp = pointViewport(page, { scale: 1, rotation: 0 });

      // ── C22 — ONE FRAME, established once, here ────────────────────────────────────────
      // pdf.js reports every CONTENT channel in ABSOLUTE user space: text items, operator-list
      // CTMs (rules, images, colour keys) and Link rects alike. But the page box handed to
      // `reconstructPage` is the CROP box. On a `/CropBox [0 0 w h]` page the frames coincide;
      // give the page an origin and the flow model's margins, image anchors and reading order are
      // all computed against a box its coordinates do not belong to (C22).
      //
      // Measured on `/CropBox [50 50 350 350]` before this fix: item (100,300), rule (100,296),
      // colour key "100,300", image ctm e/f (120,200) — all absolute, and all mutually CONSISTENT.
      // That consistency is what makes one translation safe, and it is also the hazard: colour,
      // underline and hyperlink are matched BY POSITION, so moving the words without moving those
      // channels would fix the layout and silently break all three. Every channel below therefore
      // moves together, and the two that carry several channels at once (`walkPageOps` via its
      // base transform) do so by construction rather than by discipline.
      const cropOriginX = vp.viewBox[0], cropOriginY = vp.viewBox[1];
      // The page box in the normalised frame. Equal to `vp.viewBox` on a zero-origin page, which
      // is why every existing fixture is byte-identical and the whole flow suite is the guard.
      const cropFrame = [0, 0, vp.width, vp.height];

      // Redaction rects mapped ONCE into the frame pdf.js reports both text items and image
      // placements in (x in that frame, y measured down from the crop top). The links and the image
      // channel below are filtered with these; `reconstructPage` is handed the same `cropFrame` and derives
      // the same thing for the text channels, so all three agree by construction.
      //
      // The frame is `cropFrame`, NOT `vp.viewBox`: every channel below is translated to the
      // crop origin, so mapping the rects into absolute space here would re-introduce the
      // offset on one side of the comparison and the filter would silently stop matching. The two
      // are equal on a zero-origin page, and the invariance is exact on any other — an item's
      // distance below the crop top is `(y1 − y0) − (y − y0) = y1 − y`, which is what this
      // computed before. `redaction-crop-origin.browser.test.ts` is the guard.
      const pageSpaceRedactions = redactions.map(
        r => redactionRectToPageSpace(r, cropFrame, totalRot),
      );

      // Gap 2: Link annotations → hyperlinks. pdf.js gives each Link a `url` and a
      // `rect` [x0,y0,x1,y1] in PDF user space (y-up) — the same space the text
      // item transforms live in, so reconstructPage can bbox-match words to URLs.
      // Limits row 22 (D11): a Link carrying a `dest` instead is an internal jump; it gets an anchor KEY naming its
      // target, and `resolveLinkAnchors` below turns that into a Word bookmark / Markdown anchor once every page exists.
      const links: FlowLinkRect[] = [];
      for (const a of annotations as Array<{ subtype?: string; url?: string; dest?: unknown; rect?: number[] }>) {
        if (a.subtype !== 'Link' || !Array.isArray(a.rect) || a.rect.length !== 4) continue;
        const [rx0, ry0, rx1, ry1] = a.rect;
        const box = {
          x0: Math.min(rx0, rx1) - cropOriginX, y0: Math.min(ry0, ry1) - cropOriginY,
          x1: Math.max(rx0, rx1) - cropOriginX, y1: Math.max(ry0, ry1) - cropOriginY,
        };
        // One link can cover several words: with one of them redacted, the others would still carry its target.
        if (annotationRectRedacted([box.x0, box.y0, box.x1, box.y1], pageSpaceRedactions, cropFrame[3])) continue;
        if (typeof a.url === 'string' && a.url) { links.push({ url: a.url, ...box }); continue; }
        if (a.dest === undefined || a.dest === null) continue;
        const target = await resolveGoToDest(src.doc as unknown as DestDoc, a.dest);
        if (!target) continue;
        let top: number | undefined;
        if (target.top !== undefined) {
          // The destination's top is in the TARGET page's absolute user space; paragraphs carry y in its crop frame.
          const tp = target.pageNum === docPage.sourcePageNum ? page : await src.doc.getPage(target.pageNum);
          top = target.top - pointViewport(tp, { scale: 1, rotation: 0 }).viewBox[1];
        }
        const srcKey = `${docPage.sourcePdfId}#${target.pageNum}`;
        const key = `${srcKey}#${top ?? ''}`;
        goTo.set(key, { srcKey, top });
        links.push({ anchor: key, ...box });
      }

      // When the marked-content variant was requested, the stream interleaves
      // boundary markers (carry `type`) with text items; the heuristic path + font
      // map want text items only. markedItems keeps the full stream for the struct path.
      // C22: translated HERE, before anything downstream reads a position — the struct-tree path
      // consumes `markedItems` directly, so normalising only the filtered `items` would leave a
      // tagged PDF on the old frame.
      // Pure operator-list walk → text colors, rules, image placements (M2 #22). Hoisted above the
      // items because of A2: text a Form XObject draws past its own /BBox is invisible, yet
      // `getTextContent` reports it, and the walk is what says whether this page has any. Only then is
      // the exact attribution paid for; the hidden items leave BEFORE anything reads a position.
      // C22: the origin argument carries `rules`, `vRules`, the image CTMs AND the `colorMap`
      // keys into the crop frame together — they all derive from the walker's ctm, so this one
      // argument is what makes a partial normalisation of those four unexpressible.
      const OPS = pdfjsLib.OPS as unknown as Record<string, number>;
      const ops = opList ? walkPageOps(opList, OPS, { x: cropOriginX, y: cropOriginY }) : null;
      let sourceItems = content.items as unknown as Array<RawTextItem | MarkedContentMarker>;
      if (ops?.formTextOutsideClip) {
        const hidden = await this._formHiddenItems(formHidden, src.bytes, docPage.sourcePageNum - 1, sourceItems);
        if (hidden?.size) sourceItems = sourceItems.filter((_, i) => !hidden.has(i));
      }
      const markedItems = translateItemsToCropOrigin(sourceItems, cropOriginX, cropOriginY);
      const items = (useStruct ? markedItems.filter(it => !('type' in it)) : markedItems) as RawTextItem[];
      const styles = content.styles as Record<string, { fontFamily?: string }>;

      const fonts: FontInfoMap = {};
      for (const it of items) {
        if (fonts[it.fontName]) continue;
        let realName = it.fontName;
        try {
          const f = page.commonObjs.get(it.fontName) as { name?: string } | null;
          if (f?.name) realName = f.name;
        } catch {
          const psMatch = it.fontName.match(/\+(.+)$/);
          realName = psMatch ? psMatch[1] : it.fontName;
        }
        fonts[it.fontName] = { name: realName, family: styles[it.fontName]?.fontFamily };
      }

      let colorMap = new Map<string, string>();
      let pageRules: RuleRect[] = [];
      let pageVRules: RuleRect[] = [];
      const pageImages: FlowImage[] = [];

      if (ops) {
        colorMap = ops.colorMap;
        pageRules = ops.rules;
        pageVRules = ops.vRules;
        if (ops.images.length > 0) {
          // Render off-screen so pdfjs-dist v6 commits all image XObjects to
          // page.objs before we read them. Without this, page.objs is empty on
          // pages that have never been displayed (bitmap data arrives via async
          // worker messages only while an intent state is active).
          const renderCanvas = document.createElement('canvas');
          renderCanvas.width = Math.ceil(vp.width);
          renderCanvas.height = Math.ceil(vp.height);
          const renderCtx = renderCanvas.getContext('2d');
          if (renderCtx) {
            await page.render({ canvas: renderCanvas, canvasContext: renderCtx, viewport: vp }).promise;
          }
          for (const placement of ops.images) {
            // REDACTION LEAK FIX: the four TEXT channels were filtered and this one was not, so
            // a redaction over a picture removed the words on top of it while the picture itself
            // was embedded whole in the DOCX/MD/TXT export. On a SCANNED page that is the entire
            // page as one image XObject, which is the canonical redaction case — the tool's core
            // promise, inverted. Measured: `images_under_redaction = 1`.
            // Dropping the whole image is deliberate and matches the blank-page precedent: for a
            // leak filter, over-approximating is the only safe direction. The cost is real and is
            // disclosed in SECURITY.md — one redaction anywhere on a scan removes that scan from
            // these exports. Burning the box into the bitmap (as the OCR path already does) is the
            // follow-up that would let the rest of the scan survive.
            // `cropFrame[3]` (= vp.height), not `vp.viewBox[3]`: the placement CTM is now in the
            // crop frame, so the top edge it is measured down from is the crop HEIGHT. Identical
            // on a zero-origin page.
            if (imagePlacementRedacted(placement.ctm, pageSpaceRedactions, cropFrame[3])) continue;
            const img = this._rasterizeImagePlacement(page, placement, vp.height);
            if (img) pageImages.push(img);
          }
        }
      }

      // The last argument is the page box in the frame the items are now in, and it is
      // load-bearing: `reconstructPage` maps the redaction rects through it, so a mismatch with
      // the items' frame makes the filter silently no-op (pinned by
      // tests/browser/redaction-crop-origin.browser.test.ts). It is a ZERO origin BY CONSTRUCTION
      // here rather than by luck — `cropFrame` is passed explicitly, and identically to
      // `pageSpaceRedactions` above, so the two cannot drift apart in a later edit.
      const flowPage = reconstructPage(items, fonts, vp.width, vp.height, colorMap, redactions, links.length ? links : undefined, pageRules.length ? pageRules : undefined, totalRot, pageVRules.length ? pageVRules : undefined, useStruct ? { tree: structTree, markedItems } : undefined, cropFrame);
      if (pageImages.length > 0) flowPage.images = pageImages;
      // Interleave typed overlay text into the source paragraphs by reading order
      // (G12) instead of appending it at the end. The overlay paragraphs get a PDF
      // y-up `y` from the SOURCE page height (vp.height, NOT the blank fallback) so
      // a note typed mid-page exports mid-page. No overlay → flowPage.paragraphs is
      // returned unchanged (byte-identical pre-G12 output).
      const overlayParas = textElementsToFlowParagraphs(overlayEls, vp.height);
      flowPage.paragraphs = interleaveByReadingOrder(flowPage.paragraphs, overlayParas);
      flowDoc.pages.push(flowPage);
      const srcKey = `${docPage.sourcePdfId}#${docPage.sourcePageNum}`;
      if (!flowPageOf.has(srcKey)) flowPageOf.set(srcKey, flowPage);
    }
    assignHeadings(flowDoc);
    // B3: attach the source PDF outline (bookmarks) so the DOCX writer can emit a
    // Word TOC field. v1 uses the FIRST source PDF carrying a non-empty outline
    // (multi-source merge = v1b). No outline → field stays unset → byte-identical.
    try {
      for (const [, src] of sources) {
        const raw = (await src.doc.getOutline()) as Array<{ title?: string; items?: unknown[] }> | null;
        const items = raw?.length ? flattenOutline(raw as Parameters<typeof flattenOutline>[0]) : [];
        if (items.length) { flowDoc.outline = items; break; }
      }
    } catch { /* no outline available → no TOC, export unchanged */ }
    // B5: hoist a running header/footer (repeated top/bottom band across pages)
    // into doc.header/footer and drop the inline duplicates. No band → no-op.
    applyRepeatedBands(flowDoc);
    // After the header/footer hoist, so a bookmark never lands on a paragraph that has just left the body. A target
    // whose page is not in this export (deleted, or a blank) stays unresolved and its link exports as plain text.
    if (goTo.size) {
      const targets = new Map<string, LinkTarget>();
      for (const [key, t] of goTo) {
        const fp = flowPageOf.get(t.srcKey);
        if (fp) targets.set(key, { page: fp, top: t.top });
      }
      resolveLinkAnchors(flowDoc.pages, targets);
    }
    return flowDoc;
  }

  /**
   * Rasterize one image-XObject placement (from walkPageOps) into a FlowImage:
   * resolve its bitmap from page.objs / commonObjs, draw it, pick PNG vs JPEG by
   * alpha + size (Gap 7), and decompose the draw CTM for true on-page size +
   * rotation (Gap d). Returns null when the bitmap is unavailable or sub-10pt.
   * DOM-dependent (canvas) — the impure complement to the pure walkPageOps.
   */
  private _rasterizeImagePlacement(
    page: { objs: { has(id: string): boolean; get(id: string): unknown }; commonObjs: { has(id: string): boolean; get(id: string): unknown } },
    placement: ImagePlacement,
    viewportHeight: number,
  ): FlowImage | null {
    const { name: imageName, ctm } = placement;
    try {
      // Images reused across ≥2 pages are promoted by pdf.js's GlobalImageCache to
      // the document-global `commonObjs` store with a `g_`-prefixed name; page-local
      // images stay in `page.objs`. Resolve from whichever store holds this name —
      // reading the wrong store throws and silently drops the image.
      const store = imageName.startsWith('g_') ? page.commonObjs : page.objs;
      if (!store.has(imageName)) return null;
      const imgData = store.get(imageName) as { width: number; height: number; bitmap?: CanvasImageSource } | null;
      if (!imgData?.bitmap) return null;
      const imgCanvas = document.createElement('canvas');
      imgCanvas.width = imgData.width;
      imgCanvas.height = imgData.height;
      const imgCtx = imgCanvas.getContext('2d');
      if (!imgCtx) return null;
      imgCtx.drawImage(imgData.bitmap, 0, 0);
      // Gap 7: pick PNG vs JPEG. Detect alpha (any non-opaque pixel) so transparent
      // images stay PNG; large opaque rasters become JPEG to avoid multi-MB
      // lossless PNG bloat for scanned photos.
      let hasAlpha = false;
      try {
        const px = imgCtx.getImageData(0, 0, imgCanvas.width, imgCanvas.height).data;
        for (let p = 3; p < px.length; p += 4) {
          if (px[p] < 255) { hasAlpha = true; break; }
        }
      } catch { hasAlpha = true; /* unreadable/tainted → safe lossless PNG */ }
      const mimeType = pickImageMime({ width: imgData.width, height: imgData.height, hasAlpha });
      const dataUrl = imgCanvas.toDataURL(mimeType, mimeType === 'image/jpeg' ? 0.85 : undefined);
      const base64 = dataUrl.split(',')[1];
      if (!base64) return null;
      // Decompose scale + rotation from the draw CTM. For axis-aligned images this
      // reduces to width=|a|, height=|d|; for rotated ones it recovers the true
      // on-page size AND the rotation angle (was silently dropped — Gap d).
      const { scaleX, scaleY, rotation } = decomposeImageCtm(ctm);
      const w = scaleX, h = scaleY;
      if (w <= 10 || h <= 10) return null;
      const img: FlowImage = {
        x: ctm[4], y: viewportHeight - ctm[5] - h,
        width: w, height: h,
        base64, mimeType,
      };
      // Snap near-zero noise to 0; store only meaningful rotation.
      if (rotation > 0.5 && rotation < 359.5) img.rotation = Math.round(rotation);
      return img;
    } catch {
      return null; // graceful skip if bitmap unavailable
    }
  }
}
