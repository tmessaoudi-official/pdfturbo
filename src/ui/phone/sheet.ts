import { trapFocus } from '../../utils/focusTrap';
import { t } from '../../utils/i18n';
import { icon, type IconName } from './icons';

/** Android's Back gesture, where the browser offers it. Not in lib.dom yet. */
interface CloseWatcherLike { onclose: (() => void) | null; destroy(): void }
type CloseWatcherCtor = new () => CloseWatcherLike;

/**
 * Run `onBack` when Android's Back is used, until the returned function is called. Without it Back leaves the page —
 * and an installed app closes. A no-op where the browser has no CloseWatcher (iPhone has no Back button).
 */
export function onSystemBack(onBack: () => void): () => void {
  const Ctor = (window as Window & { CloseWatcher?: CloseWatcherCtor }).CloseWatcher;
  if (!Ctor) return () => {};
  const watcher = new Ctor();
  watcher.onclose = onBack;
  return () => { watcher.onclose = null; watcher.destroy(); };
}

let seq = 0;

/**
 * A panel that slides up from the bottom: the one container every phone menu uses. A real modal dialog — named by its
 * title, focus kept inside, closed by its ✕, a tap outside, Escape or Android's Back.
 */
export class Sheet {
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  private readonly _title: HTMLElement;
  private _release: (() => void) | null = null;
  onClosed: (() => void) | null = null;

  constructor(title: { key: string } | { text: string }, modifier = '') {
    const id = `phoneSheetTitle${++seq}`;
    this.root = document.createElement('div');
    this.root.className = `phone-sheet ${modifier}`.trim();
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', id);

    const panel = document.createElement('div');
    panel.className = 'phone-sheet-panel';
    const head = document.createElement('div');
    head.className = 'phone-sheet-head';
    this._title = document.createElement('h2');
    this._title.id = id;
    if ('key' in title) { this._title.dataset.i18n = title.key; this._title.textContent = t(title.key); }
    else this._title.textContent = title.text;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'phone-icon-btn phone-sheet-close';
    close.dataset.i18nAria = 'phone.close';
    close.setAttribute('aria-label', t('phone.close'));
    close.appendChild(icon('close'));
    close.addEventListener('click', () => this.close());
    head.append(this._title, close);
    this.body = document.createElement('div');
    this.body.className = 'phone-sheet-body';
    panel.append(head, this.body);
    this.root.appendChild(panel);

    this.root.addEventListener('click', (e) => { if (e.target === this.root) this.close(); });
    // Nothing typed in a sheet may reach the app's one-letter shortcuts on `document` (T would start a text box behind it).
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
      e.stopPropagation();
    });
    document.body.appendChild(this.root);
  }

  get isOpen(): boolean { return !this.root.hidden; }

  open(returnFocusTo?: HTMLElement): void {
    if (this.isOpen) return;
    this.root.hidden = false;
    const untrap = trapFocus(this.root, returnFocusTo);
    const unwatch = onSystemBack(() => this.close());
    this._release = () => { unwatch(); untrap(); };
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this._release?.();
    this._release = null;
    this.onClosed?.();
  }

  destroy(): void { this.close(); this.root.remove(); }
}

export interface SheetAction {
  icon: IconName;
  label: string;
  run: () => void;
  disabled?: boolean;
  /** Set apart at the end, in red: it removes something. */
  danger?: boolean;
}

/** One full-width row with an icon and words, at least 48 px high. */
export function actionRow(a: SheetAction): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = a.danger ? 'phone-row phone-row-danger' : 'phone-row';
  btn.disabled = !!a.disabled;
  const label = document.createElement('span');
  label.textContent = a.label;
  btn.append(icon(a.icon), label);
  btn.addEventListener('click', a.run);
  return btn;
}

/** A one-shot sheet of rows that closes, then runs what was picked. */
export function openActionSheet(title: string, actions: SheetAction[], returnFocusTo?: HTMLElement): Sheet {
  const sheet = new Sheet({ text: title }, 'phone-sheet-actions');
  sheet.onClosed = () => sheet.root.remove();
  for (const a of actions) sheet.body.appendChild(actionRow({ ...a, run: () => { sheet.close(); a.run(); } }));
  sheet.open(returnFocusTo);
  return sheet;
}
