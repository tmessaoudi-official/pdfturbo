import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { AppDOMRefs } from '../contracts/appDomRefs';
import type { PDFElement } from '../elements/annotationElement';
import type { DocumentModel, OpenedPdf } from '../core/documentModel';
import type { PDFRenderer } from '../infra/pdfRenderer';
import type { HistoryManager } from '../core/historyManager';
import type { FormFieldOverlay } from '../utils/formFieldOverlay';
import type { TextLayerManager } from '../utils/textLayer';
import type { TextSearchHandler } from '../handlers/textSearchHandler';
import type { InkLayer } from '../infra/inkLayer';
import type { IErrorReporter } from '../contracts/errorReporter';
import type { IProgressManager } from '../contracts/progressManager';
import { ElementFactory } from '../utils/elementFactory';
import { loadState, clearState } from '../infra/storage';
import { trapFocus } from '../utils/focusTrap';
import { openingScale } from '../utils/compactViewport';
import { prewarmViewerVerdict } from '../utils/viewerVerdict';
import { embedPngTolerant, rasterToPngBytes } from '../utils/pngEmbed';
import { drawOrientedImage, jpegOrientation, orientationSwapsSides } from '../utils/jpegOrientation';
import { withPdfjsAssets } from '../utils/pdfjsParams';
import { normalizeBatesSettings } from '../export/batesStamp';
import { unlockedCopy } from '../export/lockedSource';

// Untrusted-PDF input caps — defence-in-depth against OOM/DoS from a malicious
// or pathological file. Deliberately generous: a real document never approaches
// these, only an abusive one does. Tunable in one place.
/** Hard ceiling on the uploaded file size (bytes). 500 MB. */
export const MAX_PDF_BYTES = 500 * 1024 * 1024;
/** Hard ceiling on the page count of an opened document. */
export const MAX_PDF_PAGES = 10_000;

export interface IDocumentLoaderContext {
  // Loading state
  readonly isLoading: boolean;
  setIsLoading(v: boolean): void;
  // Document model lifecycle
  readonly documentModel: DocumentModel;
  /** Drops the model; true when a Lock PDF password went with it. */
  resetDocumentModel(): boolean;
  // Mutable state
  readonly elements: PDFElement[];
  setFormValues(v: Record<string, Record<string, string>>): void;
  setWarnedUnsupportedFields(v: boolean): void;
  setSelectedElement(el: PDFElement | null): void;
  setCurrentFilename(name: string | null): void;
  setClipboard(val: null): void;
  isFitMode: boolean;
  setPendingPasswordResolve(fn: ((pw: string | null) => void) | null): void;
  // Infrastructure refs
  readonly renderer: PDFRenderer;
  readonly historyManager: HistoryManager;
  readonly formFieldOverlay: FormFieldOverlay;
  readonly textLayerManager: TextLayerManager;
  readonly textSearch: TextSearchHandler;
  readonly inkLayer: InkLayer;
  readonly ui: AppDOMRefs;
  readonly reportError: IErrorReporter;
  readonly progress: IProgressManager;
  // Thumbnail panel
  reinitThumbnailPanel(): void;
  clearThumbnailPanel(): void;
  renderThumbnails(): Promise<void>;
  updateActiveThumbnail(): void;
  // Zoom
  setZoom(scale: number): void;
  applyZoom(scale: number): Promise<void>;
  // Coordinated actions
  renderCurrentPage(): Promise<void>;
  syncWatermarkBtn(): void;
  syncBatesBtn(): void;
  enableUI(): void;
  enableFileMenuDocItems(): void;
  disableFileMenuDocItems(): void;
  closeFindBar(): void;
  clearCanvases(): void;
  resetSearchOptions(): void;
  updateCopyPasteBtns(): void;
  autosave(): void;
  updatePageInfo(): void;
  rebuildElementLayer(): void;
}

export class DocumentLoader {
  constructor(private readonly _ctx: IDocumentLoaderContext) {}

  private _askRestoreSession(): Promise<boolean> {
    return new Promise(resolve => {
      const dialog = this._ctx.ui.restoreDialog;
      dialog.style.display = '';
      // #QA-2026-06-23 P3 #2 — a11y: trap Tab inside the dialog, restore focus on close, and
      // let Esc dismiss it (treated as "don't restore", same as the No button). The dialog
      // already declares role=dialog aria-modal in index.html; this adds the missing behavior.
      const prevFocus = document.activeElement as HTMLElement | null;
      const releaseTrap = trapFocus(dialog, prevFocus ?? undefined);
      const onYes = () => { cleanup(); resolve(true); };
      const onNo  = () => { cleanup(); resolve(false); };
      const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onNo(); } };
      const cleanup = () => {
        dialog.style.display = 'none';
        this._ctx.ui.restoreYesBtn.removeEventListener('click', onYes);
        this._ctx.ui.restoreNoBtn.removeEventListener('click', onNo);
        document.removeEventListener('keydown', onKey);
        releaseTrap();
      };
      this._ctx.ui.restoreYesBtn.addEventListener('click', onYes);
      this._ctx.ui.restoreNoBtn.addEventListener('click', onNo);
      document.addEventListener('keydown', onKey);
      this._ctx.ui.restoreYesBtn.focus();
    });
  }

  /**
   * Forget everything that belongs to the document on screen. The ONE list for a close, an open over another document and a
   * failed restore: each used to carry its own, and what one missed — typed form values, ink — stayed in the page and was
   * written into the next saved session. Returns whether a Lock PDF password went with it: the next file is saved without
   * one, so every caller that dropped one says so (`toast.pdfLockRemoved`), as a warning.
   */
  private _discardDocument(): boolean {
    const lockDropped = this._ctx.resetDocumentModel();
    this._ctx.elements.splice(0);
    this._ctx.setFormValues({});
    this._ctx.setWarnedUnsupportedFields(false);
    this._ctx.formFieldOverlay.clear();
    this._ctx.textLayerManager.clear();
    this._ctx.textSearch.clearCache();
    this._ctx.inkLayer.clearAll();
    this._ctx.historyManager.clear();
    this._ctx.setSelectedElement(null);
    return lockDropped;
  }

  /**
   * Open a PDF, asking for its password as many times as it takes; null when the user cancels the question. A locked file
   * comes back as its unlocked copy. The password stays in memory with it and is stored nowhere, so restoring a protected
   * document asks again.
   */
  async openSource(bytes: Uint8Array): Promise<OpenedPdf | null> {
    const opened = await this._openPdf(bytes);
    if (!opened) return null;
    const { doc, password } = opened;
    try {
      const lock = await unlockedCopy(doc, bytes, password);
      if (lock) {
        const plain = await pdfjsLib.getDocument(withPdfjsAssets({ data: lock.plain.slice(0) })).promise;
        void doc.loadingTask.destroy();
        return { doc: plain, bytes: lock.plain, lock };
      }
    } catch (err) {
      // It can still be read here. Said now, not at the first export, when the work is done.
      this._ctx.reportError.silent(err, 'unlockedCopy');
      this._ctx.reportError.warn('toast.pdfStaysLocked');
    }
    prewarmViewerVerdict(bytes); // now, so that the first export awaits a finished verdict
    return { doc, bytes };
  }

  /** pdf.js takes the buffer it is given, so every try gets its own copy. */
  private async _openPdf(bytes: Uint8Array): Promise<{ doc: PDFDocumentProxy; password: string } | null> {
    let password: string | undefined;
    for (;;) {
      try {
        // NOTE (M3 #34): pdf.js v6 removed the `isEvalSupported` option and the
        // eval-based font/PostScript-function compiler it gated — there is no
        // `new Function()`/eval surface left to disable, and the app CSP omits
        // 'unsafe-eval' regardless. So no eval flag is set here by design.
        const loadOpts: Record<string, unknown> = { data: bytes.slice(0) };
        if (password) loadOpts['password'] = password;
        return { doc: await pdfjsLib.getDocument(withPdfjsAssets(loadOpts)).promise, password: password ?? '' };
      } catch (err) {
        // pdfjs throws PasswordException (name: 'PasswordException') for encrypted PDFs
        const isPasswordError = err instanceof Error && (
          err.name === 'PasswordException' ||
          err.message.toLowerCase().includes('password')
        );
        if (!isPasswordError) throw err;
        const typed = await this._promptPassword(password !== undefined);
        if (!typed) return null;
        password = typed;
      }
    }
  }

  async restoreSession(): Promise<void> {
    const state = await loadState();
    if (!state?.pages?.length) return;
    if (this._ctx.isLoading) return;
    const shouldRestore = await this._askRestoreSession();
    if (!shouldRestore) { await clearState(); return; }
    this._ctx.setIsLoading(true);
    const restoreProg = this._ctx.progress.begin('progress.restoringSession');
    try {
      for (const sp of state.sourcePdfs) {
        const spBytes = sp.bytes instanceof Uint8Array ? sp.bytes : new Uint8Array(sp.bytes);
        const opened = await this.openSource(spBytes);
        if (!opened) {
          // No password, no session. The saved one stays in the browser, so a reload offers it again.
          this._discardDocument();
          restoreProg.failed();
          this._ctx.reportError.warn('toast.sessionNeedsPassword');
          return;
        }
        const src = this._ctx.documentModel.addSourcePdf(opened.doc, opened.bytes, sp.name, opened.lock);
        // Override auto-generated id with the saved one
        this._ctx.documentModel.sourcePdfs.delete(src.id);
        src.id = sp.id;
        this._ctx.documentModel.sourcePdfs.set(sp.id, src);
      }
      this._ctx.documentModel.pages = state.pages ?? [];
      this._ctx.documentModel.watermark = state.watermark ?? this._ctx.documentModel.watermark;
      // A stored blob is not trusted: every field is checked and clamped (limits row 28).
      this._ctx.documentModel.bates = normalizeBatesSettings(state.bates, this._ctx.documentModel.bates);
      this._ctx.syncWatermarkBtn();
      this._ctx.syncBatesBtn();
      this._ctx.documentModel.currentPageIndex = Math.max(0, Math.min(
        state.currentPageIndex ?? 0, this._ctx.documentModel.pages.length - 1
      ));
      // Set renderer.pdfDoc to the current page's source
      const currentSrc = this._ctx.documentModel.sourcePdfs.get(
        this._ctx.documentModel.currentPage?.sourcePdfId ?? ''
      );
      if (currentSrc) this._ctx.renderer.pdfDoc = currentSrc.doc;

      const restored = (state.elements ?? [])
        .map(d => ElementFactory.fromJSON(d as Parameters<typeof ElementFactory.fromJSON>[0]))
        .filter(Boolean) as PDFElement[];
      this._ctx.elements.push(...restored);
      ElementFactory.syncIdCounter(this._ctx.elements);
      this._ctx.setFormValues(state.formValues ?? {});
      if (state.inkData) this._ctx.inkLayer.fromJSON(state.inkData);
      this._ctx.setCurrentFilename(state.sourcePdfs[0]?.name ?? null);

      // Compute initial scale
      this._ctx.isFitMode = true;
      const fitScale = await this._ctx.renderer.computeFitScale(this._ctx.ui.container.clientWidth);
      const scale = openingScale(fitScale);
      this._ctx.setZoom(scale);

      // BUG-38: guard against empty pages after restore
      if (!this._ctx.documentModel.pages.length || !this._ctx.documentModel.currentPage) {
        throw new Error('No valid pages in saved session');
      }

      await this._ctx.renderCurrentPage();
      this._ctx.enableUI();
      this._ctx.enableFileMenuDocItems();

      (document.getElementById('emptyState') as HTMLElement).style.display = 'none';
      this._ctx.ui.pageThumbnailContainer.style.display = '';
      await this._ctx.renderThumbnails();
      this._ctx.updatePageInfo();
      this._ctx.rebuildElementLayer();
      this._ctx.reportError.info('toast.sessionRestored');
      restoreProg.done();
    } catch (err) {
      restoreProg.failed();
      // BUG-19: reset to clean state on partial restore failure
      this._ctx.reportError.silent(err, '_restoreSession');
      if (this._discardDocument()) this._ctx.reportError.warn('toast.pdfLockRemoved');
      this._ctx.clearThumbnailPanel();
      this._ctx.reportError.error('toast.sessionRestoreFailed', err);
    } finally {
      this._ctx.setIsLoading(false);
    }
  }

  clearSave(): void { this._close('toast.sessionCleared'); }

  private _promptPassword(isRetry = false): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      const modal = document.getElementById('pdfPasswordModal') as HTMLElement;
      const input = document.getElementById('pdfPasswordInput') as HTMLInputElement;
      const error = document.getElementById('pdfPasswordError') as HTMLElement;
      input.value = '';
      error.style.display = isRetry ? 'block' : 'none';
      modal.style.display = 'flex';
      input.focus();
      // The field keeps no password once the question is answered.
      this._ctx.setPendingPasswordResolve((pw) => { input.value = ''; resolve(pw); });
    });
  }

  openBlankPageModal(): void {
    const modal = document.getElementById('blankPageModal') as HTMLElement;
    if (!modal) return;
    modal.style.display = 'flex';
  }

  closeDocument(): void { this._close('toast.documentClosed'); }

  private _close(doneKey: string): void {
    clearState().catch(() => {});
    const lockDropped = this._discardDocument();
    this._ctx.setClipboard(null);
    this._ctx.updateCopyPasteBtns();
    this._ctx.clearThumbnailPanel();
    this._ctx.closeFindBar();
    this._ctx.resetSearchOptions();
    this._ctx.setCurrentFilename(null);

    this._ctx.clearCanvases();
    // The live watermark and the crop frame are drawn over the page, on nodes of their own.
    document.querySelectorAll('#watermarkOverlay, #cropFrameOverlay').forEach(el => el.remove());

    this._ctx.ui.pageThumbnailContainer.style.display = 'none';
    this._ctx.ui.pageThumbnailContainer.innerHTML = '';

    (document.getElementById('emptyState') as HTMLElement).style.display = 'flex';
    // It stands at the top left corner of the area the page was scrolled in.
    document.querySelector('.canvas-container')?.scrollTo?.(0, 0);
    this._ctx.disableFileMenuDocItems();
    this._ctx.rebuildElementLayer(); // clear annotation DOM nodes after model is reset
    this._ctx.reportError.info(doneKey);
    // Last, so that it is the one read: the empty screen shows the close, nothing else shows that the lock is gone.
    if (lockDropped) this._ctx.reportError.warn('toast.pdfLockRemoved');
  }

  async imagesToPdf(imageFiles: File[]): Promise<{ bytes: Uint8Array; name: string }> {
    const { PDFDocument } = await import('@cantoo/pdf-lib');
    const pdfDoc = await PDFDocument.create();
    for (const file of imageFiles) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const isJpeg = file.type === 'image/jpeg' || file.type === 'image/jpg';
      // PNG goes straight to pdf-lib, falling back to a browser decode when pdf-lib 2.11.0's strict
      // inflate rejects a stream the browser displays fine [WS7 round 10]; any other format is
      // decoded by the browser and re-encoded as PNG. One canvas path serves both.
      const img = isJpeg
        ? await pdfDoc.embedJpg(bytes)
        : file.type === 'image/png'
          ? await embedPngTolerant(pdfDoc, bytes)
          : await pdfDoc.embedPng(await rasterToPngBytes(file));
      // A photo's EXIF orientation is obeyed by browsers and ignored by PDF readers, so it is drawn turned.
      const orientation = isJpeg ? jpegOrientation(bytes) : 1;
      const [width, height] = orientationSwapsSides(orientation) ? [img.height, img.width] : [img.width, img.height];
      const page = pdfDoc.addPage([width, height]);
      drawOrientedImage(page, img, orientation, { x: 0, y: 0, width, height });
    }
    const bytes = await pdfDoc.save();
    const baseName = imageFiles.length === 1
      ? imageFiles[0].name.replace(/\.[^.]+$/, '')
      : 'images';
    return { bytes, name: `${baseName}.pdf` };
  }

  /**
   * Open from the hidden `<input type=file>`.
   *
   * A thin wrapper over {@link loadFiles} since #54b: the native open picker
   * (`showOpenFilePicker`) yields `File` objects with no input element behind them, and duplicating
   * the image/PDF routing, the size cap and the password retry for that second entry point is how a
   * pair of paths drifts apart. The `input.value` reset stays HERE, because it is a property of this
   * entry point only — without it, re-choosing the same file fires no `change` event.
   */
  load(e: Event): Promise<void> {
    const inputEl = e.target as HTMLInputElement;
    const files = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    return this.loadFiles(files);
  }

  /** Open from already-resolved files — the shared body of both entry points. */
  async loadFiles(files: File[]): Promise<void> {
    if (this._ctx.isLoading) return;
    this._ctx.setIsLoading(true);

    // Route image files through image→PDF conversion
    const imageFiles = files.filter(f => f.type.startsWith('image/'));
    const pdfFiles  = files.filter(f => f.type === 'application/pdf');
    let file: File;

    if (imageFiles.length > 0 && pdfFiles.length === 0) {
      const convProg = this._ctx.progress.begin('progress.convertingImages');
      try {
        const { bytes, name } = await this.imagesToPdf(imageFiles);
        file = new File([bytes.buffer as ArrayBuffer], name, { type: 'application/pdf' });
        convProg.done();
      } catch (err) {
        convProg.failed();
        this._ctx.reportError.error('toast.imageConversionFailed', err);
        this._ctx.setIsLoading(false);
        return;
      }
    } else if (pdfFiles.length === 1 && imageFiles.length === 0) {
      file = pdfFiles[0];
    } else {
      this._ctx.reportError.warn('toast.imageMixedError');
      this._ctx.setIsLoading(false);
      return;
    }

    // Untrusted-input cap #1: refuse an over-size file before reading it into memory.
    if (file.size > MAX_PDF_BYTES) {
      this._ctx.reportError.error('toast.fileTooLarge');
      this._ctx.setIsLoading(false);
      return;
    }

    const loadProg = this._ctx.progress.begin('progress.loadingDocument');
    try {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const opened = await this.openSource(rawBytes);
      if (!opened) { loadProg.failed(); this._ctx.setIsLoading(false); return; } // the user cancelled the password question
      const { doc } = opened;

      // Untrusted-input cap #2: refuse a document claiming a pathological page
      // count before allocating per-page model/thumbnail state. Release the worker.
      if (doc.numPages > MAX_PDF_PAGES) {
        (doc as { loadingTask?: { destroy?: () => void } }).loadingTask?.destroy?.();
        loadProg.failed();
        this._ctx.reportError.error('toast.tooManyPages');
        this._ctx.setIsLoading(false);
        return;
      }

      // Reset state for new document
      if (this._discardDocument()) this._ctx.reportError.warn('toast.pdfLockRemoved');
      this._ctx.setCurrentFilename(file.name);

      // Re-init thumbnail panel with new model
      this._ctx.ui.pageThumbnailContainer.innerHTML = '';
      this._ctx.reinitThumbnailPanel();

      const src = this._ctx.documentModel.addSourcePdf(doc, opened.bytes, file.name, opened.lock);
      this._ctx.documentModel.addPagesFrom(src.id);
      this._ctx.renderer.pdfDoc = doc;

      (document.getElementById('emptyState') as HTMLElement).style.display = 'none';
      this._ctx.isFitMode = true;
      const fitScale = await this._ctx.renderer.computeFitScale(this._ctx.ui.container.clientWidth);
      await this._ctx.applyZoom(openingScale(fitScale));
      this._ctx.enableUI();
      this._ctx.enableFileMenuDocItems();
      this._ctx.ui.pageThumbnailContainer.style.display = '';
      await this._ctx.renderThumbnails();
      this._ctx.updatePageInfo();
      this._ctx.rebuildElementLayer();
      this._ctx.autosave();
      loadProg.done();
    } catch (err) {
      loadProg.failed();
      this._ctx.reportError.error('toast.pdfLoadFailed', err);
    } finally {
      this._ctx.setIsLoading(false);
    }
  }
}
