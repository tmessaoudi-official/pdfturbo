import type { Command } from './commands/command';
import { AddElementCmd, type RemoveElementCmd } from './commands/elementCmds';
import { MacroCmd } from './commands/macroCmds';
import { MoveResizeCmd, RotateElementCmd, TextEditCmd } from './commands/moveCmds';

// Re-export everything so existing importers keep working unchanged
export type { Command } from './commands/command';
export * from './commands/elementCmds';
export * from './commands/moveCmds';
export * from './commands/pageCmds';
export * from './commands/inkCmds';
export * from './commands/sourcePdfCmds';
export * from './commands/macroCmds';
export * from './commands/formCmds';

export class HistoryManager {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private _settlePending: (() => void) | null = null;

  constructor(
    private maxSize: number,
    private onChange: (canUndo: boolean, canRedo: boolean) => void
  ) {}

  /**
   * Typing and form fills reach the history only after an idle. `settle` records what is still waiting; it runs before
   * any other command is stacked, so the steps keep the order the user made them in — a box typed into and deleted
   * within the idle otherwise lost the edit, and with it the text the box had before.
   */
  setPendingEdits(settle: () => void): void { this._settlePending = settle; }
  settlePendingEdits(): void { this._settlePending?.(); }

  execute(cmd: Command): void {
    this.settlePendingEdits();
    cmd.execute();
    this._push(cmd);
  }

  record(cmd: Command): void {
    this.settlePendingEdits();
    this._push(cmd);
  }

  /** The newest step, or null when there is none or when something undone is still waiting to be redone. */
  get latest(): Command | null {
    return this.redoStack.length ? null : this.undoStack[this.undoStack.length - 1] ?? null;
  }

  /** The two newest steps are one from here on: one gesture that two tools recorded. */
  joinNewestTwo(): void {
    if (this.undoStack.length >= 2) this.undoStack.push(new MacroCmd(this.undoStack.splice(-2)));
  }

  /**
   * Take a text box left empty off the page, without a step of its own: nobody asked for one, and undoing it would only
   * bring the empty box back.
   *  - Never typed into: the steps that made it (placed, formatted) leave the undo stack with it.
   *  - Otherwise its removal joins the newest step, so one undo reverts both and the text before it is one more away.
   *  - A step waiting to be redone was undone with the box on the page: it puts the box back first.
   */
  removeEmptyBox(remove: RemoveElementCmd): void {
    remove.execute();
    const kept = this._stepsWithoutUntyped(remove.el.id);
    const top = this.undoStack.length - 1;
    if (kept) this.undoStack = kept;
    else if (top >= 0) this.undoStack[top] = new MacroCmd([this.undoStack[top], remove]);
    const next = this.redoStack.length - 1;
    if (next >= 0) {
      const putBack: Command = { execute: () => { remove.undo(); }, undo: () => { remove.execute(); } };
      this.redoStack[next] = new MacroCmd([putBack, this.redoStack[next]]);
    }
    this.onChange(this.canUndo(), this.canRedo());
  }

  /**
   * The undo stack without the steps of a box that was never typed into; null when it was, or when a later step is of a
   * kind that may hold positions in the element list (a removal, a page delete): those count the box.
   */
  private _stepsWithoutUntyped(id: number): Command[] | null {
    const added = this.undoStack.findIndex(c => c instanceof AddElementCmd && c.el.id === id);
    if (added === -1) return null;
    const later: Command[] = [];
    for (const cmd of this.undoStack.slice(added + 1)) {
      if (cmd instanceof TextEditCmd) {
        if (cmd.elementId === id) return null;
      } else if (cmd instanceof MoveResizeCmd || cmd instanceof RotateElementCmd) {
        if (cmd.el.id === id) continue;
      } else if (!(cmd instanceof AddElementCmd)) return null;
      later.push(cmd);
    }
    return [...this.undoStack.slice(0, added), ...later];
  }

  private _push(cmd: Command): void {
    this.undoStack.push(cmd);
    // Overflow: the oldest command falls off the undo branch and is unreachable forever.
    if (this.undoStack.length > this.maxSize) {
      const evicted = this.undoStack.shift();
      evicted?.dispose?.();
    }
    // A fresh push invalidates the redo branch: those commands can never be reached again.
    for (const stale of this.redoStack) stale.dispose?.();
    this.redoStack = [];
    this.onChange(true, false);
  }

  undo(): boolean {
    if (!this.undoStack.length) return false;
    const cmd = this.undoStack.pop();
    if (!cmd) return false;
    cmd.undo();
    this.redoStack.push(cmd);
    this.onChange(this.undoStack.length > 0, true);
    return true;
  }

  redo(): boolean {
    if (!this.redoStack.length) return false;
    const cmd = this.redoStack.pop();
    if (!cmd) return false;
    cmd.execute();
    this.undoStack.push(cmd);
    this.onChange(true, this.redoStack.length > 0);
    return true;
  }

  canUndo(): boolean { return this.undoStack.length > 0; }
  canRedo(): boolean { return this.redoStack.length > 0; }

  clear(): void {
    this.settlePendingEdits(); // an edit still waiting belongs to the history being dropped, not to the next one
    // Every command on both stacks is being discarded for good — release their resources.
    for (const cmd of this.undoStack) cmd.dispose?.();
    for (const cmd of this.redoStack) cmd.dispose?.();
    this.undoStack = [];
    this.redoStack = [];
    this.onChange(false, false);
  }
}
