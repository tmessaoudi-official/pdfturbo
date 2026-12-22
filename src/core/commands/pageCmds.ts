import type { PDFElement } from '../../elements/annotationElement';
import { contentRectToDisplay } from '../../utils/geometry';
import type { DocumentModel, DocumentPage, SourcePdf, PageCrop } from '../documentModel';
import { BulkDeleteCmd } from './elementCmds';
import type { Command } from './command';

// Snapshot before/after page order for reorder undo
export class ReorderPagesCmd implements Command {
  constructor(
    private model: DocumentModel,
    private before: string[],
    private after: string[],
    private onUpdate: () => void,
  ) {}
  execute() { this.model.reorderPages(this.after); this.onUpdate(); }
  undo()    { this.model.reorderPages(this.before); this.onUpdate(); }
}

// Delete a page along with its elements; undo restores both
export class DeletePageCmd implements Command {
  private removedPage: DocumentPage | null = null;
  private removedPageIndex = 0;
  private wasInView = false;
  private removeElements: BulkDeleteCmd | null = null;

  constructor(
    private model: DocumentModel,
    private elements: PDFElement[],
    private pageId: string,
    private onUpdate: () => void,
    // If the source PDF is GC'd when all its pages are deleted, preserve it for undo
    private sourcePdfSnapshot?: SourcePdf,
  ) {}

  execute() {
    this.removedPageIndex = this.model.pages.findIndex(p => p.id === this.pageId);
    this.wasInView = this.removedPageIndex === this.model.currentPageIndex;
    // Back at their own places on undo, not at the end: the list order is the paint order, and the index an earlier
    // RemoveElementCmd stored is only right in the list as it was.
    this.removeElements = new BulkDeleteCmd(this.elements, this.elements.filter(e => e.pageId === this.pageId));
    this.removeElements.execute();
    this.removedPage = this.model.deletePage(this.pageId);
    this.onUpdate();
  }

  undo() {
    if (!this.removedPage) return;
    // Re-add source PDF if it was GC'd
    if (this.sourcePdfSnapshot && !this.model.sourcePdfs.has(this.sourcePdfSnapshot.id)) {
      this.model.sourcePdfs.set(this.sourcePdfSnapshot.id, this.sourcePdfSnapshot);
    }
    this.model.restorePage(this.removedPage, this.removedPageIndex);
    if (this.wasInView) this.model.currentPageIndex = this.removedPageIndex;
    this.removeElements?.undo();
    this.onUpdate();
  }
}

// Add pages from a source PDF (undo removes them and GCs source if unused)
export class AddPagesCmd implements Command {
  private addedPages: DocumentPage[] = [];
  private addedAt = 0;
  private src: SourcePdf | undefined;

  constructor(
    private model: DocumentModel,
    private sourcePdfId: string,
    private pageNums: number[] | undefined,
    private onUpdate: () => void,
  ) {}

  execute() {
    if (!this.addedPages.length) {
      this.src = this.model.sourcePdfs.get(this.sourcePdfId);
      this.addedAt = this.model.pages.length; // addPagesFrom appends
      this.addedPages = this.model.addPagesFrom(this.sourcePdfId, this.pageNums);
    } else {
      // Redo. The undo deleted these pages, and the last of them garbage-collected the source: put the source back
      // and restore the SAME pages (a later command on the redo stack may name them) where they were. Before this,
      // `addPagesFrom` found no source and the redo silently added nothing (M2 panel round 2).
      if (this.src && !this.model.sourcePdfs.has(this.src.id)) this.model.sourcePdfs.set(this.src.id, this.src);
      this.addedPages.forEach((p, i) => this.model.restorePage(p, this.addedAt + i));
    }
    this.onUpdate();
  }

  undo() {
    this.addedPages.forEach(p => this.model.deletePage(p.id));
    this.onUpdate();
  }
}

// Rotate a page by delta degrees, clockwise when positive (a PDF rotation); undo restores prior rotation exactly
export class RotatePageCmd implements Command {
  private prevRotation = 0;

  constructor(
    private model: DocumentModel,
    private pageId: string,
    private delta: number,
    private onUpdate: () => void,
  ) {}

  execute() {
    const page = this.model.pages.find(p => p.id === this.pageId);
    if (!page) return;
    this.prevRotation = page.rotation ?? 0;
    page.rotation = ((this.prevRotation + this.delta) % 360 + 360) % 360;
    this.onUpdate();
  }

  undo() {
    const page = this.model.pages.find(p => p.id === this.pageId);
    if (!page) return;
    page.rotation = this.prevRotation;
    this.onUpdate();
  }
}

// Turn a blank page by swapping its sides. It has no source content to turn, and the editor, the thumbnails and every
// export read its size alone, so a `rotation` on it would be drawn by none of them. Its crop is stored in the page's
// own (here: the turned) space, so it turns with it.
export class RotateBlankPageCmd implements Command {
  private prev: Pick<DocumentPage, 'blankWidth' | 'blankHeight' | 'crop'> | null = null;

  constructor(
    private model: DocumentModel,
    private pageId: string,
    private W: number,
    private H: number,
    private delta: number,
    private onUpdate: () => void,
  ) {}

  execute() {
    const page = this.model.pages.find(p => p.id === this.pageId);
    if (!page) return;
    this.prev = { blankWidth: page.blankWidth, blankHeight: page.blankHeight, crop: page.crop };
    const turn = (this.delta % 360 + 360) % 360;
    const swap = turn % 180 === 90;
    page.blankWidth = swap ? this.H : this.W;
    page.blankHeight = swap ? this.W : this.H;
    if (page.crop) {
      const { x, y, width, height } = contentRectToDisplay(page.crop, this.W, this.H, turn);
      page.crop = { x, y, width, height };
    }
    this.onUpdate();
  }

  undo() {
    const page = this.model.pages.find(p => p.id === this.pageId);
    if (!page || !this.prev) return;
    page.blankWidth = this.prev.blankWidth;
    page.blankHeight = this.prev.blankHeight;
    if (this.prev.crop) page.crop = this.prev.crop;
    this.onUpdate();
  }
}

// Insert a blank page at a given index; undo removes it and restores the prior current index.
// `page` is populated by execute() so the caller can drive UI updates against the new page.
// A redo puts back the SAME page object at the same index (as AddPagesCmd's redo does): a later command on the redo
// stack — an annotation placed on the inserted page — names its id, and a fresh page would orphan it (M2R3-3).
export class InsertBlankPageCmd implements Command {
  page!: DocumentPage;
  private _prevIndex = 0;
  private _insertedAt = 0;

  constructor(
    private model: DocumentModel,
    private w: number,
    private h: number,
    private atIndex: number,
    private onUpdate: () => void,
  ) {}

  execute() {
    this._prevIndex = this.model.currentPageIndex;
    if (this.page) {
      this.model.restorePage(this.page, this._insertedAt);
    } else {
      this.page = this.model.addBlankPage(this.w, this.h, this.atIndex);
      this._insertedAt = this.model.pages.indexOf(this.page);
    }
    this.model.currentPageIndex = this.model.pages.indexOf(this.page);
    this.onUpdate();
  }

  undo() {
    this.model.deletePage(this.page.id);
    const len = this.model.pages.length;
    this.model.currentPageIndex = len === 0 ? 0 : Math.max(0, Math.min(this._prevIndex, len - 1));
    this.onUpdate();
  }
}

// Set (or clear, when newCrop is null) a page's user crop. Undo restores the prior
// crop exactly (including "no crop"). Mirrors RotatePageCmd — the crop rides on the
// page object, so it moves/persists with the page automatically.
export class SetPageCropCmd implements Command {
  private prevCrop: PageCrop | undefined;
  private _captured = false;

  constructor(
    private model: DocumentModel,
    private pageId: string,
    private newCrop: PageCrop | null,
    private onUpdate: () => void,
  ) {}

  execute() {
    const page = this.model.pages.find(p => p.id === this.pageId);
    if (!page) return;
    this.prevCrop = page.crop;
    this._captured = true;
    if (this.newCrop) page.crop = { ...this.newCrop };
    else delete page.crop;
    this.onUpdate();
  }

  undo() {
    const page = this.model.pages.find(p => p.id === this.pageId);
    if (!page || !this._captured) return;
    if (this.prevCrop) page.crop = { ...this.prevCrop };
    else delete page.crop;
    this.onUpdate();
  }
}
