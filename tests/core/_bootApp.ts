/**
 * Boots the REAL PDFTurboApp on the real `index.html` markup in jsdom, with pdf.js documents faked (jsdom rasterises
 * nothing). For what a unit test on one service cannot see: listener order, and what the page, the undo stack and the
 * saved session look like after a user action. The test file must mock `pdfjs-dist` — see `appUndoIntegrity.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFTurboApp } from '../../src/core/pdfTurboApp';

export interface FakePage { w: number; h: number; rotate?: number }

export function fakeDoc(pages: FakePage[]): PDFDocumentProxy {
  return {
    numPages: pages.length,
    loadingTask: { destroy: () => Promise.resolve() },
    getPage: (n: number) => {
      const { w, h, rotate = 0 } = pages[n - 1];
      return Promise.resolve({
        rotate, userUnit: 1, view: [0, 0, w, h],
        getViewport: ({ scale = 1, rotation = rotate }: { scale?: number; rotation?: number }) => {
          const swap = rotation % 180 !== 0;
          return { width: (swap ? h : w) * scale, height: (swap ? w : h) * scale, scale, rotation, viewBox: [0, 0, w, h] };
        },
        render: () => ({ promise: Promise.resolve() }),
        getAnnotations: () => Promise.resolve([]),
        getTextContent: () => Promise.resolve({ items: [], styles: {} }),
        streamTextContent: () => ({}),
        getStructTree: () => Promise.resolve(null),
      });
    },
  } as unknown as PDFDocumentProxy;
}

export const settle = (ms = 30): Promise<void> => new Promise(res => { setTimeout(res, ms); });

export async function bootApp(): Promise<PDFTurboApp> {
  const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script').forEach(s => s.remove());
  document.body.innerHTML = parsed.body.innerHTML;
  const app = new PDFTurboApp();
  await settle();
  return app;
}

/** Put a document made of `pages` straight into the app's model, as opening a file does. */
export async function openPages(app: PDFTurboApp, pages: FakePage[]): Promise<string[]> {
  const src = app.documentModel.addSourcePdf(fakeDoc(pages), new Uint8Array([1]), 'a.pdf');
  const added = app.documentModel.addPagesFrom(src.id);
  app.hideEmptyState();
  await app.renderCurrentPage();
  app.rebuildElementLayer();
  return added.map(p => p.id);
}
