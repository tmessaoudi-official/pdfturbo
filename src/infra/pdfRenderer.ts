import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { DocumentModel } from '../core/documentModel';
// ?worker&url tells Vite to bundle this entry (polyfills + pdfjs worker) into a hashed
// worker chunk and return its URL — needed to polyfill Math.sumPrecise in the worker scope.
import pdfjsWorkerShimUrl from '../utils/pdf-worker-shim?worker&url';
import { pointViewport } from '../utils/pointViewport';
import { fitGutter } from '../utils/compactViewport';
import { sizePageCanvas } from '../utils/pageCanvas';
import { withPdfjsAssets } from '../utils/pdfjsParams';

// Worker shim polyfills Math.sumPrecise before pdfjs worker code, ensuring correct font
// rendering in browsers without native support (Chrome/Edge <137).
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

export class PDFRenderer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** Legacy compat: first loaded PDF doc (used for computeFitScale and initial state) */
  pdfDoc: PDFDocumentProxy | null = null;
  scale = 1.0;
  private isRendering = false;
  /**
   * The page asked for while another is painting — PDF or blank, the latest wins. It carries its own settlement: its
   * outcome goes to ITS caller, never to the render it queued behind.
   */
  private _pending: { run: () => Promise<void>; resolve: () => void; reject: (err: unknown) => void } | null = null;
  private _model: DocumentModel | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable — browser may be in privacy mode');
    this.ctx = ctx;
  }

  setModel(model: DocumentModel): void {
    this._model = model;
  }

  /**
   * QUAL-1: a document is stale once a model is set and none of its sources holds it — the
   * document was closed or replaced, and `resetDocumentModel` releases it, which cancels whatever
   * was in flight on it. Only then is a failure dropped; with no model (the legacy path) or on a
   * document the model still holds, the failure is real and escapes.
   */
  private _isStale(doc: PDFDocumentProxy): boolean {
    const model = this._model;
    if (!model) return false;
    for (const src of model.sourcePdfs.values()) if (src.doc === doc) return false;
    return true;
  }

  get currentPage(): number {
    return (this._model?.currentPageIndex ?? 0) + 1;
  }

  get pageCount(): number {
    return this._model?.pageCount ?? (this.pdfDoc ? this.pdfDoc.numPages : 0);
  }

  setScale(scale: number): void {
    this.scale = Math.max(0.25, Math.min(3.0, scale));
  }

  computeFitScale(containerWidth: number): Promise<number> {
    const model = this._model;
    if (model?.currentPage) {
      const docPage = model.currentPage;
      if (docPage.sourcePdfId === 'blank' && docPage.blankWidth) {
        return Promise.resolve(Math.max(0.25, (containerWidth - fitGutter()) / docPage.blankWidth));
      }
      const src = model.sourcePdfs.get(docPage.sourcePdfId);
      if (src) {
        return src.doc.getPage(docPage.sourcePageNum).then((page: PDFPageProxy) => {
          const effectiveRotation = (page.rotate + (docPage.rotation ?? 0)) % 360;
          const vp = pointViewport(page, { scale: 1, rotation: effectiveRotation });
          return Math.max(0.25, (containerWidth - fitGutter()) / vp.width);
        });
      }
    }
    // Legacy fallback
    const doc = this.pdfDoc;
    if (!doc) return Promise.resolve(1.0);
    return doc.getPage(1).then((page: PDFPageProxy) => {
      const vp = pointViewport(page, { scale: 1 });
      return Math.max(0.25, (containerWidth - fitGutter()) / vp.width);
    });
  }

  async loadPDF(fileData: ArrayBuffer): Promise<PDFDocumentProxy> {
    const typedArray = new Uint8Array(fileData);
    const doc = await pdfjsLib.getDocument(withPdfjsAssets({ data: typedArray })).promise;
    this.pdfDoc = doc;
    return doc;
  }

  /** Render the page at documentModel.currentPageIndex */
  async renderCurrentPage(): Promise<void> {
    const model = this._model;
    if (!model || !model.currentPage) return;
    const docPage = model.currentPage;
    if (docPage.sourcePdfId === 'blank') {
      await this._renderBlankPage(docPage.blankWidth ?? 595, docPage.blankHeight ?? 842);
      return;
    }
    const src = model.sourcePdfs.get(docPage.sourcePdfId);
    if (!src) return;
    await this._renderPdfPage(src.doc, docPage.sourcePageNum, docPage.rotation ?? 0);
  }

  async renderPageAtIndex(index: number): Promise<void> {
    const model = this._model;
    if (!model) {
      // Fallback for legacy call without model
      if (this.pdfDoc) await this._renderPdfPage(this.pdfDoc, index + 1);
      return;
    }
    const docPage = model.pages[index];
    if (!docPage) return;
    if (docPage.sourcePdfId === 'blank') {
      await this._renderBlankPage(docPage.blankWidth ?? 595, docPage.blankHeight ?? 842);
      return;
    }
    const src = model.sourcePdfs.get(docPage.sourcePdfId);
    if (!src) return;
    await this._renderPdfPage(src.doc, docPage.sourcePageNum, docPage.rotation ?? 0);
  }

  /** Hold a render until the canvas is free. */
  private _queue(run: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Resolve any previously queued Promise before overwriting (BUG-08 fix)
      this._pending?.resolve();
      this._pending = { run, resolve, reject };
    });
  }

  /** Render a specific page from a specific pdf.js document */
  private async _renderPdfPage(doc: PDFDocumentProxy, pageNum: number, userRotation = 0): Promise<void> {
    if (this.isRendering) return this._queue(() => this._renderPdfPage(doc, pageNum, userRotation));
    this.isRendering = true;
    // A failure is held until the queued page has run: rethrowing straight out of the catch skipped
    // the queue below, so the queued render never ran and its promise never settled.
    let failure: { err: unknown } | null = null;
    try {
      const page = await doc.getPage(pageNum);
      const effectiveRotation = (page.rotate + userRotation) % 360;
      const viewport = pointViewport(page, { scale: this.scale, rotation: effectiveRotation });
      const ratio = sizePageCanvas(this.canvas, viewport.width, viewport.height);
      await page.render({
        canvas: this.canvas, viewport,
        ...(ratio === 1 ? {} : { transform: [ratio, 0, 0, ratio, 0, 0] }),
      }).promise;
    } catch (err) {
      // Released mid-render (QUAL-1): nothing to paint, nothing to report.
      if (!this._isStale(doc)) failure = { err };
    } finally {
      this.isRendering = false;  // BUG-05 fix: always release lock
    }
    const next = this._pending;
    if (next) {
      this._pending = null;
      // The queued render's failure is ITS caller's (M2 panel round 2): thrown from here it reached the caller this
      // render queued behind, while the queued caller was told it succeeded.
      try {
        await next.run();
        next.resolve();
      } catch (err) {
        next.reject(err);
      }
    }
    if (failure) throw failure.err;
  }

  /** Generate a thumbnail data URL for a page at a given document index */
  async generateThumbnail(docIndex: number, thumbScale = 0.15): Promise<string> {
    const model = this._model;
    if (!model) return '';
    const docPage = model.pages[docIndex];
    if (!docPage) return '';

    if (docPage.sourcePdfId === 'blank') {
      const w = Math.round((docPage.blankWidth ?? 595) * thumbScale);
      const h = Math.round((docPage.blankHeight ?? 842) * thumbScale);
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#e2e8f0';
      ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
      return canvas.toDataURL('image/jpeg', 0.7);
    }

    const src = model.sourcePdfs.get(docPage.sourcePdfId);
    if (!src) return '';

    try {
      const page = await src.doc.getPage(docPage.sourcePageNum);
      const effectiveRotation = (page.rotate + (docPage.rotation ?? 0)) % 360;
      const vp = pointViewport(page, { scale: thumbScale, rotation: effectiveRotation });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      await page.render({ canvas, viewport: vp }).promise;
      return canvas.toDataURL('image/jpeg', 0.7);
    } catch (err) {
      if (!this._isStale(src.doc)) throw err;
      return ''; // released mid-thumbnail (QUAL-1): the panel shows no image for a closed document
    }
  }

  private _renderBlankPage(widthPt: number, heightPt: number): Promise<void> {
    // pdf.js paints a page in slices: on the canvas of one still painting, the rest of its slices land on this one.
    if (this.isRendering) {
      // Closed while it waited: a PDF page then fails on its released document (`_isStale`); a blank one has none to
      // fail on, and would paint over the canvas the close has cleared.
      const model = this._model;
      return this._queue(() => this._model === model ? this._renderBlankPage(widthPt, heightPt) : Promise.resolve());
    }
    sizePageCanvas(this.canvas, Math.round(widthPt * this.scale), Math.round(heightPt * this.scale));
    const ctx = this.canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height); // canvas pixels: the whole bitmap
    }
    return Promise.resolve();
  }

  getPageInfo(): { current: number; total: number } {
    return {
      current: this.currentPage,
      total: this.pageCount,
    };
  }
}
