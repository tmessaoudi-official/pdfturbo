import type { PDFElement } from '../elements/annotationElement';

export interface IPageNavigationContext {
  /** Show the start screen when no page is left (an undone first page), the document when there is one again. */
  syncEmptyState(): void;
  /** Phone layout: fit the page shown now, whose shape a rotation or a delete may have changed. Undefined: nothing to do. */
  refitAfterPageChange(): Promise<void> | undefined;
  renderCurrentPage(): Promise<void>;
  renderThumbnails(): Promise<void>;
  updateActiveThumbnail(): void;
  selectElement(el: PDFElement | null): void;
  updatePageInfo(): void;
  rebuildElementLayer(): void;
  autosave(): void;
}

export class PageNavigationController {
  private _pageUpdatePending = false;
  private _rerunRequested = false;

  constructor(private readonly _ctx: IPageNavigationContext) {}

  async onPageStructureChange(): Promise<void> {
    // Trailing-edge coalesce: a request that arrives while an update is in
    // flight is not dropped (which left thumbnails/page-info stale after the
    // LAST of several rapid structure changes); it schedules exactly one re-run
    // after the current pass. Any number of concurrent requests collapse into
    // that single re-run.
    if (this._pageUpdatePending) { this._rerunRequested = true; return; }
    this._pageUpdatePending = true;
    try {
      do {
        this._rerunRequested = false;
        this._ctx.syncEmptyState();
        const refit = this._ctx.refitAfterPageChange();
        if (refit) await refit; // no extra tick on the desktop, where this never refits
        await this._ctx.renderCurrentPage();
        await this._ctx.renderThumbnails();
        this._ctx.updateActiveThumbnail();
        this._ctx.selectElement(null);
        this._ctx.updatePageInfo();
        this._ctx.rebuildElementLayer();
        this._ctx.autosave();
      } while (this._rerunRequested);
    } finally {
      this._pageUpdatePending = false;
      this._rerunRequested = false;
    }
  }
}
