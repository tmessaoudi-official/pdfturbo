export type ToastSeverity = 'info' | 'warn' | 'error';

interface ToastEntry {
  msg: string;
  severity: ToastSeverity;
  duration: number;
}

const RANK: Record<ToastSeverity, number> = { info: 0, warn: 1, error: 2 };

export interface IToastQueue {
  enqueue(msg: string, severity: ToastSeverity, duration: number): void;
  clear(): void;
}

export class ToastQueue implements IToastQueue {
  private _el: HTMLElement;
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _queue: ToastEntry[] = [];
  private _current: ToastEntry | null = null;

  constructor(el: HTMLElement) {
    this._el = el;
    // Announce toasts to assistive tech (WCAG 4.1.3). role=status implies an
    // aria-live=polite region; we set both explicitly plus aria-atomic so the
    // whole message is re-read on each change rather than only the diff.
    this._el.setAttribute('role', 'status');
    this._el.setAttribute('aria-live', 'polite');
    this._el.setAttribute('aria-atomic', 'true');
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', () => this._reposition());
      window.visualViewport.addEventListener('scroll', () => this._reposition());
    }
  }

  enqueue(msg: string, severity: ToastSeverity, duration: number): void {
    const entry: ToastEntry = { msg, severity, duration };
    const current = this._timer === null ? null : this._current;
    // A toast replaces the one showing, except an ERROR, which waits its turn, and one that would wipe something more
    // serious before it was read: an export warns while it builds the file and says "downloaded" a moment later.
    if (!current || !(severity === 'error' || RANK[severity] < RANK[current.severity]
      || (severity === 'warn' && current.severity === 'warn' && msg !== current.msg))) {
      this._showEntry(entry);
      return;
    }
    // Only the latest INFO is worth waiting for, and a warning already waiting is not said twice.
    if (severity === 'info') this._queue = this._queue.filter(e => e.severity !== 'info');
    else if (severity === 'warn' && this._queue.some(e => e.severity === 'warn' && e.msg === msg)) return;
    this._queue.push(entry);
  }

  clear(): void {
    clearTimeout(this._timer ?? undefined);
    this._timer = null;
    this._current = null;
    this._queue = [];
    this._el.classList.remove('show', 'toast--info', 'toast--warn', 'toast--error');
    this._el.textContent = '';
  }

  private _showEntry(entry: ToastEntry): void {
    clearTimeout(this._timer ?? undefined);
    this._current = entry;
    this._el.classList.remove('toast--info', 'toast--warn', 'toast--error');
    this._el.classList.add(`toast--${entry.severity}`, 'show');
    this._el.textContent = entry.msg;
    this._reposition();
    this._timer = setTimeout(() => {
      this._el.classList.remove('show');
      this._el.textContent = '';
      this._timer = null;
      // Show the next waiting toast if any
      if (this._queue.length) this._dequeue();
    }, entry.duration);
  }

  private _dequeue(): void {
    const next = this._queue.shift();
    if (next) this._showEntry(next);
  }

  private _reposition(): void {
    const vv = window.visualViewport;
    if (!vv || window.innerWidth >= 768) return;
    // On mobile with keyboard raised, keep toast visible in the visual viewport
    const offsetTop = window.innerHeight - vv.height - vv.offsetTop;
    if (offsetTop > 8) {
      this._el.style.top = `${vv.offsetTop + 16}px`;
    } else {
      this._el.style.top = '';
    }
  }
}
