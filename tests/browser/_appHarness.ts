/**
 * The REAL app in the browser harness: the real `index.html` body and stylesheet, then `new PDFTurboApp()` — which binds
 * its events and offers the saved session, exactly as `main.ts` starts it. For behaviour that lives in the wiring between
 * modules (what a close, an open or a restore leaves behind), where a test of one module with fakes proves nothing.
 *
 * `boot()` again is this harness's "reload": a new app over a fresh body and the same IndexedDB. Listeners the earlier app
 * put on `document` and `window` stay, so do not drive a second boot with the keyboard.
 */
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import '../../src/styles/index.css';
import indexHtml from '../../index.html?raw';
import { PDFTurboApp } from '../../src/core/pdfTurboApp';
import { initI18n } from '../../src/utils/i18n';
import { loadState, type SavedState } from '../../src/infra/storage';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl;

export async function boot(): Promise<PDFTurboApp> {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(indexHtml)?.[1] ?? '';
  document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/gi, '');
  await initI18n();
  return new PDFTurboApp();
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no #${id}`);
  return el as T;
};

export const pdfFile = (bytes: Uint8Array, name: string): File =>
  new File([bytes.slice(0).buffer as ArrayBuffer], name, { type: 'application/pdf' });

/** Wait until `check` stops throwing or returning false. */
export async function until(what: string, check: () => unknown, ms = 15_000): Promise<void> {
  const t0 = performance.now();
  for (;;) {
    if (await check()) return;
    if (performance.now() - t0 > ms) throw new Error(`timed out waiting for: ${what}`);
    await new Promise(r => { setTimeout(r, 20); });
  }
}

/** The saved session once an autosave that satisfies `ok` has landed. */
export async function savedWhen(what: string, ok: (s: SavedState) => boolean): Promise<SavedState> {
  let state: SavedState | null = null;
  await until(what, async () => { state = await loadState(); return state !== null && ok(state); });
  return state as unknown as SavedState;
}
