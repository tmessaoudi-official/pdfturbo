import { TextElement } from '../elements/textElement';
import type { PDFElement } from '../elements/annotationElement';
import { AddElementCmd, RemoveElementCmd, TextEditCmd, type HistoryManager } from './historyManager';

export interface ICleanupContext {
  readonly elements: PDFElement[];
  readonly historyManager: HistoryManager;
  rebuildElementLayer(): void;
  autosave(): void;
}

export class CleanupService {
  constructor(private readonly _ctx: ICleanupContext) {}

  /**
   * Remove the text boxes left empty. Always through the history: a box taken out behind its back left every earlier
   * step naming an element that was gone, so a box emptied by mistake could never be undone back.
   */
  cleanEmptyTextElements(): void {
    const focused = document.activeElement;
    const empty = this._ctx.elements.filter(e => {
      if (!(e.type === 'text' && !(e as TextElement).text)) return false;
      const input = document.querySelector(`[data-id="${e.id}"] input, [data-id="${e.id}"] textarea`);
      return input !== null && input !== focused;
    });
    if (!empty.length) return;
    const history = this._ctx.historyManager;
    history.settlePendingEdits(); // the edit that emptied the box may still be waiting for its idle
    // A box empty because its typing was undone: a redo fills it again, and a new step here would drop that redo.
    // It goes at the first cleanup after the user has moved on.
    if (history.canRedo()) return;
    for (const el of empty) {
      const latest = history.latest;
      const remove = new RemoveElementCmd(this._ctx.elements, el);
      if (latest instanceof AddElementCmd && latest.el.id === el.id) history.discardLatest(); // never typed into
      else if (latest instanceof TextEditCmd && latest.elementId === el.id) history.extendLatest(remove);
      else history.execute(remove);
    }
    this._ctx.rebuildElementLayer();
    this._ctx.autosave();
  }
}
