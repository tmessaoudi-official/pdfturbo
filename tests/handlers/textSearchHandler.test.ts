import { describe, it, expect } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFPageProxy, PageViewport } from 'pdfjs-dist';
import { TextSearchHandler, buildLogicalLines } from '../../src/handlers/textSearchHandler';
import { makeContentPdf } from '../utils/_contentPdfFixture';

function makePage(text: string) {
  return {
    getTextContent: () => Promise.resolve({
      items: [{ str: text, transform: [1, 0, 0, 1, 50, 500], width: text.length * 7, height: 14 }],
    }),
  } as unknown as PDFPageProxy;
}

// Build a page from explicit per-glyph items: each entry is one text item with its
// own str + x origin (PDF user space, baseline y constant). This reproduces pdf.js v6's
// REAL Arabic layout — one item per glyph, VISUAL (L→R) order, presentation forms.
function makeGlyphPage(glyphs: { str: string; x: number }[], y = 500, w = 7, h = 14) {
  return {
    getTextContent: () => Promise.resolve({
      items: glyphs.map((g) => ({ str: g.str, transform: [1, 0, 0, 1, g.x, y], width: w, height: h })),
    }),
  } as unknown as PDFPageProxy;
}

describe('TextSearchHandler LRU cache', () => {
  it('evicts oldest entry when cache exceeds 20 pages', async () => {
    const handler = new TextSearchHandler();
    for (let i = 0; i < 21; i++) {
      await handler.buildIndex(makePage(`content of page ${i}`), `page-${i}`);
    }
    const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;
    // page-0 was evicted (oldest)
    const matches0 = handler.search('content of page 0', 'page-0', vp, 1);
    expect(matches0).toHaveLength(0);
    // page-20 is still cached (most recent)
    const matches20 = handler.search('content of page 20', 'page-20', vp, 1);
    expect(matches20).toHaveLength(1);
  });

  it('re-accessing a page promotes it (LRU)', async () => {
    const handler = new TextSearchHandler();
    await handler.buildIndex(makePage('important page'), 'page-0');
    for (let i = 1; i < 20; i++) {
      await handler.buildIndex(makePage(`page ${i}`), `page-${i}`);
    }
    // Access page-0 again — should promote it
    await handler.buildIndex(makePage('important page'), 'page-0');
    // Add one more — should evict page-1 (now the oldest), not page-0
    await handler.buildIndex(makePage('new page'), 'page-21');

    const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;
    expect(handler.search('important page', 'page-0', vp, 1)).toHaveLength(1);
    expect(handler.search('page 1', 'page-1', vp, 1)).toHaveLength(0);
  });
});

describe('TextSearchHandler result cap (#QA-2026-06-23 P3 #17 — match-explosion guard)', () => {
  it('caps results for a catastrophic match-everything regex', async () => {
    const handler = new TextSearchHandler();
    // One item, 20 000 chars — a `.` global regex would otherwise push 20 000 results.
    await handler.buildIndex(makePage('a'.repeat(20000)), 'p1');
    const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;
    const res = handler.search('.', 'p1', vp, 1, { useRegex: true });
    expect(res.length).toBeGreaterThan(0);
    expect(res.length).toBeLessThanOrEqual(5000); // TextSearchHandler.MAX_RESULTS
  });
});

describe('TextSearchHandler word-level highlights', () => {
  it('match width is narrower than full item width', async () => {
    const handler = new TextSearchHandler();
    const text = 'Test content for search: Hello World';
    await handler.buildIndex(makePage(text), 'p1');

    const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;
    const matches = handler.search('search', 'p1', vp, 1);
    expect(matches).toHaveLength(1);

    const itemWidth = text.length * 7; // as in makePage stub
    expect(matches[0].width).toBeLessThan(itemWidth * 0.5);
  });

  it('match x is offset from item start for mid-string match', async () => {
    const handler = new TextSearchHandler();
    const text = 'AAAAAAbbbCCCCC'; // exactly 1 'bbb' match, offset from item start
    await handler.buildIndex(makePage(text), 'p2');

    const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;
    const matches = handler.search('bbb', 'p2', vp, 1);
    expect(matches).toHaveLength(1);
    // The match should start at x > item start (which is 50 in the stub)
    expect(matches[0].x).toBeGreaterThan(50);
  });
});

describe('TextSearchHandler Arabic source — presentation-form item (#6b)', () => {
  // pdf.js v6 emits a MULTI-glyph Arabic run as ONE item whose chars are in NATIVE
  // (LOGICAL) source order, as PRESENTATION FORMS — verified against real output (the
  // trailing "لام" of "السلام" is one logical-order item). The string below is the logical
  // presentation-form layout of "ابو" (alef-initial, beh-medial, waw-final). NFKC folds it to
  // base letters in the CORRECT order; reading order comes from item position, never from
  // reversing an item's internal chars (reversing scrambled multi-char items).
  const LOGICAL_PRESENTATION = 'ﺍﺑﻮ'; // alef, beh, waw (logical order)
  const LOGICAL_BASE = 'ابو'; // "ابو" — what a user types into the find bar
  const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;

  it('finds a logical base-letter query inside presentation-form visual source', async () => {
    const handler = new TextSearchHandler();
    await handler.buildIndex(makePage(LOGICAL_PRESENTATION), 'ar1');
    const matches = handler.search(LOGICAL_BASE, 'ar1', vp, 1);
    expect(matches.length).toBeGreaterThan(0);
  });

  it('does NOT over-match: an unrelated Arabic query returns nothing', async () => {
    const handler = new TextSearchHandler();
    await handler.buildIndex(makePage(LOGICAL_PRESENTATION), 'ar2');
    expect(handler.search('سلام', 'ar2', vp, 1)).toHaveLength(0); // "سلام"
  });

  it('match for a logical query lands on the page (item-box highlight)', async () => {
    const handler = new TextSearchHandler();
    await handler.buildIndex(makePage(LOGICAL_PRESENTATION), 'ar3');
    const [m] = handler.search(LOGICAL_BASE, 'ar3', vp, 1);
    expect(m).toBeTruthy();
    expect(m.width).toBeGreaterThan(0);
    expect(m.height).toBeGreaterThan(0);
  });
});

describe('TextSearchHandler Arabic source — PER-GLYPH items (real pdf.js v6 layout)', () => {
  // pdf.js v6 splits Arabic into ONE item per glyph, VISUAL (L→R) order, presentation forms.
  // A logical multi-glyph query therefore never fits inside a single item.str, so the
  // per-item matcher (raw + #6b normalized) finds nothing. These cases reproduce that.
  const vp = { transform: [1, 0, 0, -1, 0, 842] } as unknown as PageViewport;

  it('finds a logical query spanning presentation-form per-glyph items ("ابو")', async () => {
    const handler = new TextSearchHandler();
    // logical "ابو" → visual presentation forms L→R: waw(ﻮ), beh(ﺑ), alef(ﺍ)
    await handler.buildIndex(makeGlyphPage([
      { str: 'ﻮ', x: 50 }, { str: 'ﺑ', x: 57 }, { str: 'ﺍ', x: 64 },
    ]), 'arpg1');
    const matches = handler.search('ابو', 'arpg1', vp, 1);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].width).toBeGreaterThan(0);
    expect(matches[0].height).toBeGreaterThan(0);
  });

  it('finds a 7-glyph word spanning per-glyph items ("العربية") + substring', async () => {
    const handler = new TextSearchHandler();
    // logical "العربية" → visual (reverse): ة ي ب ر ع ل ا, one item each, L→R
    const visual = [...'ةيبرعلا'];
    await handler.buildIndex(makeGlyphPage(visual.map((str, i) => ({ str, x: 50 + i * 7 }))), 'arpg2');
    expect(handler.search('العربية', 'arpg2', vp, 1).length).toBeGreaterThan(0);
    expect(handler.search('عربية', 'arpg2', vp, 1).length).toBeGreaterThan(0); // substring
  });

  it('does NOT over-match: unrelated Arabic query against per-glyph items returns 0', async () => {
    const handler = new TextSearchHandler();
    const visual = [...'ةيبرعلا'];
    await handler.buildIndex(makeGlyphPage(visual.map((str, i) => ({ str, x: 50 + i * 7 }))), 'arpg3');
    expect(handler.search('سلام', 'arpg3', vp, 1)).toHaveLength(0);
  });

  it('Latin search is unaffected by the Arabic line pass', async () => {
    const handler = new TextSearchHandler();
    await handler.buildIndex(makePage('Hello World search me'), 'lat1');
    expect(handler.search('search', 'lat1', vp, 1)).toHaveLength(1);
  });
});

describe('TextSearchHandler rotated page scale (BUG-37)', () => {
  it('Math.hypot extracts correct scale from 90° rotated viewport transform', () => {
    // For a 90° rotation at scale=1.5: vt = [0, -1.5, 1.5, 0, ...]
    const vt = [0, -1.5, 1.5, 0, 100, 200];
    const currentScale = 1.5;

    // Old: Math.abs(vt[0]) || currentScale = Math.abs(0) || 1.5 = 1.5 (coincidentally correct here)
    // But the mechanism is wrong — it falls back to the passed scale, not extracted
    const oldMethod = Math.abs(vt[0]) || currentScale;

    // New: Math.hypot(vt[0], vt[1]) = Math.hypot(0, -1.5) = 1.5
    const newMethod = Math.hypot(vt[0], vt[1]) || currentScale;

    expect(oldMethod).toBe(1.5);   // coincidentally same for scale=1.5 but wrong mechanism
    expect(newMethod).toBe(1.5);   // correct: extracts from matrix

    // Critical test: when currentScale differs from actual scale in matrix
    // vt = [0, -2.0, 2.0, 0, ...] but currentScale = 1.0 (passed wrong value)
    const vt2 = [0, -2.0, 2.0, 0, 100, 200];
    const wrong = Math.abs(vt2[0]) || 1.0;   // 0 || 1.0 = 1.0 (wrong — actual scale is 2.0)
    const correct = Math.hypot(vt2[0], vt2[1]) || 1.0; // hypot(0, -2.0) = 2.0 (correct)
    expect(wrong).toBe(1.0);    // demonstrates the bug
    expect(correct).toBe(2.0);  // demonstrates the fix
  });
});

describe('buildLogicalLines — embedded LTR run order (Arabic)', () => {
  const it_ = (str: string, x: number) => ({ str, transform: [1, 0, 0, 1, x, 100], width: 8, height: 10 });
  it('orders a per-glyph embedded LTR run forward in an RTL line (token map intact)', () => {
    // visual L→R: M a i n  then Arabic ا ب ح ر م (rtl-dominant). Logical: "مرحبا Main".
    const items = [
      it_('M', 0), it_('a', 8.5), it_('i', 17), it_('n', 25.5),
      it_('ا', 60), it_('ب', 68.5), it_('ح', 77), it_('ر', 85.5), it_('م', 94),
    ];
    const [line] = buildLogicalLines(items);
    expect(line.rtl).toBe(true);
    expect(line.text).toContain('Main'); // forward, NOT "niaM"
    // token map stays valid: every token's [start,end) slices its source item's str
    for (const tk of line.tokens) {
      expect(line.text.slice(tk.start, tk.end)).toBe(items[tk.itemIndex].str.normalize('NFKC'));
    }
  });
});

describe('buildLogicalLines — brackets in an RTL line (limits row 43)', () => {
  const it_ = (str: string, x: number, w = 8) => ({ str, transform: [1, 0, 0, 1, x, 100], width: w, height: 10 });
  // every token's [start,end) still slices the text at its source item's length; only a bracket may differ in value
  const expectTokensValid = (line: ReturnType<typeof buildLogicalLines>[number], items: { str: string }[]): void => {
    for (const tk of line.tokens) {
      const src = items[tk.itemIndex].str.normalize('NFKC');
      const got = line.text.slice(tk.start, tk.end);
      expect(got.length).toBe(src.length);
      if (!/^[()]$/.test(src)) expect(got).toBe(src);
    }
  };
  it('reads a LibreOffice bracket line (logical chars) right to left, so its phrase is findable', () => {
    const items = [it_('هنا', 0, 24), it_(')', 38, 5), it_('RTL', 44, 24), it_('(', 69, 5), it_('النص', 90, 30)];
    const [line] = buildLogicalLines(items);
    expect(line.rtl).toBe(true);
    expect(line.text).toBe('النص (RTL) هنا');
    expectTokensValid(line, items);
  });
  it('un-mirrors a Chrome bracket line (glyph shapes) and keeps every token slice valid', () => {
    const items = [
      it_('(', 0, 5), it_('RTL', 5.5, 24), it_(')', 30, 5), it_('خالصة', 52, 30), it_('عربية', 96, 30), it_('فقرة', 140, 30),
    ];
    const [line] = buildLogicalLines(items);
    expect(line.text).toBe('فقرة عربية خالصة (RTL)');
    expectTokensValid(line, items);
  });
  it('leaves an LTR line alone', () => {
    const [line] = buildLogicalLines([it_('(LTR', 0, 20), it_('control)', 30, 20)]);
    expect(line.rtl).toBe(false);
    expect(line.text).toBe('(LTR control)');
  });
});

describe('buildLogicalLines — word space keyed to the font size (limits row 54)', () => {
  const it_ = (str: string, x: number, width: number) => ({ str, transform: [1, 0, 0, 1, x, 100], width, height: 12 });

  it('keeps a 3.6pt word space between WORD-level items', () => {
    const [line] = buildLogicalLines([it_('هنا', 0, 30), it_('النص', 33.6, 40)]);
    expect(line.text).toBe('النص هنا');
  });

  it('keeps the spaces in a three-word line of long items', () => {
    const [line] = buildLogicalLines([it_('ثلاثة', 0, 44), it_('كلمات', 47.6, 48), it_('طويلة', 99.2, 46)]);
    expect(line.text).toBe('طويلة كلمات ثلاثة');
  });

  it('control: a 1.5pt kerning gap between per-glyph items is still not a space', () => {
    const items = [...'ابحرم'].map((ch, i) => it_(ch, i * 7.5, 6));
    expect(buildLogicalLines(items)[0].text).toBe('مرحبا');
  });

  // The moved band, pinned (developer ruling 2026-10-06, ratifying the row 54 entries): the cap also lowers a per-glyph
  // page's threshold from 0.4 × 8 = 3.2pt (0.32 em) to 0.15 × 10 = 1.5pt, so the pre-row-54 fixture shape — a Latin run
  // at a 2pt (0.2 em) letter gap inside an Arabic line — now reads with a space between every letter. That is the
  // accepted trade-off; this case makes it visible, and goes red if the threshold reverts (cap removed, or k = 0.2).
  it('control: a 0.2 em per-glyph Latin run inside an Arabic line now reads letter by letter', () => {
    const g = (str: string, x: number) => ({ str, transform: [1, 0, 0, 1, x, 100], width: 8, height: 10 });
    // visual L→R: M a i n at a 2pt gap, then the Arabic glyphs touching (0 gap) so only the Latin run is in the band
    const items = [g('M', 0), g('a', 10), g('i', 20), g('n', 30), g('ا', 60), g('ب', 68), g('ح', 76), g('ر', 84), g('م', 92)];
    const [line] = buildLogicalLines(items);
    expect(line.rtl).toBe(true);
    expect(line.text).toBe('مرحبا M a i n');
    for (const tk of line.tokens) {
      expect(line.text.slice(tk.start, tk.end)).toBe(items[tk.itemIndex].str.normalize('NFKC'));
    }
  });
});

describe('a match is boxed where the page shows it (trueedit-16)', () => {
  /** The boxes of a query on a real page, as the app asks for them. */
  async function find(content: string, query: string, rotation: number, scale = 1) {
    const task = pdfjs.getDocument({ data: await makeContentPdf(content), verbosity: 0 });
    try {
      const page = await (await task.promise).getPage(1);
      const handler = new TextSearchHandler();
      await handler.buildIndex(page, 'p1');
      return handler.search(query, 'p1', page.getViewport({ scale, rotation }), scale);
    } finally {
      await task.destroy();
    }
  }
  // "Hello Alice Smith" from (72, 700), 12 pt: "Smith" covers about x 133..163, y 699..711 of the page.
  const LEVEL = 'BT /F1 12 Tf 72 700 Td (Hello Alice Smith) Tj ET';

  it.each<[number, { x: number; y: number; width: number; height: number }]>([
    [0, { x: 133, y: 81, width: 29, height: 12 }],
    [90, { x: 699, y: 133, width: 12, height: 29 }],
    [180, { x: 450, y: 699, width: 29, height: 12 }],
    [270, { x: 81, y: 450, width: 12, height: 29 }],
  ])('on a page turned %i', async (rotation, want) => {
    for (const scale of [1, 2]) {
      const [box, ...more] = await find(LEVEL, 'Smith', rotation, scale);
      expect(more).toEqual([]);
      for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(box[k] - want[k]), `${k} ${box[k]}`).toBeLessThan(4);
    }
  });

  it('when the text itself runs up the page', async () => {
    const [box] = await find('BT /F1 12 Tf 0 1 -1 0 300 400 Tm (Hello Alice Smith) Tj ET', 'Smith', 0);
    // Reads upwards from y = 400: "Smith" is 61..91 pt further, its letters to the left of x = 300.
    for (const [k, want] of [['x', 289], ['y', 792 - 490], ['width', 12], ['height', 29]] as const) {
      expect(Math.abs(box[k] - want), `${k} ${box[k]}`).toBeLessThan(4);
    }
  });

  it('for an Arabic match made of several items', async () => {
    const handler = new TextSearchHandler();
    // Visual order, one glyph per item: "سلام" drawn left to right as م ا ل س.
    await handler.buildIndex(makeGlyphPage([{ str: 'م', x: 100 }, { str: 'ا', x: 107 }, { str: 'ل', x: 114 }, { str: 'س', x: 121 }]), 'p1');
    const turned = { transform: [0, 1, 1, 0, 0, 0] } as unknown as PageViewport; // pdf.js at 90 degrees
    const [box] = handler.search('سلام', 'p1', turned, 1);
    expect(box.x).toBeCloseTo(500 - 1.4, 5);
    expect(box.y).toBeCloseTo(100, 5);
    expect(box.width).toBeCloseTo(14, 5);
    expect(box.height).toBeCloseTo(28, 5);
  });
});
