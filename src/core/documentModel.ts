import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { BatesSettings } from '../export/batesStamp';

export interface SourcePdf {
  id: string;
  doc: PDFDocumentProxy;
  bytes: Uint8Array;
  name: string;
  pageCount: number;
  /** Set when the file was locked: `bytes` is then a copy without the encryption (`export/lockedSource.ts`). */
  lock?: SourceLock;
}

export interface SourceLock {
  /** What opened it; empty for a file with an owner password only. In memory only. */
  password: string;
  /** The file as it was opened. */
  original: Uint8Array;
  /** The copy without the encryption. */
  plain: Uint8Array;
}

/** A PDF as the model takes it. */
export type OpenedPdf = Pick<SourcePdf, 'doc' | 'bytes' | 'lock'>;

/**
 * A user page crop in UNROTATED content space (y-down, top-left, PDF points,
 * relative to the source content/CropBox). Rotation-invariant — applied at export
 * via `page.setCropBox`. Absent = no crop (export stays byte-identical).
 */
export interface PageCrop { x: number; y: number; width: number; height: number }

export interface DocumentPage {
  id: string;
  sourcePdfId: string;
  sourcePageNum: number; // 1-indexed within source PDF; 0 for blank pages
  rotation?: number;     // CCW degrees applied by user (0/90/180/270); defaults to 0
  crop?: PageCrop;       // user crop region; see PageCrop. Persists via toJSON's `pages`.
  blankWidth?: number;   // PDF points; only set when sourcePdfId === 'blank'
  blankHeight?: number;  // PDF points; only set when sourcePdfId === 'blank'
}

export const PAGE_SIZES: Record<string, { width: number; height: number; label: string }> = {
  a4:     { width: 595,  height: 842,  label: 'A4' },
  letter: { width: 612,  height: 792,  label: 'Letter' },
  a3:     { width: 842,  height: 1191, label: 'A3' },
  a5:     { width: 420,  height: 595,  label: 'A5' },
};

export interface WatermarkSettings {
  enabled: boolean;
  text: string;
  opacity: number;
  angle: number;
  color: string;
  fontSize: number;
  density?: number; // 1 (sparse) to 5 (dense), default 3
}

/** `wanted` is `from` with one page moved. The same move in `now`, an order that changed since: behind the page it was put behind. */
export function moveInto(now: string[], from: string[], wanted: string[]): string[] {
  const without = (ids: string[], id: string): string[] => ids.filter(i => i !== id);
  const moved = from.find(id => without(from, id).join() === without(wanted, id).join());
  if (moved === undefined || !now.includes(moved)) return now;
  const order = without(now, moved);
  const behind = wanted.slice(0, wanted.indexOf(moved)).reverse().find(id => order.includes(id));
  order.splice(behind === undefined ? 0 : order.indexOf(behind) + 1, 0, moved);
  return order;
}

export class DocumentModel {
  sourcePdfs: Map<string, SourcePdf> = new Map();
  /**
   * The pdf.js documents of sources garbage-collected from `sourcePdfs` (their last page deleted). An
   * undo can put one back, so it cannot be released here; this keeps it reachable so the model's
   * reset releases it (QUAL-1, panel round 1). The document only — not the source's bytes, which
   * the undo history alone decides to keep. Not persisted.
   */
  private _collected = new Set<PDFDocumentProxy>();
  pages: DocumentPage[] = [];
  currentPageIndex = 0;
  watermark: WatermarkSettings = {
    enabled: false,
    text: 'WATERMARK',
    opacity: 0.25,
    angle: -45,
    color: '#888888',
    fontSize: 60,
  };
  // #61 — Bates / page numbering. Disabled by default so export stays byte-identical.
  bates: BatesSettings = {
    enabled: false,
    mode: 'page',
    prefix: '',
    startNumber: 1,
    digits: 6,
    position: 'br',
    fontSize: 10,
    color: '#555555',
  };

  get currentPage(): DocumentPage | null {
    return this.pages[this.currentPageIndex] ?? null;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  addSourcePdf(doc: PDFDocumentProxy, bytes: Uint8Array, name: string, lock?: SourceLock): SourcePdf {
    const id = `src_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const src: SourcePdf = { id, doc, bytes, name, pageCount: doc.numPages, ...(lock ? { lock } : {}) };
    this.sourcePdfs.set(id, src);
    return src;
  }

  addPagesFrom(sourcePdfId: string, pageNums?: number[]): DocumentPage[] {
    const src = this.sourcePdfs.get(sourcePdfId);
    if (!src) return [];
    const nums = pageNums ?? Array.from({ length: src.pageCount }, (_, i) => i + 1);
    const newPages = nums.map(n => ({
      id: `p_${Date.now()}_${Math.random().toString(36).slice(2)}_${n}`,
      sourcePdfId,
      sourcePageNum: n,
    }));
    this.pages.push(...newPages);
    return newPages;
  }

  addBlankPage(widthPt: number, heightPt: number, atIndex?: number): DocumentPage {
    const page: DocumentPage = {
      id: `p_blank_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      sourcePdfId: 'blank',
      sourcePageNum: 0,
      blankWidth: widthPt,
      blankHeight: heightPt,
    };
    const insertAt = atIndex ?? this.pages.length;
    this.pages.splice(insertAt, 0, page);
    return page;
  }

  deletePage(pageId: string): DocumentPage | null {
    const idx = this.pages.findIndex(p => p.id === pageId);
    if (idx === -1) return null;
    const [removed] = this.pages.splice(idx, 1);
    // The page in view keeps being in view: it moved one place when an earlier one went
    if (idx < this.currentPageIndex) this.currentPageIndex--;
    // Clamp currentPageIndex
    if (this.currentPageIndex >= this.pages.length) {
      this.currentPageIndex = Math.max(0, this.pages.length - 1);
    }
    // GC sourcePdf if no pages reference it anymore
    this._gcSourcePdf(removed.sourcePdfId);
    return removed;
  }

  restorePage(page: DocumentPage, atIndex: number): void {
    // As in deletePage: the page in view stays in view (there is none in an empty document)
    if (this.pages.length && atIndex <= this.currentPageIndex) this.currentPageIndex++;
    // Ensure source is still present (caller must restore it if needed)
    this.pages.splice(atIndex, 0, page);
  }

  reorderPages(newOrder: string[]): void {
    const map = new Map(this.pages.map(p => [p.id, p]));
    // Keep only entries in newOrder that exist in current pages
    const reordered = newOrder.map(id => map.get(id)).filter(Boolean) as DocumentPage[];
    // Ensure all current pages are present in result
    const reorderedIds = new Set(reordered.map(p => p.id));
    const allPresent = this.pages.every(p => reorderedIds.has(p.id));
    if (!allPresent || reordered.length !== this.pages.length) return;
    const currentId = this.currentPage?.id;
    this.pages = reordered;
    if (currentId) {
      const newIdx = this.pages.findIndex(p => p.id === currentId);
      this.currentPageIndex = newIdx >= 0 ? newIdx : 0;
    }
  }

  private _gcSourcePdf(sourcePdfId: string): void {
    const stillUsed = this.pages.some(p => p.sourcePdfId === sourcePdfId);
    if (stillUsed) return;
    const src = this.sourcePdfs.get(sourcePdfId);
    if (src) this._collected.add(src.doc);
    this.sourcePdfs.delete(sourcePdfId);
  }

  /**
   * Every pdf.js document this model has held — the live sources and the garbage-collected ones —
   * once each. What `resetDocumentModel` releases when the model is dropped.
   */
  heldDocuments(): Set<PDFDocumentProxy> {
    const docs = new Set<PDFDocumentProxy>();
    for (const src of this.sourcePdfs.values()) docs.add(src.doc);
    for (const doc of this._collected) docs.add(doc);
    return docs;
  }

  toJSON(): object {
    return {
      pages: this.pages,
      watermark: this.watermark,
      bates: this.bates,
      currentPageIndex: this.currentPageIndex,
    };
  }
}
