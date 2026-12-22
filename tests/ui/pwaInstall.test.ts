import { describe, expect, it, vi } from 'vitest';
import { createInstaller } from '../../src/ui/pwaInstall';

function win(ua: string, opts: { touch?: number; standalone?: boolean; displayMode?: boolean } = {}): Window {
  const w = new EventTarget() as unknown as Window & { navigator: unknown; matchMedia: unknown };
  Object.assign(w, {
    navigator: { userAgent: ua, maxTouchPoints: opts.touch ?? 0, standalone: opts.standalone },
    matchMedia: () => ({ matches: !!opts.displayMode }),
  });
  return w;
}
function offer(outcome: 'accepted' | 'dismissed'): Event & { prompt: ReturnType<typeof vi.fn> } {
  return Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(() => Promise.resolve()), userChoice: Promise.resolve({ outcome }),
  });
}
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';

describe('createInstaller', () => {
  it('keeps the browser’s offer for our own button, uses it once, and reports the answer', async () => {
    const w = win(ANDROID), installer = createInstaller(w), changed = vi.fn();
    installer.onChange(changed);
    expect(installer.state()).toBe('manual');
    expect(await installer.prompt()).toBe(false);
    const e = offer('dismissed');
    w.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(installer.state()).toBe('ready');
    expect(await installer.prompt()).toBe(true);
    expect(e.prompt).toHaveBeenCalledOnce();
    expect(installer.state()).toBe('manual'); // said no: the offer is spent
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('accepted, or installed from the browser’s own menu: nothing more to offer', async () => {
    const a = win(ANDROID), ia = createInstaller(a);
    a.dispatchEvent(offer('accepted'));
    await ia.prompt();
    expect(ia.state()).toBe('installed');
    const b = win(ANDROID), ib = createInstaller(b);
    b.dispatchEvent(offer('dismissed'));
    b.dispatchEvent(new Event('appinstalled'));
    expect(ib.state()).toBe('installed');
  });

  it('knows the installed app, on Android and on an iPhone', () => {
    expect(createInstaller(win(ANDROID, { displayMode: true })).state()).toBe('installed');
    expect(createInstaller(win(IPHONE, { standalone: true })).state()).toBe('installed');
  });

  it('an iPad says it is a Mac: touch points tell them apart', () => {
    expect(createInstaller(win(IPHONE, { touch: 5 })).state()).toBe('manual-ios');
    expect(createInstaller(win(MAC, { touch: 5 })).state()).toBe('manual-ios');
    expect(createInstaller(win(MAC)).state()).toBe('manual');
  });
});
