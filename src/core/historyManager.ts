import type { Command } from './commands/command';
import { MacroCmd } from './commands/macroCmds';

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

  /** Execute `cmd` as part of the newest step, so one undo reverts both. */
  extendLatest(cmd: Command): void {
    const top = this.latest;
    if (!top) { this.execute(cmd); return; }
    cmd.execute();
    this.undoStack[this.undoStack.length - 1] = new MacroCmd([top, cmd]);
  }

  /** Undo the newest step for good: it leaves no redo. */
  discardLatest(): void {
    if (!this.latest) return;
    const cmd = this.undoStack.pop();
    cmd?.undo();
    cmd?.dispose?.();
    this.onChange(this.undoStack.length > 0, false);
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
