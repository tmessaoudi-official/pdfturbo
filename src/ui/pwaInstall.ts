/**
 * "Install the app" (mobile-editor-layout step 3).
 *
 * Chromium hands the page a `beforeinstallprompt` event it may use ONCE, whenever it decides the app qualifies — often
 * before the app has started, so the listener goes in at module load. iPhones and Firefox have no such event at all:
 * there the only route is the browser's own menu, so the caller shows the steps instead of a dead button.
 */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/**
 * `installed`: running from the home screen, or just installed — offer nothing. `ready`: the browser lent us its install
 * dialog. `manual-ios` / `manual`: installable by hand only.
 */
export type InstallState = 'installed' | 'ready' | 'manual-ios' | 'manual';

export interface Installer {
  state(): InstallState;
  /** Shows the browser's dialog. False when there is none to show: the caller explains the manual steps. */
  prompt(): Promise<boolean>;
  onChange(fn: () => void): void;
}

export function createInstaller(win: Window = window): Installer {
  let event: InstallPromptEvent | null = null;
  let installed = false;
  const listeners = new Set<() => void>();
  const changed = (): void => { for (const fn of listeners) fn(); };

  win.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep it for our own button instead of Chrome's timed banner
    event = e as InstallPromptEvent;
    changed();
  });
  win.addEventListener('appinstalled', () => {
    installed = true;
    event = null;
    changed();
  });

  const standalone = (): boolean =>
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches);

  // iPadOS reports itself as a Mac; a Mac has no touch points.
  const ios = (): boolean => {
    const ua = win.navigator.userAgent;
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && win.navigator.maxTouchPoints > 1);
  };

  return {
    state() {
      if (installed || standalone()) return 'installed';
      if (event) return 'ready';
      return ios() ? 'manual-ios' : 'manual';
    },
    async prompt() {
      const e = event;
      if (!e) return false;
      event = null; // the browser allows one use, whatever the answer
      await e.prompt();
      if ((await e.userChoice).outcome === 'accepted') installed = true;
      changed();
      return true;
    },
    onChange(fn) { listeners.add(fn); },
  };
}
