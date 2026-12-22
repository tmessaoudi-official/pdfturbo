/**
 * "Rotate left" turns the page counter-clockwise AS SEEN, "rotate right" clockwise, on every surface that offers it:
 * the ↺ ↻ buttons on a desktop thumbnail, the ⋮ menu, and the phone's page sheet.
 *
 * The buttons were swapped on all three, and the jsdom suite was green on it because it pinned the callback's sign
 * (90 / -90), which says nothing about a direction: a positive PDF rotation is CLOCKWISE. So nothing here looks at the
 * sign. The real panel drives the real PageService, then the page's own top-left corner is followed twice: through the
 * pdf.js viewport the editor renders with, and as red pixels on the rendered canvas.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb } from '@cantoo/pdf-lib';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PageThumbnailPanel } from '../../src/ui/pageThumbnailPanel';
import { PageService, type IPageContext } from '../../src/core/pageService';
import { DocumentModel } from '../../src/core/documentModel';
import { HistoryManager } from '../../src/core/historyManager';
import { InkLayer } from '../../src/infra/inkLayer';
import { PDFRenderer } from '../../src/infra/pdfRenderer';
import { pointViewport } from '../../src/utils/pointViewport';
import { setPhoneUi } from '../../src/utils/compactViewport';
import { initI18n, t } from '../../src/utils/i18n';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl;

const W = 200, H = 300;
type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

let bytes: Uint8Array;
let container: HTMLElement;
let model: DocumentModel;
let renderer: PDFRenderer;
let panel: PageThumbnailPanel;
let rotated: Promise<void>;

beforeAll(async () => {
  await initI18n();
  const doc = await PDFDocument.create();
  // Red in the corner a reader calls top-left (PDF space is y-up).
  doc.addPage([W, H]).drawRectangle({ x: 0, y: H - 40, width: 40, height: 40, color: rgb(1, 0, 0) });
  bytes = await doc.save();
});

beforeEach(async () => {
  container = document.createElement('div');
  const canvas = document.createElement('canvas');
  document.body.append(container, canvas);
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  model = new DocumentModel();
  model.addPagesFrom(model.addSourcePdf(doc, bytes, 'a.pdf').id);
  renderer = new PDFRenderer(canvas);
  renderer.setModel(model);
  const service = new PageService({
    documentModel: model, elements: [], inkLayer: new InkLayer(), historyManager: new HistoryManager(50, () => {}),
    invalidateThumbnail: () => {}, onPageStructureChange: () => Promise.resolve(),
  } as unknown as IPageContext);
  const none = (): void => {};
  panel = new PageThumbnailPanel({
    container, renderer, model,
    onNavigate: none, onDelete: none, onReorder: none, onAddPdf: none, onDownload: none, onDownloadImage: none,
    onRotate: (id, delta) => { rotated = service.rotatePage(id, delta); },
  });
  await panel.render();
});

afterEach(() => { setPhoneUi(false); document.body.innerHTML = ''; });

const corner = (x: number, y: number, w: number, h: number): Corner =>
  `${y < h / 2 ? 'top' : 'bottom'}-${x < w / 2 ? 'left' : 'right'}` as Corner;

/** Where the page's own top-left corner sits now, according to the viewport the editor renders with. */
async function cornerInViewport(): Promise<Corner> {
  const [src] = [...model.sourcePdfs.values()];
  const page = await src.doc.getPage(1);
  const vp = pointViewport(page, { scale: 1, rotation: (page.rotate + (model.pages[0].rotation ?? 0)) % 360 });
  const [x, y] = vp.convertToViewportPoint(20, H - 20) as [number, number];
  return corner(x, y, vp.width, vp.height);
}

/** Where the red square is drawn now. */
async function cornerInPixels(): Promise<Corner> {
  await renderer.renderPageAtIndex(0);
  const { width, height } = renderer.canvas;
  const px = renderer.ctx.getImageData(0, 0, width, height).data;
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60) { sx += x; sy += y; n++; }
    }
  }
  expect(n, 'the red square is on the canvas').toBeGreaterThan(1000);
  return corner(sx / n, sy / n, width, height);
}

const click = (root: ParentNode, sel: string, label?: string): void => {
  const el = [...root.querySelectorAll<HTMLElement>(sel)].find(e => !label || e.textContent?.includes(label));
  if (!el) throw new Error(`no ${sel} ${label ?? ''}`);
  el.click();
};

const SURFACES: { name: string; left: () => void; right: () => void }[] = [
  {
    name: 'the desktop thumbnail buttons',
    left: () => click(container, '.thumb-rotate', '↺'),
    right: () => click(container, '.thumb-rotate', '↻'),
  },
  {
    name: 'the ⋮ menu',
    left: () => { click(container, '.thumb-more'); click(document, '.thumb-action-menu-item', t('thumbnail.rotateCcw')); },
    right: () => { click(container, '.thumb-more'); click(document, '.thumb-action-menu-item', t('thumbnail.rotateCw')); },
  },
  {
    name: 'the phone page sheet',
    left: () => { setPhoneUi(true); click(container, '.thumb-more'); click(document, '.phone-row', t('phone.rotateLeft')); },
    right: () => { setPhoneUi(true); click(container, '.thumb-more'); click(document, '.phone-row', t('phone.rotateRight')); },
  },
];

describe('rotate left / rotate right turn the page the way they say', () => {
  it('control: before any rotation the marked corner is top-left', async () => {
    expect(await cornerInViewport()).toBe('top-left');
    expect(await cornerInPixels()).toBe('top-left');
  });

  for (const s of SURFACES) {
    it(`${s.name}: rotate left takes the top-left corner to the bottom-left`, async () => {
      s.left();
      await rotated;
      expect(await cornerInViewport()).toBe('bottom-left');
      expect(await cornerInPixels()).toBe('bottom-left');
    });

    it(`${s.name}: rotate right takes the top-left corner to the top-right`, async () => {
      s.right();
      await rotated;
      expect(await cornerInViewport()).toBe('top-right');
      expect(await cornerInPixels()).toBe('top-right');
    });
  }
});
