import type { SourcePdf } from '../documentModel';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Command } from './command';

export interface SourcePdfSnapshot {
  bytes: Uint8Array;
  doc: PDFDocumentProxy;
}

// Swap a source PDF's bytes + pdfjs doc (true text edit); undo restores the originals.
// Both pdfjs documents stay alive while the command sits on the history stack.
export class ReplaceSourcePdfBytesCmd implements Command {
  constructor(
    private src: SourcePdf,
    private before: SourcePdfSnapshot,
    private after: SourcePdfSnapshot,
    private onUpdate: () => void,
  ) {}

  private _applied = false;

  execute() {
    this.src.bytes = this.after.bytes;
    this.src.doc = this.after.doc;
    this._applied = true;
    this.onUpdate();
  }

  undo() {
    this.src.bytes = this.before.bytes;
    this.src.doc = this.before.doc;
    this._applied = false;
    this.onUpdate();
  }

  // Called by HistoryManager only when this command has permanently left the history stack (overflow eviction,
  // redo-branch invalidation, or clear()). It releases the ONE document that leaves with it:
  //   - applied (evicted, or cleared from the undo stack): `before` — nothing can undo back to it any more;
  //   - undone (dropped from the redo stack): `after` — nothing can redo to it any more.
  // The other one is NOT this command's to release: two edits of one source in a row share a document, the first
  // one's `after` being the second one's `before`. Releasing both on eviction destroyed the document a later undo
  // brings back, and the page never drew again (core-7). Every document is still released once: a run of edits
  // hands its documents on one by one, and `resetDocumentModel` releases the live one.
  //
  // `src.doc` is what the app is rendering: never released here, whatever the bookkeeping above says — a leak is
  // strictly preferable to a use-after-free.
  // Teardown: pdf.js v6 PDFDocumentProxy has NO destroy() method — full release of the document and its worker
  // transport goes through loadingTask.destroy() (a Promise). `_disposed` makes a second dispose() a no-op.
  private _disposed = false;
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    const { doc } = this._applied ? this.before : this.after;
    if (doc === this.src.doc) return;
    const task = doc.loadingTask;
    // best-effort async cleanup; never throw/reject out of dispose()
    if (task && typeof task.destroy === 'function') void task.destroy().catch(() => {});
  }
}
