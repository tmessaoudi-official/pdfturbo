import { PDFElement, type ElementJSON } from '../elements/annotationElement';
import { ElementFactory } from '../utils/elementFactory';
import {
  HistoryManager, AddElementCmd, RemoveElementCmd, ClearAllCmd,
  MacroCmd, ClearInkCmd, type ElementTransformSnapshot,
} from './historyManager';
import type { InkLayer } from '../infra/inkLayer';
import type { DocumentModel } from './documentModel';
import type { IErrorReporter } from '../contracts/errorReporter';

/** How far a pasted element sits from the one it copies, in points. */
const PASTE_OFFSET = 10;

export interface IAnnotationContext {
  readonly elements: PDFElement[];
  readonly historyManager: HistoryManager;
  readonly inkLayer: InkLayer;
  selectedElement: PDFElement | null;
  readonly reportError: IErrorReporter;
  clipboard: ElementJSON | null;
  readonly documentModel: DocumentModel;
  autosave(): void;
  rebuildElementLayer(): void;
  renderInkLayer(): void;
  updateFormattingToolbar(): void;
  updateCopyPasteBtns(): void;
  selectElement(el: PDFElement | null): void;
}

export class AnnotationService {
  constructor(private readonly _ctx: IAnnotationContext) {}

  clearAll(): void {
    const ctx = this._ctx;
    const hasVector = ctx.elements.length > 0;
    const hasInk    = ctx.inkLayer.hasAnyContent();
    if (!hasVector && !hasInk) { ctx.reportError.warn('toast.noAnnotationsToClear'); return; }
    const cmds = [];
    if (hasVector) cmds.push(new ClearAllCmd(ctx.elements));
    if (hasInk)    cmds.push(new ClearInkCmd(ctx.inkLayer, () => ctx.renderInkLayer()));
    ctx.historyManager.execute(cmds.length === 1 ? cmds[0] : new MacroCmd(cmds));
    ctx.selectedElement = null;
    ctx.updateFormattingToolbar();
    ctx.autosave();
    ctx.rebuildElementLayer();
    ctx.reportError.info('toast.annotationsCleared');
  }

  removeElement(id: number): void {
    const ctx = this._ctx;
    const el = ctx.elements.find(e => e.id === id);
    if (!el) return;
    ctx.historyManager.execute(new RemoveElementCmd(ctx.elements, el));
    if (ctx.selectedElement?.id === id) {
      ctx.selectedElement = null;
      ctx.updateFormattingToolbar();
    }
    ctx.rebuildElementLayer();
    ctx.autosave();
  }

  copySelectedElement(): void {
    const ctx = this._ctx;
    if (!ctx.selectedElement) return;
    ctx.clipboard = ctx.selectedElement.toJSON() as ElementJSON;
    ctx.updateCopyPasteBtns();
    ctx.reportError.info('toast.copied');
  }

  pasteElement(): void {
    const ctx = this._ctx;
    if (!ctx.clipboard || !ctx.documentModel.currentPage) return;
    const clone = ElementFactory.fromJSON({ ...ctx.clipboard } as Record<string, unknown>);
    if (!clone) return;
    clone.id = PDFElement._nextId++;
    clone.x += PASTE_OFFSET;
    clone.y += PASTE_OFFSET;
    // An arrow and a freehand are drawn from their own points, not from x/y — shift them as a move does. New point
    // objects: the clipboard's are the copied element's own.
    const shape: ElementTransformSnapshot = clone;
    if (shape.x1 !== undefined) shape.x1 += PASTE_OFFSET;
    if (shape.y1 !== undefined) shape.y1 += PASTE_OFFSET;
    if (shape.x2 !== undefined) shape.x2 += PASTE_OFFSET;
    if (shape.y2 !== undefined) shape.y2 += PASTE_OFFSET;
    if (shape.points) shape.points = shape.points.map(p => ({ x: p.x + PASTE_OFFSET, y: p.y + PASTE_OFFSET }));
    clone.pageId = ctx.documentModel.currentPage.id;
    ctx.historyManager.execute(new AddElementCmd(ctx.elements, clone));
    ctx.selectElement(clone);
    ctx.autosave();
    ctx.reportError.info('toast.pastedUndo');
  }
}
