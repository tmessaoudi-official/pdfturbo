/**
 * OCR handler — renders the current source page to a canvas, runs OCR
 * (tesseract.js, dynamically imported by the core), and inserts the recognized
 * words as undoable, selectable, exportable text elements.
 *
 * Output decision (2026-06-15): recognized text becomes real TextElements added
 * through a single MacroCmd, so the whole OCR layer is one undo, and the text is
 * immediately searchable / selectable / DOCX-MD-exportable via existing seams —
 * rather than a bespoke transparent overlay layer.
 *
 * 100% client-side: the page never leaves the browser. ALL tesseract assets
 * (worker, WASM core, traineddata) are served from the app origin ('self') so
 * OCR works under the strict CSP (`connect-src 'self'`) and offline — the CDN
 * defaults are blocked by that CSP. Assets are vendored by
 * `scripts/prepare-ocr-assets.mjs`; paths are built by `ocrAssetPaths`.
 */
import type { DocumentModel, DocumentPage, SourcePdf } from '../core/documentModel';
import { recognizePage, resolveLanguage } from '../ocr';
import type { OcrResult } from '../ocr/ocrTypes';
import { TextElement } from '../elements/textElement';
import { AddElementCmd, MacroCmd, type HistoryManager } from '../core/historyManager';
import { applySearchableLayerToPdf, partitionWordsByFont } from '../ocr/searchableTextLayer';
import type { IErrorReporter } from '../contracts/errorReporter';
import type { PDFElement } from '../elements/annotationElement';
import { RedactionElement } from '../elements/redactionElement';
import { redactionRectToContent, inverseTransformPoint } from '../utils/geometry';
import { pointViewport } from '../utils/pointViewport';

/**
 * Narrow role-interface the OCR handler requires from the app (M2 #18). Decouples
 * the handler from the concrete PDFTurboApp god-class — mirrors the per-component
 * context convention already used by SignatureManager (`ISignatureContext`).
 */
export interface IOcrContext {
  readonly reportError: IErrorReporter;
  readonly documentModel: DocumentModel;
  readonly historyManager: HistoryManager;
  /** Live element array for the current page — AddElementCmd mutates it in place. */
  readonly elements: PDFElement[];
  rebuildElementLayer(): void;
  autosave(): void;
  /** Swap a source PDF's bytes (undoable + persisted); resolves false if discarded, or if `base` is no longer its bytes. */
  _applySourcePdfEdit(src: SourcePdf, newBytes: Uint8Array, pageId: string, base: Uint8Array): Promise<boolean>;
  /** Leave an open text edit; what is still being written, or null. */
  finishTextEdit(): Promise<void> | null;
}

/**
 * OCR output mode:
 * - `'visible'`    — recognized words become editable, selectable TextElements (the
 *                    original behaviour; the default so existing callers are unchanged).
 * - `'searchable'` — recognized words become an INVISIBLE (`3 Tr`) text layer baked
 *                    into the source page, making a scan selectable/searchable with
 *                    no visible change (the canonical "OCR a scan" deliverable).
 */
export type OcrOutputMode = 'visible' | 'searchable';

export interface OcrRunProgress {
  /** 0..1 recognition progress. */
  progress: number;
  /** tesseract status string (e.g. 'recognizing text'). */
  status: string;
}

interface OcrWordLike {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

/** Local 'self'-served tesseract asset locations (CSP-safe). */
export interface OcrAssetPaths {
  /** Directory of the WASM core variants (`tesseract-core*.wasm.js`). */
  corePath: string;
  /** URL of the worker script. */
  workerPath: string;
  /** Directory base for `<lang>.traineddata.gz`. */
  langPath: string;
}

/**
 * Build the local, same-origin tesseract asset paths from the app's base URL
 * (`import.meta.env.BASE_URL`, e.g. "/pdfturbo/"). These point at the assets
 * vendored under `public/tesseract/` so tesseract never falls back to its CDN
 * (which the app CSP blocks → broken OCR). Pure → unit-testable; the test
 * guards against any regression that reintroduces a CDN/remote path.
 */
export function ocrAssetPaths(base: string): OcrAssetPaths {
  // Normalize to a single trailing slash so concatenation is predictable
  // regardless of whether BASE_URL ends with "/".
  const b = base.endsWith('/') ? base : `${base}/`;
  const root = `${b}tesseract`;
  return {
    corePath: `${root}/core`,
    workerPath: `${root}/worker.min.js`,
    langPath: `${root}/lang`,
  };
}

/**
 * Maps a point on the OCR canvas (pixels) to the editor's display space (points, top-left origin).
 * The OCR canvas is rendered at the page's INTRINSIC `/Rotate` only; the editor shows the page at
 * `/Rotate + docPage.rotation`.
 */
export type OcrCanvasToDisplay = (cx: number, cy: number) => { x: number; y: number };

/**
 * Map one OCR word (image-pixel bbox, top-left origin) to a TextElement in element space (PDF points,
 * top-left origin). Pure → jsdom-unit-testable.
 *
 * With no user rotation the canvas and the display share one frame, so only the render scale divides
 * out — the original formula, kept exactly. With a user rotation (A3, 2026-09-26) the display is the
 * canvas turned by `userRot`, so a plain divide put every word off the text it came from (measured up to
 * 110pt). Then the word keeps its reading size from the bbox, its centre goes through `toDisplay`, and
 * it carries `rotation = userRot` — so it reads along the same axis as the glyphs it was read from.
 * The engine's input is unchanged: it still reads the canvas at the intrinsic `/Rotate`.
 */
export function ocrWordToTextElement(
  w: OcrWordLike, scale: number, pageId: string, userRot = 0, toDisplay?: OcrCanvasToDisplay,
): TextElement {
  const width = Math.max(8, (w.bbox.x1 - w.bbox.x0) / scale);
  const height = Math.max(8, (w.bbox.y1 - w.bbox.y0) / scale);
  const rot = ((userRot % 360) + 360) % 360;
  let x = w.bbox.x0 / scale;
  let y = w.bbox.y0 / scale;
  if (rot && toDisplay) {
    const c = toDisplay((w.bbox.x0 + w.bbox.x1) / 2, (w.bbox.y0 + w.bbox.y1) / 2);
    x = c.x - width / 2;
    y = c.y - height / 2;
  }
  const el = new TextElement(x, y, pageId, {
    width,
    height,
    fontSize: Math.max(6, Math.round(height * 0.8)),
    multiline: false,
  });
  if (rot && toDisplay) el.rotation = rot;
  el.text = w.text;
  return el;
}

export class OcrHandler {
  // Higher render scale → more pixels for the recognizer → better accuracy.
  private static readonly RENDER_SCALE = 2;

  // M0 #6 — single-flight gate. A second concurrent run() would spin up another
  // tesseract WASM worker (unbounded) and could double-commit the searchable
  // byte-swap. The run button is also disabled in the UI; this is the authoritative
  // backstop for any other / programmatic entry point.
  private _running = false;

  constructor(private readonly app: IOcrContext) {}

  /**
   * Recognize text on the current page and emit it in the requested {@link OcrOutputMode}.
   * @returns the number of words placed (0 when the page is blank/has no source,
   *          or no usable text was found), or null when nothing was placed for a reason the user has already been told:
   *          the page is no longer the one the words were read from, or the write failed.
   * @throws SearchableLayerError('ROTATED_PAGE') in `'searchable'` mode only on a
   *   NON-cardinal rotation (a `/Rotate` that is not a multiple of 90). Cardinal
   *   rotations (90/180/270) are remapped to unrotated PDF coords and supported.
   */
  async run(
    language: string,
    mode: OcrOutputMode = 'visible',
    onProgress?: (p: OcrRunProgress) => void,
  ): Promise<number | null> {
    const app = this.app;
    if (this._running) {
      // A recognition is already in flight — ignore the re-entry (no 2nd WASM worker,
      // no double commit). Reaching here requires bypassing the disabled run button.
      app.reportError.silent(undefined, 'OcrHandler.run: ignored — already running');
      return 0;
    }
    const page = app.documentModel.currentPage;
    if (!page) return 0;
    // Blank pages (sourcePageNum 0) carry no rasterizable source.
    const src = app.documentModel.sourcePdfs.get(page.sourcePdfId);
    if (!src?.doc || page.sourcePageNum < 1) return 0;

    this._running = true;
    try {
      return await this._run(app, page, src, language, mode, onProgress);
    } finally {
      this._running = false;
    }
  }

  private async _run(
    app: IOcrContext,
    page: DocumentPage,
    src: SourcePdf,
    language: string,
    mode: OcrOutputMode,
    onProgress?: (p: OcrRunProgress) => void,
  ): Promise<number | null> {
    const model = app.documentModel;
    const rotation = page.rotation ?? 0;
    // The page is read once a text edit still being written is in it. What was read is then true of these bytes only: a
    // line deleted while the engine works must not come back with its words.
    const writing = app.finishTextEdit();
    if (writing) await writing;
    const base = src.bytes;
    const recd = await this._recognize(page, src, language, onProgress);
    if (!recd) return 0;
    const { result, scale, userRot, toDisplay } = recd;
    // Words placed for the old turn of a page land off the text they came from; the searchable layer lies in the
    // page's own frame, which a turn does not move.
    if (src.bytes !== base || this._pageLeft(model, page) || (mode === 'visible' && (page.rotation ?? 0) !== rotation)) {
      app.reportError.warn('toast.ocrPageChanged');
      return null;
    }

    if (mode === 'searchable') {
      // Count what will actually be placed (Arabic + WinAnsi-safe Latin); non-Latin
      // non-Arabic and empties are dropped by the partition.
      const { latin, arabic } = partitionWordsByFont(result.words);
      const placed = latin.length + arabic.length;
      if (placed === 0) return 0;
      // Cardinal-rotated pages (90/180/270) are remapped to unrotated PDF coords
      // inside applySearchableLayerToPdf. It still throws SearchableLayerError(
      // 'ROTATED_PAGE') for a non-cardinal /Rotate — let that propagate so the
      // caller can show the specific "rotated unsupported" message.
      // The layer is built from `base`; the commit refuses it if an undo or redo moved the source on meanwhile (R5-1).
      const newBytes = await applySearchableLayerToPdf(base, page.sourcePageNum, result.words, scale);
      if (!newBytes) return 0;
      // Reuse the true-edit byte-swap: undoable (ReplaceSourcePdfBytesCmd) + persisted.
      if (await app._applySourcePdfEdit(src, newBytes, page.id, base)) return placed;
      // Not written. A failure has said so itself; a refusal, because the page changed while the layer was built, is silent.
      if (src.bytes !== base || this._pageLeft(model, page)) app.reportError.warn('toast.ocrPageChanged');
      return null;
    }

    const cmds = result.words
      .filter((w) => w.text.trim().length > 0)
      .map((w) => new AddElementCmd(app.elements, ocrWordToTextElement(w, scale, page.id, userRot, toDisplay)));

    if (cmds.length === 0) return 0;
    app.historyManager.execute(new MacroCmd(cmds));
    app.rebuildElementLayer();
    app.autosave();
    return cmds.length;
  }

  /**
   * Recognition takes seconds and its dialog can be closed meanwhile: whether the page it was started on is gone, deleted
   * or with its document. What was read from it is then given to nobody — not to the document opened since.
   */
  private _pageLeft(model: DocumentModel, page: DocumentPage): boolean {
    return this.app.documentModel !== model || !model.pages.includes(page);
  }

  /**
   * Render the current page to a canvas and run recognition. The expensive step
   * shared by {@link run} (which then bakes the result into the document) and
   * {@link recognizeCurrentPage} (which returns it untouched for text/DOCX export).
   * Returns null only when the 2D canvas context is unavailable (run() then yields
   * 0 words, preserving its original behaviour).
   */
  private async _recognize(
    page: DocumentPage,
    src: SourcePdf,
    language: string,
    onProgress?: (p: OcrRunProgress) => void,
  ): Promise<{ result: OcrResult; scale: number; userRot: number; toDisplay: OcrCanvasToDisplay } | null> {
    const scale = OcrHandler.RENDER_SCALE;
    // What the burn reads, taken BEFORE the first await (M2 round 4, R4-2): an undo landing during the render — the
    // redaction's placement undone, a box moved back, the page turned back — used to reach the burn below, which then
    // burned nothing and "Copy text" / "Export to Word" handed back the covered text. The page's rotation and its
    // redactions are copied (one level, prototype kept: the commands replace nested values), the same rule as
    // `ExportService._snapshotNow`. `src.doc` is read here too, before any await.
    const userRotation = page.rotation ?? 0;
    const redactions = this.app.elements
      .filter(el => el.pageId === page.id && el.type === 'redaction')
      .map(el => Object.assign(Object.create(Object.getPrototypeOf(el) as object) as RedactionElement, el));
    const pdfPage = await src.doc.getPage(page.sourcePageNum);
    const viewport = pointViewport(pdfPage, { scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    await pdfPage.render({ canvas, canvasContext: ctx, viewport }).promise;

    // REDACTION LEAK FIX: burn the page's redactions onto the OCR canvas BEFORE recognition. This
    // renders the RAW source page, so without the burn tesseract reads the text under a redaction box
    // and hands it back through "Copy text" / "Export to Word" — defeating the whole point of the tool.
    // Painting rather than filtering recognised words is deliberate: the engine then cannot see the
    // glyphs at all, so there is no partial-overlap word to reason about.
    // A plain `el.x * scale` is WRONG here, which is not obvious: this canvas is rendered at the page's
    // INTRINSIC `/Rotate` with no user rotation (see `ocrWordToTextElement`), while
    // element rects live in display space at `page.rotate + docPage.rotation`. Measured on the naive
    // version: with a user rotation applied the fill lands off-target and, for some combinations,
    // ENTIRELY off-canvas — no burn at all. Rotating a sideways scan upright before OCR-ing it is the
    // normal thing to do, so that is the likely configuration rather than an exotic one.
    // Two proven mappings composed instead: display → unrotated content (`redactionRectToContent`,
    // which handles the user rotation), then content → canvas via the rendering viewport's own
    // `convertToViewportPoint` (which handles `/Rotate` and the scale) — the pattern `exportPipeline`
    // uses for the crop clip. `convertToViewportPoint` takes y-UP user space, hence the `Hu -` flips.
    const unrot = pointViewport(pdfPage, { scale: 1, rotation: 0 });
    const Hu = unrot.height;
    // The CropBox origin must be ADDED back: element coords are relative to the rendered page box, while
    // `convertToViewportPoint` consumes ABSOLUTE user space (its transform bakes in the viewBox centre).
    // On a `/CropBox [20 20 …]` page, omitting this burns 20pt off in both axes and clips the wrong strip,
    // leaving part of the secret legible. The vector path adds the same offset (`pdfElementRenderer`'s
    // `cropOriginX/Y`), which is the precedent this follows.
    const [ox, oy] = [unrot.viewBox[0] as number, unrot.viewBox[1] as number];
    const totalRot = ((((pdfPage.rotate as number) ?? 0) + userRotation) % 360 + 360) % 360;
    const userRot = ((userRotation % 360) + 360) % 360;
    // The exact inverse of the burn mapping below: canvas → absolute user space (the viewport's own
    // `convertToPdfPoint`, which undoes `/Rotate` and the scale) → crop-relative content → display.
    // Called only when there is a user rotation, so the user-0 path never touches it.
    const toDisplay: OcrCanvasToDisplay = (cx, cy) => {
      const [ux, uy] = viewport.convertToPdfPoint(cx, cy) as [number, number];
      return inverseTransformPoint(ux - ox, uy - oy, unrot.width, Hu, totalRot);
    };
    // `el.type`, NOT `instanceof` (the filter above): identity checks fail OPEN across duplicated module instances
    // (this build already warns about a statically+dynamically imported module), and a silently skipped burn is a
    // leak with no error and no visual sign. The sibling filter in `exportService` uses `type` too — one predicate
    // for one safety decision.
    for (const el of redactions) {
      const c = redactionRectToContent(
        el, unrot.width, Hu, totalRot,
      );
      const [ax, ay] = viewport.convertToViewportPoint(ox + c.x, oy + Hu - c.y);
      const [bx, by] = viewport.convertToViewportPoint(ox + c.x + c.width, oy + Hu - (c.y + c.height));
      ctx.fillStyle = el.color ?? '#000000';
      ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
    }

    const paths = ocrAssetPaths(import.meta.env.BASE_URL);
    const result = await recognizePage(canvas, {
      language: resolveLanguage(language),
      onProgress: ({ progress, status }) => onProgress?.({ progress, status }),
      corePath: paths.corePath,
      workerPath: paths.workerPath,
      langPath: paths.langPath,
    });
    return { result, scale, userRot, toDisplay };
  }

  /**
   * Recognize text on the current page and RETURN it WITHOUT modifying the
   * document — the read-only basis for the "copy text" and "export to Word"
   * outputs. Applies the same guards + single-flight gate as {@link run}. Returns ''
   * when there is no current page / rasterizable source / canvas context, and, like
   * {@link run}, null when the page is gone — the user has then been told.
   */
  async recognizeCurrentPage(
    language: string,
    onProgress?: (p: OcrRunProgress) => void,
  ): Promise<string | null> {
    const app = this.app;
    if (this._running) {
      app.reportError.silent(undefined, 'OcrHandler.recognizeCurrentPage: ignored — already running');
      return '';
    }
    const model = app.documentModel;
    const page = model.currentPage;
    if (!page) return '';
    const src = model.sourcePdfs.get(page.sourcePdfId);
    if (!src?.doc || page.sourcePageNum < 1) return '';

    this._running = true;
    try {
      const writing = app.finishTextEdit();
      if (writing) await writing;
      const base = src.bytes;
      const recd = await this._recognize(page, src, language, onProgress);
      if (src.bytes !== base || this._pageLeft(model, page)) { app.reportError.warn('toast.ocrPageChanged'); return null; }
      return recd?.result.text ?? '';
    } finally {
      this._running = false;
    }
  }
}
