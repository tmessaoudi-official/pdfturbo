/**
 * Arabic text-layer COPY reconstruction over REAL pdf.js items (real Chrome).
 *
 * `reconstructLogicalText` rebuilds logical, spaced, base-letter text from selected
 * glyph-span geometry. pdf.js v6 emits Arabic as mostly per-glyph items in visual
 * position order, but MULTI-char runs keep native (logical) char order — so the old
 * blanket reverse scrambled words ("السلام"→"السمال"). The fix orders spans by reading
 * position and folds NFKC-only (no per-item reversal). This feeds reconstructLogicalText
 * SpanGeom synthesized from real getTextContent items (the same multi-char tokenization
 * the live text layer sees) and asserts pure-Arabic words AND an embedded Latin token
 * come back correct.
 *
 * Brackets (limits row 43) are asserted against the TYPED text of both producers: Chrome's ToUnicode stores the
 * mirrored SHAPE (`)RTL(` before the fix), LibreOffice's the logical character (its row was voted left-to-right).
 *
 * Ceiling (documented partial): the "الله" ligature item reorders — not asserted as correct.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import fixtureUrl from '../fixtures/corpus-public/arabic-allcases.pdf?url';
import libreUrl from '../fixtures/bidi/mixed-bidi.pdf?url';
import { reconstructLogicalText, type SpanGeom } from '../../src/utils/rtlClipboard';
import { clearState } from '../../src/infra/storage';
import { boot, pdfFile, until } from './_appHarness';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

describe('Arabic copy reconstruction over real pdf.js items (real Chrome)', () => {
  it('reconstructs logical Arabic words + keeps embedded Latin intact', async () => {
    const bytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    // Synthesize SpanGeom from real items (top grows downward via -baselineY).
    const spans: SpanGeom[] = (content.items as { str: string; transform: number[]; width: number; height: number }[])
      .filter((ti) => typeof ti.str === 'string' && ti.str.length > 0)
      .map((ti) => ({
        text: ti.str,
        left: ti.transform[4],
        right: ti.transform[4] + ti.width,
        top: -ti.transform[5],
        height: ti.height || 10,
      }));

    const logical = reconstructLogicalText(spans);

    // Pure-Arabic words reconstruct correctly (were scrambled by the old blanket reverse).
    expect(logical).toContain('السلام');
    expect(logical).toContain('العربية');
    expect(logical).toContain('الحروف');
    // Embedded LTR token and number inside RTL lines stay intact (not reversed).
    expect(logical).toContain('PDFturbo');
    expect(logical).toContain('100%');
  });

  async function copyOf(url: string, page: number): Promise<string> {
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    const content = await (await pdf.getPage(page)).getTextContent();
    const spans: SpanGeom[] = (content.items as { str: string; transform: number[]; width: number; height: number }[])
      .filter((ti) => typeof ti.str === 'string' && ti.str.length > 0)
      .map((ti) => ({
        text: ti.str, left: ti.transform[4], right: ti.transform[4] + ti.width, top: -ti.transform[5], height: ti.height || 10,
      }));
    return reconstructLogicalText(spans);
  }

  it('Chrome (bracket glyph SHAPES): every bracketed Arabic heading copies as typed (limits row 43)', async () => {
    const logical = await copyOf(fixtureUrl, 1);
    expect(logical).toContain('فقرة عربية خالصة (RTL)');
    expect(logical).toContain('نص مختلط عربي ولاتيني وأرقام (bidi)');
    expect(logical).toContain('جدول بالعربية (table RTL)');
    expect(logical).not.toContain(')RTL(');
  });

  it('LibreOffice (LOGICAL bracket characters): the bracketed line copies as typed, not in visual order (limits row 43)', async () => {
    const logical = await copyOf(libreUrl, 1);
    // The word space is exact since limits row 54: the gap threshold is capped by the font size, so a word-level
    // producer's real 3.6pt space is no longer swallowed by `0.4 × the median span width`.
    expect(logical).toContain('النص (RTL) هنا');
  });

  it('LibreOffice word-level items keep every word space around a Latin token and a number (limits row 54)', async () => {
    expect(await copyOf(libreUrl, 1)).toContain('مرحبا بكم في PDFturbo النسخة 2.5 اليوم');
  });

  it('an LTR line keeps its brackets (control)', async () => {
    expect(await copyOf(fixtureUrl, 2)).toContain('(LTR control)');
  });
});

it('Arabic text copies and selects in the same order on a page that is turned', async () => {
  await clearState();
  const app = await boot();
  const layer = (): HTMLElement => document.querySelector('.textLayer') as HTMLElement;
  const spans = (): Element[] => [...document.querySelectorAll('.textLayer span')].filter(s => s.textContent?.trim());
  const read = (): { copy: string; order: string } => {
    const range = document.createRange();
    range.selectNodeContents(layer());
    const selection = window.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboardData = new DataTransfer();
    layer().dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
    return { copy: clipboardData.getData('text/plain'), order: spans().map(s => s.textContent).join('|') };
  };
  /** The spans arrive in pieces: wait until no more do. */
  const complete = async (selector: string): Promise<void> => {
    let count = -1;
    await until(`the text of ${selector}`, async () => {
      const before = count;
      await new Promise(r => { setTimeout(r, 250); });
      count = document.querySelector(selector) ? spans().length : -1;
      return count > 20 && count === before;
    });
  };
  try {
    await app._loadDocumentFiles([pdfFile(new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer()), 'ar.pdf')]);
    await complete('.textLayer');
    const upright = read();
    expect(upright.copy).toContain('السلام');
    for (const turn of [90, 180, 270]) {
      await app._rotatePage(app.documentModel.pages[0].id, 90);
      await complete(`.textLayer[data-main-rotation="${turn}"]`);
      expect(read()).toEqual(upright);
    }
  } finally {
    app._closeDocument();
    await new Promise(r => { setTimeout(r, 900); });
  }
});
