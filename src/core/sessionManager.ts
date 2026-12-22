import { ownsSession } from '../infra/sessionLock';
import { clearState, saveState } from '../infra/storage';
import { storedBytes } from '../export/lockedSource';
import type { DocumentModel } from './documentModel';
import type { PDFElement } from '../elements/annotationElement';
import type { InkLayer } from '../infra/inkLayer';
import type { IErrorReporter } from '../contracts/errorReporter';

export interface SessionSnapshot {
  documentModel: DocumentModel;
  elements: PDFElement[];
  inkLayer: InkLayer;
  formValues: Record<string, Record<string, string>>;
  errors: IErrorReporter;
}

/** Debounced autosave — schedules a save 800ms after the last call. */
export class SessionManager {
  private _timer: ReturnType<typeof setTimeout> | null = null;
  /** This session has stored a document: only then is a page-less one a document that was undone away. */
  private _stored = false;
  /** The document whose work was said not to be saved, because another tab saves. */
  private _unsavedTold: DocumentModel | null = null;

  schedule(snapshot: () => SessionSnapshot): void {
    clearTimeout(this._timer ?? undefined);
    this._timer = setTimeout(() => { void this._flush(snapshot); }, 800);
  }

  private async _flush(snapshot: () => SessionSnapshot): Promise<void> {
    let snap = snapshot();
    if (!snap.documentModel.pageCount) {
      // The stored copy still holds the page that was undone, and would be offered on the next start. Never when
      // nothing was stored from here: at start-up that copy is the earlier session the user has yet to answer about.
      if (this._stored) {
        this._stored = false;
        await clearState();
      }
      return;
    }
    if (!(await ownsSession())) {
      if (this._unsavedTold !== snap.documentModel) snap.errors.warn('toast.sessionInOtherTab');
      this._unsavedTold = snap.documentModel;
      return;
    }
    try {
      // Locking a changed source again takes a while: what is stored is the document as it is after that, and nothing when
      // it was closed meanwhile.
      const model = snap.documentModel;
      const stored = new Map<Uint8Array, Uint8Array>();
      for (;;) {
        const missing = [...model.sourcePdfs.values()].filter(s => s.lock && !stored.has(s.bytes));
        if (!missing.length) break;
        for (const s of missing) stored.set(s.bytes, await storedBytes(s));
        snap = snapshot();
        if (snap.documentModel !== model || !model.pageCount) return;
      }
      this._stored = true;
      const sourcePdfs = [...model.sourcePdfs.values()].map(s => ({ id: s.id, name: s.name, bytes: stored.get(s.bytes) ?? s.bytes }));
      await saveState({
        elements: snap.elements.map(el => el.toJSON()),
        pages: [...snap.documentModel.pages],
        watermark: { ...snap.documentModel.watermark },
        bates: { ...snap.documentModel.bates },
        currentPageIndex: snap.documentModel.currentPageIndex,
        sourcePdfs,
        formValues: { ...snap.formValues },
        inkData: snap.inkLayer.toJSON(),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        snap.errors.error('toast.storageFull', err);
      } else {
        snap.errors.silent(err, 'SessionManager autosave');
      }
    }
  }

  destroy(): void {
    clearTimeout(this._timer ?? undefined);
  }
}
