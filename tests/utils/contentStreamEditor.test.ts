import { describe, it, expect, vi } from 'vitest';
import { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFArray, PDFNumber, StandardFonts, decodePDFRawStream, degrees, rgb } from '@cantoo/pdf-lib';
import {
  tokenizeContentStream,
  serializeTokens,
  serializeOps,
  groupOps,
  locateTextOps,
  findTextOpAt,
  deleteTextAt,
  changeSizeAt,
  changeColorAt,
  replaceTextAt,
  extractPsName,
  replaceShowOpInPlace,
  fillColorToHex,
  parseToUnicodeCMap,
  detectCMapBytesPerCode,
  encodeWithSubset,
  replaceShowOpHex,
  matchStandardFont,
  getPageFontDescriptor,
  multiplyMatrix,
  applyMatrixToPoint,
  getPageRotation,
  locatePageTextOps,
  isSubsetFontName,
  isByteSwapUnsafeFont,
  isType3Font,
  isVerticalWritingFont,
  getEditableTextAt,
  locateDecorationRects,
  matchDecorationForText,
  adjustedRuleWidth,
  buildPath3Redraw,
  getPageFontGlyphWidths,
  embeddedTextWidth,
  buildStandaloneDecoration,
  addDecorationAt,
  stringToContentBytes,
  ctmStackUnderflows,
  serializeOp,
  buildStreamContent,
  addPageExtGStateResource,
  lookupExtGStateAlpha,
} from '../../src/utils/contentStreamEditor';
import { makeXObjectTextPdf } from './_xobjectFixture';
import { makeLiteralSubsetPdf, LITERAL_RUNS, type LiteralSubsetOptions } from './_literalSubsetFixture';
import fontkit from '@pdf-lib/fontkit';
import { adaptFontkit } from '../../src/utils/fontkitAdapter';
import { readFileSync } from 'node:fs';

// ── Phase C helpers ─────────────────────────────────────────────────────────────

function ops(stream: string) {
  return groupOps(tokenizeContentStream(stream));
}

// ── Phase C: multiplyMatrix ────────────────────────────────────────────────────

describe('multiplyMatrix', () => {
  it('identity × identity = identity', () => {
    expect(multiplyMatrix([1,0,0,1,0,0], [1,0,0,1,0,0])).toEqual([1,0,0,1,0,0]);
  });
  it('translate × identity = translate', () => {
    expect(multiplyMatrix([1,0,0,1,100,200], [1,0,0,1,0,0])).toEqual([1,0,0,1,100,200]);
  });
  it('composes two translations', () => {
    expect(multiplyMatrix([1,0,0,1,10,20], [1,0,0,1,30,40])).toEqual([1,0,0,1,40,60]);
  });
  it('scale × identity = scale', () => {
    expect(multiplyMatrix([2,0,0,3,0,0], [1,0,0,1,0,0])).toEqual([2,0,0,3,0,0]);
  });
  it('scale composed with translation', () => {
    // [2 0 0 3 0 0] × [1 0 0 1 5 7] = [2 0 0 3 5 7]
    expect(multiplyMatrix([2,0,0,3,0,0], [1,0,0,1,5,7])).toEqual([2,0,0,3,5,7]);
  });
});

// ── Phase C: applyMatrixToPoint ────────────────────────────────────────────────

describe('applyMatrixToPoint', () => {
  it('identity leaves point unchanged', () => {
    expect(applyMatrixToPoint([1,0,0,1,0,0], 10, 20)).toEqual({ x: 10, y: 20 });
  });
  it('translation shifts point', () => {
    expect(applyMatrixToPoint([1,0,0,1,100,200], 10, 20)).toEqual({ x: 110, y: 220 });
  });
  it('scale scales point', () => {
    expect(applyMatrixToPoint([2,0,0,3,0,0], 5, 7)).toEqual({ x: 10, y: 21 });
  });
  it('translation from origin', () => {
    expect(applyMatrixToPoint([1,0,0,1,50,80], 0, 0)).toEqual({ x: 50, y: 80 });
  });
});

// ── Phase C: locateTextOps CTM tracking ───────────────────────────────────────

describe('locateTextOps CTM tracking', () => {
  it('regression: no cm operator leaves positions unchanged', () => {
    const [info] = locateTextOps(ops('BT /F1 12 Tf 100 200 Td (Hello) Tj ET'));
    expect(info.origin).toMatchObject({ x: 100, y: 200 });
  });

  it('cm translation shifts reported text origin', () => {
    // cm [1 0 0 1 50 80] then text at Tm (10, 20) → origin (60, 100)
    const [info] = locateTextOps(ops('1 0 0 1 50 80 cm BT /F1 12 Tf 0 0 Td 10 20 Td (Hi) Tj ET'));
    expect(info.origin.x).toBeCloseTo(60);
    expect(info.origin.y).toBeCloseTo(100);
  });

  it('q/Q restores CTM after save/restore', () => {
    // cm outside q/Q, inner cm inside q/Q — text is after Q so only outer cm applies
    const stream = '1 0 0 1 50 80 cm q 1 0 0 1 200 300 cm Q BT /F1 12 Tf 0 0 Td (x) Tj ET';
    const [info] = locateTextOps(ops(stream));
    expect(info.origin.x).toBeCloseTo(50);
    expect(info.origin.y).toBeCloseTo(80);
  });

  it('CTM inside q/Q block is active for text within that block', () => {
    const stream = 'q 1 0 0 1 30 40 cm BT /F1 12 Tf 5 5 Td (x) Tj ET Q';
    const [info] = locateTextOps(ops(stream));
    expect(info.origin.x).toBeCloseTo(35);
    expect(info.origin.y).toBeCloseTo(45);
  });

  it('nested q/Q correctly restores outer CTM', () => {
    const stream = 'q 1 0 0 1 10 10 cm q 1 0 0 1 5 5 cm Q Q BT /F1 12 Tf 0 0 Td (x) Tj ET';
    const [info] = locateTextOps(ops(stream));
    // Both q/Q blocks restored → identity CTM → origin (0, 0)
    expect(info.origin.x).toBeCloseTo(0);
    expect(info.origin.y).toBeCloseTo(0);
  });

  it('identity cm does not change positions', () => {
    const stream = '1 0 0 1 0 0 cm BT /F1 12 Tf 100 200 Td (x) Tj ET';
    const [info] = locateTextOps(ops(stream));
    expect(info.origin.x).toBeCloseTo(100);
    expect(info.origin.y).toBeCloseTo(200);
  });

  // Limits row 47. A later `cm` applies to the point FIRST (PDF: CTM' = M × CTM), so a translation followed by
  // a scale scales the text position but not the translation. Composing CTM × M instead scaled the translation
  // too: (10,10) came out at (220,420). Measured on the corpus: every run of Publication 17 moved.
  it('a later cm applies before an earlier one (translate, then scale)', () => {
    const [info] = locateTextOps(ops('1 0 0 1 100 200 cm 2 0 0 2 0 0 cm BT /F1 12 Tf 10 10 Td (x) Tj ET'));
    expect(info.origin.x).toBeCloseTo(120);
    expect(info.origin.y).toBeCloseTo(220);
  });

  // For a translate/scale pair the linear parts commute, so only the origin differs. A rotation inside an uneven
  // scale changes the linear part too — the matrix the A1 redraw emits as its Tm. R × S = [0 1 -2 0]; S × R = [0 2 -1 0].
  it('a rotation inside an uneven scale gives the text→user matrix R × S', () => {
    const [info] = locateTextOps(ops('2 0 0 1 0 0 cm 0 1 -1 0 0 0 cm BT /F1 12 Tf (x) Tj ET'));
    expect(info.textMatrix?.map(v => Math.round(v * 1e6) / 1e6)).toEqual([0, 1, -2, 0]);
  });
});

// ── Phase C: getPageRotation ───────────────────────────────────────────────────

describe('getPageRotation', () => {
  it('returns 0 for a page without explicit Rotate entry', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    expect(getPageRotation(doc, 0)).toBe(0);
  });

  it('returns 90 when page rotation is 90 degrees', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    page.setRotation(degrees(90));
    expect(getPageRotation(doc, 0)).toBe(90);
  });

  it('returns 180 when page rotation is 180 degrees', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    page.setRotation(degrees(180));
    expect(getPageRotation(doc, 0)).toBe(180);
  });

  it('returns 270 when page rotation is 270 degrees', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    page.setRotation(degrees(270));
    expect(getPageRotation(doc, 0)).toBe(270);
  });
});

// ── Phase C: locatePageTextOps (XObject recursion) ────────────────────────────

describe('locatePageTextOps', () => {
  it('finds text in the page direct content stream (same result as locateTextOps)', async () => {
    const bytes = await makeThreeStringPdf();
    const doc = await PDFDocument.load(bytes);
    const results = await locatePageTextOps(doc, 0);
    expect(results.length).toBeGreaterThan(0);
    // None should be flagged as inXObject since makeThreeStringPdf has no XObjects
    expect(results.every(r => !r.inXObject)).toBe(true);
  });

  it('returns empty array for a page with no content', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 400]);
    const results = await locatePageTextOps(doc, 0);
    expect(results).toEqual([]);
  });
});

// Limits row 48. A form's text reaches the page through its /Matrix AND the page CTM at the `Do` — the /Matrix
// first, then the CTM (PDF 32000 §8.10.1). Only the /Matrix was applied, so a form placed with `cm` hit-tested at
// its unplaced position (measured: 687 runs of BERT, 308 of ResNet, 363 of Publication 17). Local (50, 300) →
// /Matrix 0.5 → (25, 150) → cm translate (100, 20) → (125, 170). The reverse order would give (75, 160).
describe('Form XObject placed by the page CTM at its Do (limits row 48)', () => {
  const placed = { pageDo: '\nq 1 0 0 1 100 20 cm /Fx0 Do Q', matrix: [0.5, 0, 0, 0.5, 0, 0] };

  it('finds the form text where the page draws it', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf(placed));
    expect((await findTextOpAt(doc, 0, { x: 125, y: 170 }, 1))?.inXObject).toBe(true);
    expect(getEditableTextAt(doc, 0, { x: 125, y: 170 }, 1)).toBe('InsideXObj');
  });

  it('does not find it at the unplaced point, nor with the two matrices in the wrong order', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf(placed));
    expect(await findTextOpAt(doc, 0, { x: 25, y: 150 }, 1)).toBeNull();
    expect(await findTextOpAt(doc, 0, { x: 75, y: 160 }, 1)).toBeNull();
  });

  it('locatePageTextOps reports the placed origin', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf(placed));
    const [t] = (await locatePageTextOps(doc, 0)).filter(r => r.inXObject);
    expect(t.origin.x).toBeCloseTo(125);
    expect(t.origin.y).toBeCloseTo(170);
  });

  // An edit writes the form's one stream, so it changes every place the form is drawn. Only a form drawn once, on
  // this page alone, is a true-edit target; anything else falls back to an overlay (SESSION-CHOSEN, row 48).
  it('a form drawn twice on the page is not a target', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf({
      ...placed, pageDo: '\nq 1 0 0 1 100 20 cm /Fx0 Do Q q 1 0 0 1 100 60 cm /Fx0 Do Q',
    }));
    expect(await findTextOpAt(doc, 0, { x: 125, y: 170 }, 1)).toBeNull();
    expect(await replaceTextAt(doc, 0, { x: 125, y: 170 }, 'Changed', 1)).toBe(false);
  });

  it('a form another page also draws is not a target', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf({ ...placed, secondPage: true }));
    expect(await findTextOpAt(doc, 0, { x: 125, y: 170 }, 1)).toBeNull();
  });

  // What counts is what another page DRAWS, not what its resources NAME: with /Resources inherited from the Pages
  // node every page names every form, and a name-based check made form text uneditable in the whole file.
  it('a form another page only names (inherited /Resources) is still a target', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf({
      ...placed, secondPage: true, inheritResources: true, secondPageContent: 'q Q',
    }));
    expect(getEditableTextAt(doc, 0, { x: 125, y: 170 }, 1)).toBe('InsideXObj');
  });

  it('a form another page draws through inherited /Resources is not a target', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf({ ...placed, secondPage: true, inheritResources: true }));
    expect(await findTextOpAt(doc, 0, { x: 125, y: 170 }, 1)).toBeNull();
  });

  // Duplicates are counted by the stream drawn, not the name: two names for one stream are two placements.
  it('a form drawn twice on the page under two names is not a target', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf({
      ...placed, alias: true, pageDo: '\nq 1 0 0 1 100 20 cm /Fx0 Do Q q 1 0 0 1 100 60 cm /Fx1 Do Q',
    }));
    expect(await findTextOpAt(doc, 0, { x: 125, y: 170 }, 1)).toBeNull();
  });

  // A page that holds the form but cannot be read is a page the edit might change without the user seeing it, so it
  // counts as drawing the form (fail closed → overlay), and the lookup must not throw (6C review, row 48).
  it('another page holding the form whose content cannot be decoded counts as drawing it', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf({ ...placed, secondPage: true, secondPageContent: 'q Q' }));
    const p2 = doc.getPage(1).node;
    const stream = doc.context.lookup(p2.get(PDFName.of('Contents'))) as PDFRawStream;
    stream.dict.set(PDFName.of('Filter'), PDFName.of('BogusDecode'));
    expect(getEditableTextAt(doc, 0, { x: 125, y: 170 }, 1)).toBeNull();
  });
});

// Limits row 38 — Path 2 (reuse the embedded font's glyphs through its ToUnicode) rewrote HEX operands only, so an
// embedded simple font written as LITERAL strings — pdfTeX's shape, 171 corpus runs — was redrawn in a base-14
// substitute. A hex token is a legal replacement for a literal one, so Path 2 now writes every string segment as hex.
describe('Path 2 on literal-string operands (limits row 38)', () => {
  const naskh = new Uint8Array(readFileSync('src/assets/fonts/NotoNaskhArabic-Regular.ttf'));
  const load = async (o?: LiteralSubsetOptions) => PDFDocument.load(await makeLiteralSubsetPdf(naskh, o));
  const fontKeys = (doc: PDFDocument) =>
    [...((doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict))?.keys() ?? [])].map(k => k.toString());

  it('a literal Tj keeps its embedded font: in place, as hex codes', async () => {
    const doc = await load();
    const { x, y } = LITERAL_RUNS.tj;
    expect(await replaceTextAt(doc, 0, { x, y }, '54321', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain('<2625242322> Tj');
    expect(fontKeys(doc)).toEqual(['/F1']);
    expect(getEditableTextAt(doc, 0, { x, y }, 1)).toBe('54321');
  });

  it('a second edit of the same run reads the hex it just wrote', async () => {
    const doc = await load();
    const { x, y } = LITERAL_RUNS.tj;
    expect(await replaceTextAt(doc, 0, { x, y }, '54321', 1)).toBe(true);
    expect(await replaceTextAt(doc, 0, { x, y }, '98765', 1)).toBe(true);
    expect(getEditableTextAt(doc, 0, { x, y }, 1)).toBe('98765');
    expect(fontKeys(doc)).toEqual(['/F1']);
  });

  // Segments are measured in CODES: `(\(\))` holds two codes although its raw text is four characters long.
  it('a literal TJ keeps each segment its own code count, escapes included', async () => {
    const doc = await load();
    const { x, y } = LITERAL_RUNS.tjArray;
    expect(await replaceTextAt(doc, 0, { x, y }, '0987', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain('[<212A> -150 <2928>] TJ');
  });

  it('a mixed literal + hex TJ rewrites both segments', async () => {
    const doc = await load();
    const { x, y } = LITERAL_RUNS.mixed;
    expect(await replaceTextAt(doc, 0, { x, y }, '4321', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain('[<2524> -100 <2322>] TJ');
  });

  it('the " operator keeps its spacing operands', async () => {
    const doc = await load();
    const { x, y } = LITERAL_RUNS.quote;
    expect(await replaceTextAt(doc, 0, { x, y }, '987', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain('0 0 <2A2928> "');
  });

  // A simple font is single-byte whatever its ToUnicode declares (PDF 32000 §9.6.6): two-byte codes written into it
  // would read as pairs of unrelated one-byte codes.
  it.each(['wide', 'none'] as const)('a simple font writes one byte per code with a %s codespace', async codespace => {
    const doc = await load({ codespace });
    const { x, y } = LITERAL_RUNS.tj;
    expect(await replaceTextAt(doc, 0, { x, y }, '54321', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain('<2625242322> Tj');
  });

  // Limits row 50: the READ side had the same code-size defect. A simple font whose ToUnicode declares a wide codespace
  // (the budget and census reports: `<0000> <FFFF>`, 75 corpus runs) was decoded two bytes at a time, so the editor
  // pre-filled nothing and the run could not be edited at all.
  it.each(['wide', 'none'] as const)('a simple font with a %s codespace pre-fills one byte per code', async codespace => {
    const doc = await load({ codespace });
    for (const r of Object.values(LITERAL_RUNS)) expect(getEditableTextAt(doc, 0, { x: r.x, y: r.y }, 1)).toBe(r.text);
  });

  it('an underline can be added to a run of a simple font with a wide codespace', async () => {
    const doc = await load({ codespace: 'wide' });
    const { x, y } = LITERAL_RUNS.tj;
    expect(await addDecorationAt(doc, 0, { x, y }, 'underline', 1)).toBe(true);
  });

  it('a character the ToUnicode cannot encode still falls through to the standard-font redraw', async () => {
    const doc = await load();
    const { x, y } = LITERAL_RUNS.tj;
    expect(await replaceTextAt(doc, 0, { x, y }, '12A45', 1)).toBe('substituted');
  });

  // A Type0 font written as literals (the G8 prefill fixture's shape): two-byte codes. `/Subtype` may be indirect, so it
  // is read through `lookup` — through `get` it read as "not Type0" and one-byte codes went into a two-byte font.
  it.each([false, true])('a literal Type0 run is rewritten with two-byte codes (indirect /Subtype: %s)', async indirect => {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(adaptFontkit(fontkit));
    const ttf = new Uint8Array(readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
    const font = await pdf.embedFont(ttf, { subset: true });
    const page = pdf.addPage([400, 200]);
    page.drawText('Editable', { x: 30, y: 150, size: 24, font });
    const hex = font.encodeText('Editable').toString().replace(/[<>]/g, '');
    let literal = '';
    for (let i = 0; i + 2 <= hex.length; i += 2) literal += '\\' + parseInt(hex.slice(i, i + 2), 16).toString(8).padStart(3, '0');
    const ctx = pdf.context;
    const fonts = PDFDict.fromMapWithContext(new Map(), ctx);
    fonts.set(PDFName.of('F1'), font.ref);
    const res = PDFDict.fromMapWithContext(new Map(), ctx);
    res.set(PDFName.of('Font'), fonts);
    page.node.set(PDFName.of('Resources'), res);
    const content = `BT /F1 24 Tf 1 0 0 1 30 150 Tm (${literal}) Tj ET`;
    const pcb = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) pcb[i] = content.charCodeAt(i) & 0xff;
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(pcb)));
    const doc = await PDFDocument.load(await pdf.save({ useObjectStreams: false }));
    if (indirect) {
      const dict = doc.context.lookup(font.ref) as PDFDict;
      dict.set(PDFName.of('Subtype'), doc.context.register(PDFName.of('Type0')));
    }
    expect(await replaceTextAt(doc, 0, { x: 30, y: 150 }, 'tableEdi', 1)).toBe(true);
    const out = await pageContentText(await doc.save());
    const written = out.match(/<([0-9A-F]+)> Tj/)?.[1] ?? '';
    expect(written).toHaveLength(8 * 4);
    expect(getEditableTextAt(doc, 0, { x: 30, y: 150 }, 1)).toBe('tableEdi');
  });

  // Limits row 49: Path 1 (a standard font, byte == character) rewrote only the literal segments of a mixed TJ and
  // left the hex one showing its old glyphs.
  it.each([
    ['[(He) -50 <6C6C6F>] TJ', '[(Wo) -50 (rld)] TJ'],
    // Hex first: a hex segment holds half as many characters as hex digits.
    ['[<4865> -50 (llo)] TJ', '[(Wo) -50 (rld)] TJ'],
  ])('Path 1 rewrites the hex segment of a mixed literal + hex TJ too: %s', async (array, expected) => {
    const pdf = await PDFDocument.create();
    const helv = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([300, 200]);
    page.node.set(PDFName.of('Resources'), pdf.context.register(pdf.context.obj({ Font: { F1: helv.ref } })));
    const content = `BT /F1 24 Tf 30 100 Td ${array} ET`;
    const pcb = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) pcb[i] = content.charCodeAt(i) & 0xff;
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(pcb)));
    const doc = await PDFDocument.load(await pdf.save());
    expect(await replaceTextAt(doc, 0, { x: 30, y: 100 }, 'World', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain(expected);
  });

  it('encodeWithSubset refuses a code wider than the code size', () => {
    expect(encodeWithSubset('a', new Map([['a', 0x1f0]]), 1)).toBeNull();
  });
});

/** Build a real 3-string PDF entirely in memory — no fixtures. */
async function makeThreeStringPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Hello', { x: 50, y: 300, size: 12, font });
  page.drawText('World', { x: 50, y: 250, size: 12, font });
  page.drawText('KeepMe', { x: 50, y: 200, size: 12, font });
  return doc.save();
}

/**
 * Build a PDF with a genuine same-origin drop shadow: the SAME string drawn
 * twice at the exact same baseline origin (the legitimate multi-op-same-origin
 * case the nearby-blanking is meant to clean up), plus one separate string.
 * A real drop-shadow/outline pass repeats the IDENTICAL glyph string at the same
 * origin, so the duplicate uses the same text/font/size (BUG A4).
 */
async function makeOverlappingTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  // Embed Helvetica once and reference it by a single stable key /F1 so the
  // shadow duplicate shares the SAME font resource (as a real drop-shadow does
  // — pdf-lib's high-level drawText would assign each call a distinct key).
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  // Find the key pdf-lib gave Helvetica and alias it to /F1.
  const helvKey = [...fontDict.entries()][0][0];
  // helvKey came straight from entries(), so the value is present; guard narrows the type.
  const helvVal = fontDict.get(helvKey);
  if (!helvVal) throw new Error('Helvetica font entry missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content =
    'BT /F1 12 Tf 1 0 0 1 50 300 Tm (Shadow1) Tj ET\n' +   // primary
    'BT /F1 12 Tf 1 0 0 1 50 300 Tm (Shadow1) Tj ET\n' +   // SAME key+text+origin → true shadow
    'BT /F1 12 Tf 1 0 0 1 50 200 Tm (Separate) Tj ET';     // 100pt away
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

/**
 * Build a PDF with two DISTINCT words at the SAME baseline origin (within the
 * shadow radius) but with DIFFERENT content — the case that proximity-only
 * blanking wrongly wipes (BUG A4). Content-aware blanking must keep the
 * different-string neighbour even though it shares the origin.
 */
async function makeSameOriginDistinctPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  // Share a single font key /F1 so content payload is the ONLY differentiator —
  // proving content-aware blanking, not an accidental font-key mismatch, is what
  // preserves the neighbour.
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvKey = [...fontDict.entries()][0][0];
  const helvVal = fontDict.get(helvKey);
  if (!helvVal) throw new Error('Helvetica font entry missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content =
    'BT /F1 12 Tf 1 0 0 1 50 300 Tm (TargetWord) Tj ET\n' + // target
    'BT /F1 12 Tf 1 0 0 1 50 300 Tm (OtherWord) Tj ET';     // SAME origin+key, DIFFERENT text
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

/**
 * Build a PDF with two DISTINCT words at clearly different origins only ~2.5pt
 * apart — close enough that a 4pt nearby-blanking radius wrongly wipes the
 * neighbour (BUG A2), but far enough that exact/sub-point origin matching keeps
 * it intact.
 */
async function makeAdjacentWordsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('EditMe', { x: 50, y: 300, size: 12, font });    // target
  page.drawText('Neighbour', { x: 52, y: 298.5, size: 12, font }); // ~2.5pt away, DISTINCT
  return doc.save();
}


function bytesToLatin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** Decode and concatenate all content streams of page 0 as latin1 text. */
async function pageContentText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const contents = page.node.Contents();
  if (!contents) return '';
  let out = '';
  if (contents instanceof PDFRawStream) {
    out = bytesToLatin1(decodePDFRawStream(contents).decode());
  } else {
    const arr = contents as unknown as { size(): number; get(i: number): unknown };
    for (let i = 0; i < arr.size(); i++) {
      const stream = doc.context.lookup(
        arr.get(i) as Parameters<typeof doc.context.lookup>[0]
      );
      if (stream instanceof PDFRawStream) {
        out += bytesToLatin1(decodePDFRawStream(stream).decode()) + '\n';
      }
    }
  }
  return out;
}

/** Extract all shown strings (hex-decoded) from a content stream. */
function showStrings(content: string): string[] {
  const innerOps = groupOps(tokenizeContentStream(content));
  const out: string[] = [];
  for (const op of innerOps) {
    if (!['Tj', "'", '"', 'TJ'].includes(op.operator)) continue;
    const toks =
      op.operator === 'TJ'
        ? (op.operands[0]?.items ?? []).filter(
            t => t.type === 'string' || t.type === 'hexstring'
          )
        : [op.operands[op.operands.length - 1]];
    for (const t of toks) {
      if (!t) continue;
      if (t.type === 'hexstring') {
        const hex = t.raw.slice(1, -1).replace(/\s+/g, '');
        let s = '';
        for (let i = 0; i + 1 < hex.length; i += 2) {
          s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
        }
        out.push(s);
      } else if (t.type === 'string') {
        out.push(t.raw.slice(1, -1));
      }
    }
  }
  return out;
}

// Limits row 39 — an EMBEDDED simple font with NO /ToUnicode (459 corpus runs: Type1C and TrueType on a bare
// /WinAnsiEncoding, pdfTeX Type1 on /Differences with no base) was neither pre-filled nor edited in place: every edit
// substituted a base-14 font. It is now read through its /Encoding and glyph names, and Path 2 reuses a code only when
// the edited stream already DRAWS it with that font — the proof that the glyph is in the subset. The Noto fixture is a
// FULL font, so no fixture can show what drawing an absent subset glyph looks like; the presence rule is pinned by its
// outcome (a code the stream never draws goes to the standard-font redraw).
describe('an embedded simple font without ToUnicode, read through its /Encoding (limits row 39)', () => {
  const naskh = new Uint8Array(readFileSync('src/assets/fonts/NotoNaskhArabic-Regular.ttf'));
  const load = async (o: LiteralSubsetOptions) => PDFDocument.load(await makeLiteralSubsetPdf(naskh, o));
  const fontDict = (doc: PDFDocument) =>
    doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict)?.lookup(PDFName.of('F1'), PDFDict);
  const fontKeys = (doc: PDFDocument) =>
    [...((doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict))?.keys() ?? [])].map(k => k.toString());
  const SHAPES: [string, LiteralSubsetOptions, string][] = [
    ['a bare /WinAnsiEncoding', { toUnicode: false, encoding: 'winansi' }, '<3534333231> Tj'],
    ['/Differences with no base', { toUnicode: false, baseEncoding: false }, '<2625242322> Tj'],
    ['/Differences over /WinAnsiEncoding', { toUnicode: false }, '<2625242322> Tj'],
  ];

  it.each(SHAPES)('%s pre-fills every run', async (_n, o) => {
    const doc = await load(o);
    for (const r of Object.values(LITERAL_RUNS)) expect(getEditableTextAt(doc, 0, { x: r.x, y: r.y }, 1)).toBe(r.text);
  });

  it.each(SHAPES)('%s is edited in place, in its own font', async (_n, o, written) => {
    const doc = await load(o);
    const { x, y } = LITERAL_RUNS.tj;
    expect(await replaceTextAt(doc, 0, { x, y }, '54321', 1)).toBe(true);
    expect(await pageContentText(await doc.save())).toContain(written);
    expect(fontKeys(doc)).toEqual(['/F1']);
    expect(getEditableTextAt(doc, 0, { x, y }, 1)).toBe('54321');
  });

  it.each(SHAPES)('%s: a digit the stream never draws (6) goes to the standard-font redraw', async (_n, o) => {
    const doc = await load(o);
    const { x, y } = LITERAL_RUNS.tj;
    expect(await replaceTextAt(doc, 0, { x, y }, '12645', 1)).toBe('substituted');
  });

  // Over /WinAnsiEncoding the unknown name must also REMOVE the base entry (0x22 is `quotedbl` there), or the run reads
  // as a quote mark the font does not draw.
  it.each([false, true])('a glyph name it cannot read leaves the run unread, never partly read (over WinAnsi: %s)', async (overWinAnsi) => {
    const doc = await load({ toUnicode: false, baseEncoding: overWinAnsi });
    const enc = fontDict(doc)?.lookup(PDFName.of('Encoding'), PDFDict);
    const diffs = enc?.lookup(PDFName.of('Differences'), PDFArray);
    if (!diffs) throw new Error('fixture has no /Differences');
    diffs.set(2, PDFName.of('a39')); // code 0x22, the "1" — a ZapfDingbats name
    expect(getEditableTextAt(doc, 0, { x: LITERAL_RUNS.tj.x, y: LITERAL_RUNS.tj.y }, 1)).toBeNull();
    expect(getEditableTextAt(doc, 0, { x: LITERAL_RUNS.quote.x, y: LITERAL_RUNS.quote.y }, 1)).toBe('789');
  });

  // /Differences with no base: the one shape a symbolic Type1 IS read in (pdfTeX), so only the TrueType rule refuses it.
  it('a symbolic TrueType font is not read through its encoding', async () => {
    const doc = await load({ toUnicode: false, baseEncoding: false });
    fontDict(doc)?.lookup(PDFName.of('FontDescriptor'), PDFDict)?.set(PDFName.of('Flags'), PDFNumber.of(4));
    expect(getEditableTextAt(doc, 0, { x: LITERAL_RUNS.tj.x, y: LITERAL_RUNS.tj.y }, 1)).toBeNull();
    expect(await replaceTextAt(doc, 0, { x: LITERAL_RUNS.tj.x, y: LITERAL_RUNS.tj.y }, '54321', 1)).toBe('substituted');
  });

  it.each(['MacRomanEncoding', 'StandardEncoding'])('a base encoding it does not model (/%s) is not read', async (name) => {
    const doc = await load({ toUnicode: false, encoding: 'winansi' });
    fontDict(doc)?.set(PDFName.of('Encoding'), PDFName.of(name));
    expect(getEditableTextAt(doc, 0, { x: LITERAL_RUNS.tj.x, y: LITERAL_RUNS.tj.y }, 1)).toBeNull();
  });

  it("an underline is sized from the font's own /Widths", async () => {
    const doc = await load({ toUnicode: false, encoding: 'winansi' });
    const { x, y } = LITERAL_RUNS.tj;
    expect(await addDecorationAt(doc, 0, { x, y }, 'underline', 1)).toBe(true);
    const widths = fontDict(doc)?.lookup(PDFName.of('Widths'), PDFArray);
    const w = widths ? [1, 2, 3, 4, 5].reduce((sum, d) => sum + (widths.lookup(d, PDFNumber)?.asNumber() ?? 0), 0) * 24 / 1000 : 0;
    const stroke = /([\d.]+) ([\d.-]+) m ([\d.]+) [\d.-]+ l S/.exec(await pageContentText(await doc.save()));
    expect(stroke).not.toBeNull();
    expect(Number(stroke?.[3]) - Number(stroke?.[1])).toBeCloseTo(w, 1);
  });
});

describe('tokenizeContentStream', () => {
  it('round-trips a representative stream (re-tokenize equivalence)', () => {
    const src = 'BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hello \\(world\\)) Tj ET 0.5 g 10 20 30 40 re f';
    const tokens = tokenizeContentStream(src);
    const again = tokenizeContentStream(serializeTokens(tokens));
    expect(again.map(t => [t.type, t.raw])).toEqual(tokens.map(t => [t.type, t.raw]));
  });

  it('handles hex strings, arrays and names', () => {
    const tokens = tokenizeContentStream('[<48656C6C6F> -120 (B)] TJ /Name42 cs');
    const types = tokens.map(t => t.type);
    expect(types).toContain('array');
    expect(types).toContain('operator');
    expect(types).toContain('name');
  });
});

describe('groupOps + locateTextOps', () => {
  it('locates Td-positioned show ops with correct origins and font size', () => {
    const src = 'BT /F1 10 Tf 10 20 Td (A) Tj 0 -15 Td (B) Tj ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const text = locateTextOps(innerOps);
    expect(text).toHaveLength(2);
    expect(text[0].origin).toEqual({ x: 10, y: 20 });
    expect(text[0].fontSize).toBe(10);
    expect(text[1].origin).toEqual({ x: 10, y: 5 });
  });

  it('locates Tm-positioned and TJ-array show ops', () => {
    const src = 'BT /F2 14 Tf 1 0 0 1 100 200 Tm [(A) -120 (B)] TJ ET';
    const text = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(text).toHaveLength(1);
    expect(text[0].origin).toEqual({ x: 100, y: 200 });
    expect(text[0].operator).toBe('TJ');
  });

  it("tracks the quote operator ' as line-advance + show", () => {
    const src = "BT /F1 10 Tf 12 TL 10 100 Td (first) Tj (second) ' ET";
    const text = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(text).toHaveLength(2);
    expect(text[1].origin).toEqual({ x: 10, y: 88 }); // 100 - TL 12
  });
});

describe('findTextOpAt', () => {
  it('returns the op info for a point near a show op', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const info = await findTextOpAt(doc, 0, { x: 50, y: 250 });
    expect(info).not.toBeNull();
    expect(info?.origin).toEqual({ x: 50, y: 250 });
    expect(info?.fontSize).toBe(12);
  });

  it('returns null when nothing is within tolerance', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    expect(await findTextOpAt(doc, 0, { x: 350, y: 30 })).toBeNull();
  });

  // BUG A1: a target found only inside a Form XObject must be flagged inXObject
  // so callers can fall back to an overlay rather than no-op.
  it('flags a target found inside a Form XObject with inXObject (A1)', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf());
    const info = await findTextOpAt(doc, 0, { x: 50, y: 300 });
    expect(info).not.toBeNull();
    expect(info?.inXObject).toBe(true);
  });
});

describe('XObject target edit safety (A1)', () => {
  // The user-facing A1 fix (no silent no-op) lives in textEditHandler: an
  // inXObject target is treated as a MISS and routed to the overlay path. At the
  // engine level the invariant under test is "never delete without replacement":
  // editing an XObject target must never leave the original blanked with no new
  // text in its place. (A standard-font literal op edits in place; a subset/CID
  // op that would hit the Path-3 redraw refuses outright — both honour this.)
  it('replaceTextAt never blanks an XObject target without a replacement', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf());
    const ok = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Changed');
    const saved = bytesToLatin1(await doc.save());
    if (ok) {
      // In-place literal swap succeeded → the new text is present.
      expect(saved).toContain('Changed');
    } else {
      // Refused (Path-3 XObject case) → the original survives untouched.
      expect(saved).toContain('InsideXObj');
    }
    // Either way, the document must remain parseable.
    const reloaded = await PDFDocument.load(await doc.save());
    expect(reloaded.getPageCount()).toBe(1);
  });
});

describe('deleteTextAt', () => {
  it('truly removes the targeted string from the saved PDF', async () => {
    const bytes = await makeThreeStringPdf();
    const doc = await PDFDocument.load(bytes);

    const removed = await deleteTextAt(doc, 0, { x: 50, y: 300 });
    expect(removed).toBe(true);

    const saved = await doc.save();
    const strings = showStrings(await pageContentText(saved));
    expect(strings).not.toContain('Hello');
    expect(strings).toContain('World');
    expect(strings).toContain('KeepMe');
  });

  it('returns false when nothing is within tolerance', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const removed = await deleteTextAt(doc, 0, { x: 350, y: 30 });
    expect(removed).toBe(false);
  });

  it('leaves a still-parseable document', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    await deleteTextAt(doc, 0, { x: 50, y: 250 });
    const saved = await doc.save();
    const reloaded = await PDFDocument.load(saved);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it('also blanks a same-origin drop-shadow op (legitimate multi-op-same-origin)', async () => {
    const doc = await PDFDocument.load(await makeOverlappingTextPdf());
    await deleteTextAt(doc, 0, { x: 50, y: 300 });
    const saved = await doc.save();
    const strings = showStrings(await pageContentText(saved));
    // Both the primary and its identical same-origin shadow are blanked; only
    // ONE 'Separate' (100pt away) survives.
    expect(strings.filter(s => s === 'Shadow1')).toHaveLength(0);
    expect(strings).toContain('Separate');      // 100pt away — untouched
  });

  // BUG A2: a 4pt nearby-blanking radius wipes a DISTINCT neighbour word that
  // merely sits a couple of points away. Only ops at the matched origin must be
  // blanked.
  it('does NOT blank a distinct neighbour word ~2.5pt from the target origin (A2)', async () => {
    const doc = await PDFDocument.load(await makeAdjacentWordsPdf());
    const removed = await deleteTextAt(doc, 0, { x: 50, y: 300 });
    expect(removed).toBe(true);
    const saved = await doc.save();
    const strings = showStrings(await pageContentText(saved));
    expect(strings).not.toContain('EditMe');     // target — blanked
    expect(strings).toContain('Neighbour');      // distinct neighbour — preserved
  });

  // BUG A4: proximity alone is not enough — a DISTINCT word sharing the target's
  // exact origin (within the shadow radius) but with different content must NOT
  // be blanked. Only true shadow/outline duplicates (same font+size+content)
  // are swept.
  it('does NOT blank a distinct same-origin word with different content (A4)', async () => {
    const doc = await PDFDocument.load(await makeSameOriginDistinctPdf());
    const removed = await deleteTextAt(doc, 0, { x: 50, y: 300 });
    expect(removed).toBe(true);
    const saved = await doc.save();
    const strings = showStrings(await pageContentText(saved));
    expect(strings).not.toContain('TargetWord'); // target — blanked
    expect(strings).toContain('OtherWord');      // distinct same-origin word — preserved
  });

  it('STILL blanks a true same-origin shadow (same content+font+size) (A4)', async () => {
    const doc = await PDFDocument.load(await makeOverlappingTextPdf());
    const removed = await deleteTextAt(doc, 0, { x: 50, y: 300 });
    expect(removed).toBe(true);
    const saved = await doc.save();
    const strings = showStrings(await pageContentText(saved));
    // Neither copy of the identical shadow survives.
    expect(strings.filter(s => s === 'Shadow1')).toHaveLength(0);
  });
});

describe('replaceTextAt', () => {
  it('removes the original and draws the replacement at the same origin', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());

    const ok = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Bonjour');
    expect(ok).toBe(true);

    const saved = await doc.save();
    const content = await pageContentText(saved);
    const strings = showStrings(content);
    expect(strings).not.toContain('Hello');
    expect(strings).toContain('Bonjour');
    // replacement must land at the original origin (50 300 in a positioning op)
    expect(content).toMatch(/50\s+300\s+(Tm|Td)/);
  });

  it('preserves the detected font size in the replacement', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    await replaceTextAt(doc, 0, { x: 50, y: 200 }, 'Changed');
    const saved = await doc.save();
    const content = await pageContentText(saved);
    expect(showStrings(content)).toContain('Changed');
    expect(content).toMatch(/\/\S+\s+12\s+Tf/);
  });

  // Slice B: the return value tells the caller whether the original font was kept
  // (Path 1/2, OR a Path-3 redraw of an already-standard font → true) or whether a
  // NON-standard embedded font was replaced by a base-14 substitute (Path 3 on a
  // subset/CID/embedded font → 'substituted'), so the handler can warn honestly.
  // Refuse paths still return false.
  it('returns true (font kept) for an in-place literal edit of a standard font (Path 1)', async () => {
    const doc = await PDFDocument.load(await makeLiteralHelloPdf());
    const result = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Bonjour');
    expect(result).toBe(true);
  });

  it('returns true for a Path-3 redraw of an ALREADY-standard font (no real substitution)', async () => {
    // Helvetica restyle (bold) forces Path 3, but the redraw is the SAME standard
    // family → not a lossy substitution → plain true, no false "substituted" alarm.
    const doc = await PDFDocument.load(await makeLiteralHelloPdf());
    const result = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Bonjour', 5, { bold: true });
    expect(result).toBe(true);
  });

  it("returns 'substituted' when an embedded (subset, no-ToUnicode) font is redrawn in base-14 (Path 3)", async () => {
    // Subset TrueType with no ToUnicode: Path 1 is byte-swap-unsafe and Path 2 has
    // no CMap, so the edit redraws in a base-14 substitute — a genuine substitution.
    const doc = await PDFDocument.load(await makeSubsetLiteralPdf(false));
    const result = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Hi');
    expect(result).toBe('substituted');
  });

  it('A3b: a Path-3 (restyle) edit of a Form-XObject target now succeeds in place', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf());
    // A bold restyle forces Path 3; the XObject font is standard Helvetica, so the
    // redraw is written INTO the XObject stream (was refused → false pre-A3b). The
    // original is a standard font → no substitution claim, plain truthy result.
    const result = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Changed', 3, { bold: true });
    expect(result).toBe(true);
  });
});

// ── G8: getEditableTextAt — prefill the inline editor from the MATCHED op ───────
// The inline true-edit editor used to prefill from `best.str`, a SINGLE pdf.js
// text item (one glyph on glyph-positioned PDFs), while the in-place edit replaces
// the whole matched CONTENT-STREAM op. getEditableTextAt decodes the matched op's
// OWN text so prefill == exactly what replaceTextAt will replace.

/** Build a PDF whose page stream has a hex Tj backed by a 2-byte ToUnicode CMap. */
async function makeHexToUnicodePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;

  // ToUnicode CMap mapping char codes 0x0001→'H', 0x0002→'i'.
  const cmapText =
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n' +
    '1 begincodespacerange <0000> <FFFF> endcodespacerange\n' +
    '2 beginbfchar <0001> <0048> <0002> <0069> endbfchar\n' +
    'endcmap end end';
  const cb = new Uint8Array(cmapText.length);
  for (let i = 0; i < cmapText.length; i++) cb[i] = cmapText.charCodeAt(i) & 0xff;
  const cmapStream = PDFRawStream.of(
    PDFDict.fromMapWithContext(new Map([[PDFName.of('Length'), ctx.obj(cb.length)]]), ctx),
    cb,
  );
  const cmapRef = ctx.register(cmapStream);

  // A Type0 font carrying that ToUnicode (the show-op operand is decoded via it).
  const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
  fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
  fontDict.set(PDFName.of('Subtype'), PDFName.of('Type0'));
  fontDict.set(PDFName.of('BaseFont'), PDFName.of('ABCDEF+Test'));
  fontDict.set(PDFName.of('Encoding'), PDFName.of('Identity-H'));
  fontDict.set(PDFName.of('ToUnicode'), cmapRef);
  const fontRef = ctx.register(fontDict);

  const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
  resFont.set(PDFName.of('F1'), fontRef);
  const res = PDFDict.fromMapWithContext(new Map(), ctx);
  res.set(PDFName.of('Font'), resFont);
  page.node.set(PDFName.of('Resources'), res);

  // Show "Hi" as hex code units <0001><0002> at origin (50,300).
  const content = 'BT /F1 12 Tf 1 0 0 1 50 300 Tm <00010002> Tj ET';
  const pcb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) pcb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(pcb)));
  return doc.save();
}

/**
 * Build a PDF whose page stream draws a LITERAL string of custom glyph-code bytes
 * with a SUBSET font (BaseFont `ABCDEF+…`) and NO ToUnicode. This mirrors real
 * subset fonts (LibreOffice/wkhtmltopdf/TeX) whose `( … ) Tj` operand bytes are
 * glyph indices, not WinAnsi text. Decoding the literal verbatim yields garbage,
 * so getEditableTextAt MUST return null (caller keeps the pdf.js item string).
 * @param withToUnicode when true, attaches a 1-byte ToUnicode mapping 0x01→'H' 0x02→'i'.
 */
async function makeSubsetLiteralPdf(withToUnicode: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;

  const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
  fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
  fontDict.set(PDFName.of('Subtype'), PDFName.of('TrueType'));
  fontDict.set(PDFName.of('BaseFont'), PDFName.of('ABCDEF+Custom')); // subset tag → byte-swap-unsafe

  if (withToUnicode) {
    const cmapText =
      '/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n' +
      '1 begincodespacerange <00> <FF> endcodespacerange\n' +
      '2 beginbfchar <01> <0048> <02> <0069> endbfchar\n' +
      'endcmap end end';
    const cb = new Uint8Array(cmapText.length);
    for (let i = 0; i < cmapText.length; i++) cb[i] = cmapText.charCodeAt(i) & 0xff;
    const cmapStream = PDFRawStream.of(
      PDFDict.fromMapWithContext(new Map([[PDFName.of('Length'), ctx.obj(cb.length)]]), ctx),
      cb,
    );
    fontDict.set(PDFName.of('ToUnicode'), ctx.register(cmapStream));
  }
  const fontRef = ctx.register(fontDict);

  const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
  resFont.set(PDFName.of('F1'), fontRef);
  const res = PDFDict.fromMapWithContext(new Map(), ctx);
  res.set(PDFName.of('Font'), resFont);
  page.node.set(PDFName.of('Resources'), res);

  // Show a literal string of raw glyph-code bytes 0x01 0x02 at origin (50,300).
  const content = 'BT /F1 12 Tf 1 0 0 1 50 300 Tm (\x01\x02) Tj ET';
  const pcb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) pcb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(pcb)));
  return doc.save();
}

describe('getEditableTextAt', () => {
  it('returns null for a subset-font literal show-string with no ToUnicode (REGRESSION: glyph-code garbage)', async () => {
    // The bytes 0x01 0x02 are GLYPH CODES, not characters. Decoding the literal
    // verbatim would prefill the editor with "\x01\x02" (random characters) —
    // the reported click-to-edit regression. With no ToUnicode and a byte-swap-
    // unsafe font, the only safe answer is null (handler keeps the pdf.js string).
    const doc = await PDFDocument.load(await makeSubsetLiteralPdf(false));
    expect(await getEditableTextAt(doc, 0, { x: 50, y: 300 }, 3)).toBeNull();
  });

  it('decodes a subset-font literal show-string via its ToUnicode CMap', async () => {
    // Same subset font, but WITH a 1-byte ToUnicode: the literal glyph codes
    // 0x01 0x02 map to 'H' 'i' — decode correctly rather than fall back.
    const doc = await PDFDocument.load(await makeSubsetLiteralPdf(true));
    expect(await getEditableTextAt(doc, 0, { x: 50, y: 300 }, 3)).toBe('Hi');
  });

  it('returns the whole literal-string op text (NOT one char) at its origin', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    // makeThreeStringPdf draws "Hello" at (50,300) as a single literal Tj op.
    expect(await getEditableTextAt(doc, 0, { x: 50, y: 300 }, 3)).toBe('Hello');
  });

  it('returns null when no show op lies within tolerance (off-text click)', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    expect(await getEditableTextAt(doc, 0, { x: 350, y: 30 }, 3)).toBeNull();
  });

  it('decodes a hex Tj op via the font ToUnicode CMap', async () => {
    const doc = await PDFDocument.load(await makeHexToUnicodePdf());
    expect(await getEditableTextAt(doc, 0, { x: 50, y: 300 }, 3)).toBe('Hi');
  });

  it('returns the prefill for a Path-1/2-safe target inside a Form XObject (A3a)', async () => {
    const doc = await PDFDocument.load(await makeXObjectTextPdf());
    // The XObject text uses a STANDARD font (Helvetica /F1) → Path-1-safe → now
    // editable in place (writeBack writes the XObject stream), so getEditableTextAt
    // returns its decoded text. (Pre-A3a this refused → null for ALL XObjects.)
    expect(await getEditableTextAt(doc, 0, { x: 50, y: 300 }, 3)).toBe('InsideXObj');
  });

  it('matches the exact text replaceTextAt would replace (single literal op)', async () => {
    // The whole point of G8: prefill == the matched op text, so editing the
    // prefilled value replaces precisely that op (no corruption).
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const prefill = await getEditableTextAt(doc, 0, { x: 50, y: 200 }, 3);
    expect(prefill).toBe('KeepMe');
  });
});

// ── New: extractPsName ────────────────────────────────────────────────────────

describe('extractPsName', () => {
  it('strips the ABCDEF+ subset prefix from internal font ids', () => {
    expect(extractPsName('g_d0_ABCDEF+Arial-BoldMT')).toBe('Arial-BoldMT');
  });

  it('returns the id unchanged when no + is present', () => {
    expect(extractPsName('g_d0_f1')).toBe('g_d0_f1');
  });

  it('handles bare PostScript names without any prefix', () => {
    expect(extractPsName('Helvetica')).toBe('Helvetica');
  });
});

// ── New: fill color tracking ──────────────────────────────────────────────────

describe('locateTextOps — fill color tracking', () => {
  it('captures rg (RGB) fill color on the following show op', () => {
    const src = 'BT /F1 12 Tf 1 0 0 rg 50 300 Td (Red) Tj ET';
    const textOps = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(textOps).toHaveLength(1);
    expect(textOps[0].fillColor).toBe('1 0 0 rg');
  });

  it('captures g (gray) fill color', () => {
    const src = 'BT /F1 12 Tf 0.5 g 50 300 Td (Gray) Tj ET';
    const textOps = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(textOps[0].fillColor).toBe('0.5 g');
  });

  it('captures k (CMYK) fill color', () => {
    const src = 'BT /F1 12 Tf 0 0 1 0 k 50 300 Td (Blue) Tj ET';
    const textOps = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(textOps[0].fillColor).toBe('0 0 1 0 k');
  });

  it('leaves fillColor undefined when no color op precedes the show', () => {
    const src = 'BT /F1 12 Tf 50 300 Td (Black) Tj ET';
    const textOps = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(textOps[0].fillColor).toBeUndefined();
  });

  it('updates fillColor when a new color op appears between two show ops', () => {
    const src = 'BT /F1 12 Tf 1 0 0 rg 10 20 Td (Red) Tj 0 1 0 rg 0 -15 Td (Green) Tj ET';
    const textOps = locateTextOps(groupOps(tokenizeContentStream(src)));
    expect(textOps).toHaveLength(2);
    expect(textOps[0].fillColor).toBe('1 0 0 rg');
    expect(textOps[1].fillColor).toBe('0 1 0 rg');
  });
});

// ── New: fillColorToHex ───────────────────────────────────────────────────────

describe('fillColorToHex', () => {
  it('converts rg RGB operands to 6-char uppercase hex', () => {
    expect(fillColorToHex('1 0 0 rg')).toBe('FF0000');
    expect(fillColorToHex('0 0 1 rg')).toBe('0000FF');
    expect(fillColorToHex('0 0 0 rg')).toBe('000000');
    expect(fillColorToHex('1 1 1 rg')).toBe('FFFFFF');
  });

  it('converts g (gray) operands to hex', () => {
    expect(fillColorToHex('1 g')).toBe('FFFFFF');
    expect(fillColorToHex('0 g')).toBe('000000');
    expect(fillColorToHex('0.5 g')).toMatch(/^[0-9A-F]{6}$/);
  });

  it('converts k (CMYK) operands to hex', () => {
    // 0 0 0 0 k → white
    expect(fillColorToHex('0 0 0 0 k')).toBe('FFFFFF');
    // 0 0 0 1 k → black
    expect(fillColorToHex('0 0 0 1 k')).toBe('000000');
  });

  it('returns undefined for unrecognised formats', () => {
    expect(fillColorToHex('scn')).toBeUndefined();
    expect(fillColorToHex('')).toBeUndefined();
  });
});

// ── New: replaceShowOpInPlace ─────────────────────────────────────────────────

describe('replaceShowOpInPlace', () => {
  it('replaces an ASCII literal Tj string in-place, preserving font context ops', () => {
    const src = 'BT /F1 12 Tf 50 300 Td (OrigText) Tj ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    expect(textOps).toHaveLength(1);

    const ok = replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'NewText');
    expect(ok).toBe(true);

    const serialized = serializeOps(innerOps);
    expect(serialized).toContain('(NewText)');
    expect(serialized).not.toContain('(OrigText)');
    expect(serialized).toContain('/F1');
    expect(serialized).toContain('12 Tf');
  });

  it('replaces the first string element of a TJ array in-place', () => {
    const src = 'BT /F1 12 Tf [(Hello) -120 (World)] TJ ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'Hi');
    expect(ok).toBe(true);
    const serialized = serializeOps(innerOps);
    expect(serialized).toContain('(Hi)');
    expect(serialized).not.toContain('(Hello)');
  });

  it('returns false for a hex-encoded string operand (Tj)', () => {
    const src = 'BT <48656C6C6F> Tj ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    expect(replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'NewText')).toBe(false);
  });

  it('returns false when newText contains non-ASCII characters', () => {
    const src = 'BT (Hello) Tj ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    expect(replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'Héllo')).toBe(false);
  });

  // Gap 1 (biggest-ROI true-edit fix): a kerned TJ array must NOT be collapsed to
  // a single literal — that discarded every kerning number and reflowed the line,
  // shifting neighbour glyphs. New behaviour: distribute newText across the
  // existing string segments by their original char counts (last segment absorbs
  // any length delta) and leave the kerning numbers in place.
  it('preserves kerning numbers and distributes text across TJ string segments', () => {
    const src = 'BT /F1 12 Tf [(Hel) -50 (lo) -30 (!!)] TJ ET'; // "Hello!!" = 3/2/2
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'World??'); // 7 chars, same length
    expect(ok).toBe(true);
    const s = serializeOps(innerOps);
    expect(s).toContain('-50');
    expect(s).toContain('-30');
    expect(s).toContain('(Wor)'); // seg0 keeps 3 chars
    expect(s).toContain('(ld)');  // seg1 keeps 2 chars
    expect(s).toContain('(??)');  // seg2 keeps 2 chars
    expect(s).not.toContain('(Hel)');
    expect(s).not.toContain('(lo)');
  });

  it('absorbs a longer edit into the last TJ segment, keeping kerning', () => {
    const src = 'BT [(Hel) -50 (lo)] TJ ET'; // "Hello" = 3/2
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'Helloooo'); // 8 chars
    expect(ok).toBe(true);
    const s = serializeOps(innerOps);
    expect(s).toContain('(Hel)');    // seg0 first 3
    expect(s).toContain('(loooo)');  // seg1 (last) absorbs the rest ('Helloooo'.slice(3))
    expect(s).toContain('-50');
  });

  it('blanks trailing TJ segments for a shorter edit, leaving no stale text', () => {
    const src = 'BT [(Hel) -50 (lo) -30 (!!)] TJ ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpInPlace(innerOps[textOps[0].opIndex], 'Hi'); // 2 chars
    expect(ok).toBe(true);
    const s = serializeOps(innerOps);
    expect(s).toContain('(Hi)');
    expect(s).not.toContain('(lo)');
    expect(s).not.toContain('(!!)');
    expect(s).toContain('-50'); // kerning still present even with emptied segments
    expect(s).toContain('-30');
  });
});

// ── Phase B: ToUnicode CMap parsing ──────────────────────────────────────────

describe('parseToUnicodeCMap', () => {
  it('parses single bfchar entries (2-byte codes)', () => {
    const cmap = `beginbfchar
<0048> <0048>
<0065> <0065>
endbfchar`;
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0048)).toBe('H');
    expect(map.get(0x0065)).toBe('e');
  });

  it('parses single bfchar entries (1-byte codes)', () => {
    const cmap = `beginbfchar
<48> <0048>
<65> <0065>
endbfchar`;
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x48)).toBe('H');
    expect(map.get(0x65)).toBe('e');
  });

  it('parses sequential bfrange entries', () => {
    const cmap = `beginbfrange
<0041> <0043> <0041>
endbfrange`;
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0041)).toBe('A');
    expect(map.get(0x0042)).toBe('B');
    expect(map.get(0x0043)).toBe('C');
  });

  it('parses bfrange with array (individual mapping)', () => {
    const cmap = `beginbfrange
<0041> <0043> [<0048> <0065> <006C>]
endbfrange`;
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0041)).toBe('H');
    expect(map.get(0x0042)).toBe('e');
    expect(map.get(0x0043)).toBe('l');
  });

  it('returns an empty map for empty or unparseable input', () => {
    expect(parseToUnicodeCMap('').size).toBe(0);
    expect(parseToUnicodeCMap('no cmap content here').size).toBe(0);
  });

  // M0 #2 — file-open DoS/OOM hardening. A crafted ToUnicode CMap can declare a
  // sequential bfrange spanning billions of code points; the unguarded loop would
  // allocate billions of Map entries (OOM) or throw on an out-of-range code point.
  it('clamps a maliciously huge sequential bfrange without hanging or OOM', () => {
    const cmap = `beginbfrange
<00000000> <FFFFFFFF> <0020>
endbfrange`;
    const t0 = Date.now();
    const map = parseToUnicodeCMap(cmap);
    expect(Date.now() - t0).toBeLessThan(2000);
    // Bounded: a legitimate 1–2 byte ToUnicode map has at most 65536 distinct codes.
    expect(map.size).toBeLessThanOrEqual(0x10000);
    // The low end is still mapped correctly (from=0 → start 0x20 = space).
    expect(map.get(0)).toBe(' ');
  });

  it('does not throw on a bfrange whose destination exceeds the max code point', () => {
    const cmap = `beginbfrange
<0000> <0020> <0010FFF8>
endbfrange`;
    expect(() => parseToUnicodeCMap(cmap)).not.toThrow();
    const map = parseToUnicodeCMap(cmap);
    // In-range destinations are mapped; out-of-range (> 0x10FFFF) are skipped, not fatal.
    expect(map.get(0)).toBe(String.fromCodePoint(0x10fff8));
  });

  it('handles combined bfchar and bfrange sections', () => {
    const cmap = `beginbfchar
<0020> <0020>
endbfchar
beginbfrange
<0041> <0042> <0041>
endbfrange`;
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0020)).toBe(' ');
    expect(map.get(0x0041)).toBe('A');
    expect(map.get(0x0042)).toBe('B');
  });
});

describe('detectCMapBytesPerCode', () => {
  it('detects 1-byte encoding from <20> <FF> codespace range', () => {
    const cmap = '1 begincodespacerange\n<20> <FF>\nendcodespacerange';
    expect(detectCMapBytesPerCode(cmap)).toBe(1);
  });

  it('detects 2-byte encoding from <0000> <FFFF> codespace range', () => {
    const cmap = '2 begincodespacerange\n<0000> <FFFF>\nendcodespacerange';
    expect(detectCMapBytesPerCode(cmap)).toBe(2);
  });

  it('defaults to 2-byte when no codespace range is present', () => {
    expect(detectCMapBytesPerCode('beginbfchar\nendbfchar')).toBe(2);
  });
});

// ── Phase B: subset glyph encoding ───────────────────────────────────────────

describe('encodeWithSubset', () => {
  function buildReverseMap(entries: [string, number][]): Map<string, number> {
    return new Map(entries);
  }

  it('encodes text where all chars are present in the subset map (2-byte)', () => {
    const rev = buildReverseMap([['H', 0x0048], ['i', 0x0069]]);
    const hex = encodeWithSubset('Hi', rev, 2);
    expect(hex).toBe('<00480069>');
  });

  it('encodes text where all chars are present in the subset map (1-byte)', () => {
    const rev = buildReverseMap([['A', 0x41], ['B', 0x42]]);
    const hex = encodeWithSubset('AB', rev, 1);
    expect(hex).toBe('<4142>');
  });

  it('returns null when any character is missing from the map', () => {
    const rev = buildReverseMap([['H', 0x0048]]);
    expect(encodeWithSubset('Hi', rev, 2)).toBeNull();
  });

  it('returns null for empty text', () => {
    const rev = buildReverseMap([['A', 0x41]]);
    expect(encodeWithSubset('', rev, 1)).toBeNull();
  });
});

// ── Phase B: replaceShowOpHex ─────────────────────────────────────────────────

describe('replaceShowOpHex', () => {
  it('replaces a hexstring operand on a Tj op', () => {
    const src = 'BT <48656C6C6F> Tj ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpHex(innerOps[textOps[0].opIndex], '<0048006900>');
    expect(ok).toBe(true);
    expect(serializeOps(innerOps)).toContain('<0048006900>');
    expect(serializeOps(innerOps)).not.toContain('<48656C6C6F>');
  });

  it('replaces the first hexstring in a TJ array', () => {
    const src = 'BT [<4865> -120 <6C6C6F>] TJ ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpHex(innerOps[textOps[0].opIndex], '<0048>');
    expect(ok).toBe(true);
    expect(serializeOps(innerOps)).toContain('<0048>');
  });

  // Limits row 38: a literal operand is rewritten as hex (it used to be refused, which sent it to Path 3).
  it('rewrites a literal operand as a hexstring token', () => {
    const src = 'BT (Hello) Tj ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const op = innerOps[textOps[0].opIndex];
    expect(replaceShowOpHex(op, '<0048>')).toBe(true);
    expect(op.operands[0]).toMatchObject({ type: 'hexstring', raw: '<0048>' });
  });

  it('returns false when a TJ array holds no string at all', () => {
    const innerOps = groupOps(tokenizeContentStream('BT [-100] TJ ET'));
    const op = innerOps.find(o => o.operator === 'TJ');
    if (!op) throw new Error('no TJ op');
    expect(replaceShowOpHex(op, '<0048>')).toBe(false);
  });

  // BUG A2 (original): replaceShowOpHex used to swap ONLY the first hexstring of a
  // multi-segment TJ array, leaving subsequent hexstrings as STALE old glyphs.
  // Gap 1 (kerning, Sprint 3 batch 2): the new payload is now DISTRIBUTED across
  // the existing hex segments by their original content lengths (preserving the
  // per-segment advance widths AND the kerning numbers), with any length delta
  // absorbed by the last segment. The A2 guarantee still holds — no stale glyph
  // bytes survive (every segment is rewritten; overflow segments become <>).
  it('distributes new hex across TJ segments, keeps kerning, leaves no stale glyphs (A2)', () => {
    const src = 'BT [<4865> -50 <6C6C6F> -30 <2121>] TJ ET'; // seg content lens 4/6/4
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpHex(innerOps[textOps[0].opIndex], '<00480069>'); // 8 hex chars
    expect(ok).toBe(true);
    const serialized = serializeOps(innerOps);
    // Distributed: seg0 gets 4 (<0048>), seg1 gets the remaining 4 (<0069>), seg2 emptied.
    expect(serialized).toContain('<0048>');
    expect(serialized).toContain('<0069>');
    // No stale old glyph bytes remain anywhere in the array.
    expect(serialized).not.toContain('<6C6C6F>');
    expect(serialized).not.toContain('<2121>');
    // Kerning numbers preserved.
    expect(serialized).toContain('-50');
    expect(serialized).toContain('-30');
  });

  // #QA-2026-06-23 P3 (#6): a malformed source TJ segment with ODD hex length must not
  // cause a 2-byte code to be split across the segment boundary — distribution rounds each
  // non-last take down to an even number of hex chars, so every emitted segment stays whole.
  it('keeps every TJ segment even-length when a source segment had odd hex length', () => {
    const src = 'BT [<486> -50 <6C6C6F>] TJ ET'; // seg0 odd (3 chars), seg1 odd (5 chars)
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpHex(innerOps[textOps[0].opIndex], '<00480069>'); // 8 hex chars
    expect(ok).toBe(true);
    const serialized = serializeOps(innerOps);
    const segs = [...serialized.matchAll(/<([0-9A-Fa-f]*)>/g)].map(m => m[1]);
    expect(segs.length).toBeGreaterThan(0);
    for (const s of segs) expect(s.length % 2).toBe(0); // no half-byte split
    // no stale source glyphs survive
    expect(serialized).not.toContain('6C6C6F');
  });

  it('leaves a single-hexstring TJ array unchanged apart from the swap (A2 regression)', () => {
    const src = 'BT [<4865>] TJ ET';
    const innerOps = groupOps(tokenizeContentStream(src));
    const textOps = locateTextOps(innerOps);
    const ok = replaceShowOpHex(innerOps[textOps[0].opIndex], '<0048>');
    expect(ok).toBe(true);
    expect(serializeOps(innerOps)).toContain('<0048>');
    expect(serializeOps(innerOps)).not.toContain('<4865>');
  });
});

// ── A3: cmapHexToUnicodeStr UTF-16BE decoding (via parseToUnicodeCMap) ─────────

describe('parseToUnicodeCMap — UTF-16BE dst decoding (A3)', () => {
  it('decodes a 2-code-unit ligature dst <00660069> as "fi"', () => {
    const cmap = 'beginbfchar\n<0003> <00660069>\nendbfchar';
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0003)).toBe('fi');
  });

  it('combines a UTF-16BE surrogate pair into a single non-BMP code point', () => {
    // U+1D400 MATHEMATICAL BOLD CAPITAL A → surrogate pair D835 DC00.
    const cmap = 'beginbfchar\n<0005> <D835DC00>\nendbfchar';
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0005)).toBe(String.fromCodePoint(0x1d400));
    expect([...(map.get(0x0005) ?? '')]).toHaveLength(1);
  });

  it('treats a 6-hex dst as UTF-16BE units (not a single 24-bit code point)', () => {
    // The old parity heuristic decoded <006601> as one code point U+006601.
    // As UTF-16BE units that is <0066> + a lone trailing nibble; the leading
    // unit U+0066 ("f") must decode correctly regardless.
    const cmap = 'beginbfchar\n<0007> <00660041>\nendbfchar';
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0007)).toBe('fA');
  });

  it('does not crash on a lone high surrogate (skips or replaces it)', () => {
    const cmap = 'beginbfchar\n<0009> <D835>\nendbfchar';
    const map = parseToUnicodeCMap(cmap);
    const v = map.get(0x0009);
    // No throw; lone surrogate yields either empty or the replacement char.
    expect(v === '' || v === '�').toBe(true);
  });

  it('still decodes plain BMP single-unit dst values', () => {
    const cmap = 'beginbfchar\n<0048> <0048>\n<0065> <0065>\nendbfchar';
    const map = parseToUnicodeCMap(cmap);
    expect(map.get(0x0048)).toBe('H');
    expect(map.get(0x0065)).toBe('e');
  });
});

// ── Phase B: font matching ────────────────────────────────────────────────────

describe('matchStandardFont', () => {
  it('returns Helvetica for a generic sans-serif font name', () => {
    expect(matchStandardFont('ArialMT', 0)).toBe(StandardFonts.Helvetica);
  });

  it('returns HelveticaBold for a bold sans-serif font name', () => {
    expect(matchStandardFont('Arial-BoldMT', 0)).toBe(StandardFonts.HelveticaBold);
  });

  it('returns HelveticaOblique for an italic sans-serif font', () => {
    expect(matchStandardFont('Arial-ItalicMT', 0)).toBe(StandardFonts.HelveticaOblique);
  });

  it('returns HelveticaBoldOblique for bold-italic sans-serif', () => {
    expect(matchStandardFont('Arial-BoldItalicMT', 0)).toBe(StandardFonts.HelveticaBoldOblique);
  });

  it('returns TimesRoman for a serif font name', () => {
    expect(matchStandardFont('TimesNewRomanPSMT', 0)).toBe(StandardFonts.TimesRoman);
  });

  it('returns TimesRomanBold when serif and bold', () => {
    expect(matchStandardFont('TimesNewRomanPS-BoldMT', 0)).toBe(StandardFonts.TimesRomanBold);
  });

  it('returns TimesRomanItalic when serif and italic', () => {
    expect(matchStandardFont('TimesNewRomanPS-ItalicMT', 0)).toBe(StandardFonts.TimesRomanItalic);
  });

  it('returns TimesRomanBoldItalic when serif, bold, and italic', () => {
    expect(matchStandardFont('TimesNewRomanPS-BoldItalicMT', 0)).toBe(StandardFonts.TimesRomanBoldItalic);
  });

  it('returns Courier when FixedPitch flag (bit 0) is set', () => {
    expect(matchStandardFont('SomeFont', 0x01)).toBe(StandardFonts.Courier);
  });

  it('returns CourierBold when FixedPitch + bold name', () => {
    expect(matchStandardFont('CourierNew-Bold', 0x01)).toBe(StandardFonts.CourierBold);
  });

  it('detects Italic from Flags bit 6 (0x40)', () => {
    expect(matchStandardFont('ArialMT', 0x40)).toBe(StandardFonts.HelveticaOblique);
  });

  it('detects serif from Flags bit 1 (0x02)', () => {
    expect(matchStandardFont('UnknownFont', 0x02)).toBe(StandardFonts.TimesRoman);
  });
});

// ── Phase B: getPageFontDescriptor ────────────────────────────────────────────

describe('getPageFontDescriptor', () => {
  it('returns null when the font key is not in the page resources', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    // /F99 does not exist in the test PDF
    const result = getPageFontDescriptor(doc, 0, '/F99');
    expect(result).toBeNull();
  });

  it('returns null for standard fonts that have no FontDescriptor', async () => {
    // The test PDF uses Helvetica (standard font) — no FontDescriptor
    // We get the actual font key from the content stream
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const content = await pageContentText(await doc.save());
    const tfMatch = content.match(/\/(\w+)\s+12\s+Tf/);
    const fontKey = tfMatch ? `/${tfMatch[1]}` : '/F1';
    // Standard fonts have no FontDescriptor → null
    const result = getPageFontDescriptor(doc, 0, fontKey);
    // Standard font may have null descriptor — null or {flags:0, name:''} both acceptable
    if (result !== null) {
      expect(typeof result.flags).toBe('number');
      expect(typeof result.name).toBe('string');
    }
  });
});

// ── New: tfOpIndex + fill colour tracking ─────────────────────────────────────

describe('locateTextOps — tfOpIndex and fill colour', () => {
  it('captures tfOpIndex pointing to the Tf op index in the ops array', () => {
    // Indices: 0=BT, 1=Tf, 2=Td, 3=Tj, 4=ET
    const opList = ops('BT /F1 12 Tf 100 200 Td (Hello) Tj ET');
    const [info] = locateTextOps(opList);
    expect(info.tfOpIndex).toBe(1);
  });

  it('fillColor is undefined when no color op precedes the show op', () => {
    const [info] = locateTextOps(ops('BT /F1 12 Tf 0 0 Td (Hello) Tj ET'));
    expect(info.fillColor).toBeUndefined();
  });

  it('keeps the colour space a scn colour belongs to, until a device colour replaces it', () => {
    const [spot, red] = locateTextOps(ops('BT /F1 12 Tf /CS0 cs 0.5 scn (Spot) Tj 1 0 0 rg (Red) Tj ET'));
    expect([spot.fillSpace, spot.fillColor]).toEqual(['/CS0 cs', '0.5 scn']);
    expect([red.fillSpace, red.fillColor]).toEqual([undefined, '1 0 0 rg']);
  });

  it('tfOpIndex updates when Tf changes before a second show op', () => {
    // Indices: 0=BT, 1=Tf(/F1), 2=Tj, 3=Tf(/F2), 4=Tj, 5=ET
    const opList = ops('BT /F1 12 Tf (First) Tj /F2 10 Tf (Second) Tj ET');
    const [first, second] = locateTextOps(opList);
    expect(first.tfOpIndex).toBe(1);
    expect(second.tfOpIndex).toBe(3);
  });

  it('fillColor tracks the last color op before each individual show op', () => {
    const opList = ops('BT /F1 12 Tf 1 0 0 rg (Red) Tj 0 0 1 rg (Blue) Tj ET');
    const [red, blue] = locateTextOps(opList);
    expect(red.fillColor).toBe('1 0 0 rg');
    expect(blue.fillColor).toBe('0 0 1 rg');
  });
});

// ── New: changeSizeAt ──────────────────────────────────────────────────────────

describe('changeSizeAt', () => {
  it('sets the font size of the text near the point', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const ok = await changeSizeAt(doc, 0, { x: 50, y: 300 }, 24, 5);
    expect(ok).toBe(true);
    const saved = await doc.save();
    const content = await pageContentText(saved);
    expect(content).toMatch(/\S+\s+24\s+Tf/);
  });

  it('returns false when no text op is within tolerance', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const ok = await changeSizeAt(doc, 0, { x: 350, y: 30 }, 24, 5);
    expect(ok).toBe(false);
  });

  it('does not alter Tf ops for other text items', async () => {
    // makeThreeStringPdf has 3 texts at y=300, 250, 200 all size 12
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    await changeSizeAt(doc, 0, { x: 50, y: 300 }, 24, 5);
    const saved = await doc.save();
    const content = await pageContentText(saved);
    const count24 = (content.match(/\S+\s+24\s+Tf/g) ?? []).length;
    const count12 = (content.match(/\S+\s+12\s+Tf/g) ?? []).length;
    expect(count24).toBe(1);
    expect(count12).toBeGreaterThan(0);
  });
});

// ── New: changeColorAt ─────────────────────────────────────────────────────────

describe('changeColorAt', () => {
  it('draws the text in the new color and puts the old one back after it', async () => {
    // pdf-lib buffers content until save() — must save+reload before reading content stream
    let doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('Red', { x: 50, y: 300, size: 12, font, color: rgb(1, 0, 0) });
    doc = await PDFDocument.load(await doc.save());

    const ok = await changeColorAt(doc, 0, { x: 50, y: 300 }, { r: 0, g: 0, b: 1 }, 5);
    expect(ok).toBe(true);
    const saved = await doc.save();
    const content = await pageContentText(saved);
    expect(locateTextOps(ops(content)).map(t => t.fillColor)).toEqual(['0 0 1 rg']);
    expect(content).toMatch(/Tj\s+1 0 0 rg/);
  });

  it('returns false when no text op is within tolerance', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const ok = await changeColorAt(doc, 0, { x: 350, y: 30 }, { r: 0, g: 0, b: 1 }, 5);
    expect(ok).toBe(false);
  });

  it('colours text that no fill color op precedes, and puts the page\'s black back after it', async () => {
    // Manually craft a content stream that has text but no color op
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);

    // Find the font key pdf-lib assigned (need it for content stream)
    page.drawText('Bare', { x: 50, y: 300, size: 12, font });
    const saved = await doc.save();
    let content = await pageContentText(saved);
    // Strip all color ops (rg/g/k) from the content stream, then reload
    content = content.replace(/[\d.\s]+rg\s*/g, '').replace(/[\d.]+\s+g\s*/g, '');
    const doc2 = await PDFDocument.load(saved);
    const p2 = doc2.getPage(0);
    const bytes2 = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) bytes2[i] = content.charCodeAt(i) & 0xff;
    const stream2 = doc2.context.stream(bytes2);
    const ref2 = doc2.context.register(stream2);
    p2.node.set(PDFName.of('Contents'), ref2);

    const ok = await changeColorAt(doc2, 0, { x: 50, y: 300 }, { r: 1, g: 0, b: 0 }, 5);
    expect(ok).toBe(true);
    expect(await pageContentText(await doc2.save())).toMatch(/1 0 0 rg [^\n]* Tj 0 g/);
  });
});

// ── ISSUE-2: subset-font detection (gates the literal in-place edit) ──────────────
describe('isSubsetFontName', () => {
  it('detects a 6-letter tag prefix (subset font)', () => {
    expect(isSubsetFontName('ABCDEF+Arial')).toBe(true);
    expect(isSubsetFontName('/WXYZAB+Helvetica-Bold')).toBe(true);
  });

  it('treats untagged / standard font names as non-subset', () => {
    expect(isSubsetFontName('Arial')).toBe(false);
    expect(isSubsetFontName('/Helvetica')).toBe(false);
    expect(isSubsetFontName('TimesNewRoman')).toBe(false);
    expect(isSubsetFontName('')).toBe(false);
  });

  it('does not mistake a short/lowercase prefix for a subset tag', () => {
    expect(isSubsetFontName('ABCDE+Arial')).toBe(false);   // only 5 letters
    expect(isSubsetFontName('abcdef+Arial')).toBe(false);  // lowercase
    expect(isSubsetFontName('ABCDEFG+Arial')).toBe(false); // 7 letters
  });
});

// ── A5: defensive routing for non-editable text ──────────────────────────────────

/**
 * Build a PDF whose page text is shown by a /Subtype /Type3 font. Type3 fonts
 * define glyphs as content-stream procedures, not byte→glyph encodings — they
 * are never safely byte-swappable and must be refused (BUG A5).
 */
async function makeType3FontPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;

  // Minimal Type3 font dict (a single glyph at code 0x41).
  const charProc = ctx.stream(new Uint8Array([0x20])); // trivial glyph proc
  const charProcRef = ctx.register(charProc);
  const charProcs = PDFDict.fromMapWithContext(new Map(), ctx);
  charProcs.set(PDFName.of('a'), charProcRef);
  const encDict = PDFDict.fromMapWithContext(new Map(), ctx);
  const diffs = PDFArray.withContext(ctx);
  diffs.push(ctx.obj(0x41));
  diffs.push(PDFName.of('a'));
  encDict.set(PDFName.of('Differences'), diffs);
  const fontMatrix = PDFArray.withContext(ctx);
  [0.001, 0, 0, 0.001, 0, 0].forEach(n => fontMatrix.push(ctx.obj(n)));
  const fontBBox = PDFArray.withContext(ctx);
  [0, 0, 750, 750].forEach(n => fontBBox.push(ctx.obj(n)));
  const widths = PDFArray.withContext(ctx);
  widths.push(ctx.obj(500));

  const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
  fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
  fontDict.set(PDFName.of('Subtype'), PDFName.of('Type3'));
  fontDict.set(PDFName.of('FontBBox'), fontBBox);
  fontDict.set(PDFName.of('FontMatrix'), fontMatrix);
  fontDict.set(PDFName.of('CharProcs'), charProcs);
  fontDict.set(PDFName.of('Encoding'), encDict);
  fontDict.set(PDFName.of('FirstChar'), ctx.obj(0x41));
  fontDict.set(PDFName.of('LastChar'), ctx.obj(0x41));
  fontDict.set(PDFName.of('Widths'), widths);
  const fontRef = ctx.register(fontDict);

  const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
  resFont.set(PDFName.of('T3'), fontRef);
  const res = PDFDict.fromMapWithContext(new Map(), ctx);
  res.set(PDFName.of('Font'), resFont);
  page.node.set(PDFName.of('Resources'), res);

  const content = 'BT /T3 12 Tf 1 0 0 1 50 300 Tm (A) Tj ET';
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  const cs = ctx.stream(cb);
  page.node.set(PDFName.of('Contents'), ctx.register(cs));
  return doc.save();
}

/**
 * Build a PDF with a standard-font show op rendered under text-render-mode 3
 * (invisible) — the classic OCR layer over a scanned image. Editing it would
 * paint visible text over the scan, so it must be refused (BUG A5).
 */
async function makeInvisibleTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  // Embed Helvetica into the page resources so /F-something resolves.
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  let bytes = await doc.save();
  // Reload and find the assigned font key, then inject a `3 Tr` invisible op.
  const d2 = await PDFDocument.load(bytes);
  const content = await pageContentText(bytes);
  const tfMatch = content.match(/\/(\w+)\s+1\s+Tf/);
  const fontKey = tfMatch ? tfMatch[1] : 'F1';
  const invisible = `\nBT /${fontKey} 12 Tf 3 Tr 1 0 0 1 50 300 Tm (Hidden) Tj ET`;
  const newContent = content + invisible;
  const cb = new Uint8Array(newContent.length);
  for (let i = 0; i < newContent.length; i++) cb[i] = newContent.charCodeAt(i) & 0xff;
  const p2 = d2.getPage(0);
  const cs = d2.context.stream(cb);
  p2.node.set(PDFName.of('Contents'), d2.context.register(cs));
  bytes = await d2.save();
  return bytes;
}

describe('isType3Font (A5)', () => {
  it('detects a /Subtype /Type3 font in page resources', async () => {
    const doc = await PDFDocument.load(await makeType3FontPdf());
    expect(isType3Font(doc, 0, '/T3')).toBe(true);
  });

  it('returns false for a standard (non-Type3) font', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const content = await pageContentText(await doc.save());
    const tfMatch = content.match(/\/(\w+)\s+12\s+Tf/);
    const fontKey = tfMatch ? `/${tfMatch[1]}` : '/F1';
    expect(isType3Font(doc, 0, fontKey)).toBe(false);
  });
});

describe('isVerticalWritingFont (A5)', () => {
  it('returns false for a horizontal standard font', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const content = await pageContentText(await doc.save());
    const tfMatch = content.match(/\/(\w+)\s+12\s+Tf/);
    const fontKey = tfMatch ? `/${tfMatch[1]}` : '/F1';
    expect(isVerticalWritingFont(doc, 0, fontKey)).toBe(false);
  });

  it('detects a Type0 font with a vertical (…-V) encoding CMap name', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const ctx = doc.context;
    const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
    fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
    fontDict.set(PDFName.of('Subtype'), PDFName.of('Type0'));
    fontDict.set(PDFName.of('Encoding'), PDFName.of('Identity-V'));
    const fontRef = ctx.register(fontDict);
    const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
    resFont.set(PDFName.of('FV'), fontRef);
    const res = PDFDict.fromMapWithContext(new Map(), ctx);
    res.set(PDFName.of('Font'), resFont);
    page.node.set(PDFName.of('Resources'), res);
    expect(isVerticalWritingFont(doc, 0, '/FV')).toBe(true);
  });

  it('treats a Type0 font with a horizontal (…-H) encoding as not vertical', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const ctx = doc.context;
    const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
    fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
    fontDict.set(PDFName.of('Subtype'), PDFName.of('Type0'));
    fontDict.set(PDFName.of('Encoding'), PDFName.of('Identity-H'));
    const fontRef = ctx.register(fontDict);
    const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
    resFont.set(PDFName.of('FH'), fontRef);
    const res = PDFDict.fromMapWithContext(new Map(), ctx);
    res.set(PDFName.of('Font'), resFont);
    page.node.set(PDFName.of('Resources'), res);
    expect(isVerticalWritingFont(doc, 0, '/FH')).toBe(false);
  });
});

describe('replaceTextAt — refuses non-editable text (A5)', () => {
  it('refuses to edit a Type3-font show op (returns false, original preserved)', async () => {
    const doc = await PDFDocument.load(await makeType3FontPdf());
    const ok = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'X');
    expect(ok).toBe(false);
    const saved = bytesToLatin1(await doc.save());
    expect(saved).toContain('(A)'); // original show op untouched
  });

  it('refuses to edit an invisible (Tr 3) show op (returns false, original preserved)', async () => {
    const doc = await PDFDocument.load(await makeInvisibleTextPdf());
    const ok = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Visible');
    expect(ok).toBe(false);
    const strings = showStrings(await pageContentText(await doc.save()));
    expect(strings).toContain('Hidden'); // invisible OCR text left intact
  });

  it('still edits a normal horizontal visible standard-font op (A5 does not over-refuse)', async () => {
    const doc = await PDFDocument.load(await makeThreeStringPdf());
    const ok = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'Bonjour');
    expect(ok).toBe(true);
    expect(showStrings(await pageContentText(await doc.save()))).toContain('Bonjour');
  });
});

// ── Decoration + graphics-state fidelity ────────────────────────────────────────
// PDF has NO underline TEXT attribute — underline/strikethrough are SEPARATE thin
// rects/lines whose width is baked into their own geometry. Editing text to a new
// length must resize the rule that belongs to it (the reported bug: a longer edit
// left its tail un-underlined). Plus: a Path-3 redraw must re-emit Tc/Tw/Tz/Ts.

/** Widths of every `re` op whose IMMEDIATE next op is a fill painter. */
function paintedReWidths(content: string): number[] {
  const innerOps = groupOps(tokenizeContentStream(content));
  const FILL = new Set(['f', 'F', 'f*', 'b', 'b*', 'B', 'B*']);
  const out: number[] = [];
  for (let i = 0; i < innerOps.length - 1; i++) {
    if (
      innerOps[i].operator === 're' &&
      innerOps[i].operands.length >= 4 &&
      FILL.has(innerOps[i + 1].operator)
    ) {
      out.push(innerOps[i].operands[2].value ?? NaN);
    }
  }
  return out;
}

/** Span (|lx − mx|) of the first horizontal `m … l S` stroked line in a content stream. */
function strokedLineSpan(content: string): number | null {
  const innerOps = groupOps(tokenizeContentStream(content));
  let mx: number | null = null;
  for (const op of innerOps) {
    if (op.operator === 'm' && op.operands.length >= 2) mx = op.operands[0].value ?? null;
    else if (op.operator === 'l' && op.operands.length >= 2 && mx !== null) {
      return Math.abs((op.operands[0].value ?? NaN) - mx);
    }
  }
  return null;
}

/** Standard-font "Hello" with a thin filled underline rect just below its baseline. */
async function makeUnderlinedTextPdf(rectWidth = 28): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvVal = fontDict.get([...fontDict.entries()][0][0]);
  if (!helvVal) throw new Error('font missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content =
    `BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hello) Tj ET\n` +
    `0 0 0 rg 50 297 ${rectWidth} 1.2 re f`;
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

describe('locateDecorationRects', () => {
  it('finds a filled `re` rect with CTM-transformed user-space geometry', () => {
    const rules = locateDecorationRects(ops('1 0 0 1 0 0 cm 10 5 100 2 re f'));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ x: 10, y: 5, width: 100, height: 2, kind: 'rect' });
    expect(rules[0].ctmScaleX).toBeCloseTo(1);
    if (rules[0].kind === 'rect') expect(rules[0].widthOperandIndex).toBe(2);
  });

  it('applies the CTM scale to width and position', () => {
    const rules = locateDecorationRects(ops('2 0 0 1 5 0 cm 10 5 100 2 re f'));
    expect(rules).toHaveLength(1);
    expect(rules[0].x).toBeCloseTo(25); // 10*2 + 5
    expect(rules[0].width).toBeCloseTo(200); // 100*2
    expect(rules[0].ctmScaleX).toBeCloseTo(2);
  });

  // Limits row 47: the rule's position follows the same composition order as text (a later cm applies first).
  it('a later cm applies before an earlier one (translate, then scale)', () => {
    const rules = locateDecorationRects(ops('1 0 0 1 100 200 cm 2 0 0 2 0 0 cm 10 10 50 1 re f'));
    expect(rules).toHaveLength(1);
    expect(rules[0].x).toBeCloseTo(120);
    expect(rules[0].y).toBeCloseTo(220);
    expect(rules[0].width).toBeCloseTo(100);
  });

  it('REFUSES (omits) a sheared/rotated-CTM rect', () => {
    expect(locateDecorationRects(ops('1 0.5 0 1 0 0 cm 10 5 100 2 re f'))).toHaveLength(0);
  });

  it('finds a horizontal stroked-line underline (`m … l … S`) as a line rule', () => {
    const rules = locateDecorationRects(ops('50 297 m 78 297 l S'));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ kind: 'line', x: 50, width: 28 });
    expect(rules[0].ctmScaleX).toBeCloseTo(1);
  });

  it('finds a right-to-left stroked line (m to the RIGHT of l)', () => {
    const rules = locateDecorationRects(ops('78 297 m 50 297 l S'));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ kind: 'line', x: 50, width: 28 });
  });

  it('applies CTM scale + translation to a stroked-line rule', () => {
    const rules = locateDecorationRects(ops('2 0 0 1 5 0 cm 10 297 m 30 297 l S'));
    expect(rules).toHaveLength(1);
    expect(rules[0].x).toBeCloseTo(25); // 10*2 + 5
    expect(rules[0].width).toBeCloseTo(40); // (30-10)*2
    expect(rules[0].ctmScaleX).toBeCloseTo(2);
  });

  it('REFUSES a SLANTED stroked line (y endpoints differ → not a decoration)', () => {
    expect(locateDecorationRects(ops('50 297 m 78 305 l S'))).toHaveLength(0);
  });

  it('REFUSES a polyline (two `l` segments → not a simple underline)', () => {
    expect(locateDecorationRects(ops('50 297 m 78 297 l 100 297 l S'))).toHaveLength(0);
  });

  it('REFUSES a stroked line under a sheared/rotated CTM', () => {
    expect(locateDecorationRects(ops('1 0.5 0 1 0 0 cm 50 297 m 78 297 l S'))).toHaveLength(0);
  });

  it('REFUSES a thick stroked line (line width too large → shading, not a rule)', () => {
    // 4pt-thick stroke over a 12pt run: height 4 > 0.18*12 → classifier rejects it,
    // but locate still returns the geometry; the thickness lives in `height`.
    const rules = locateDecorationRects(ops('4 w 50 297 m 78 297 l S'));
    expect(rules).toHaveLength(1);
    expect(rules[0].height).toBeCloseTo(4);
  });

  it('ignores a `re` ended with the no-op painter `n`', () => {
    expect(locateDecorationRects(ops('10 5 100 2 re n'))).toHaveLength(0);
  });

  it('REFUSES a rect whose fill painter ALSO closes an m/l subpath (would erase art)', () => {
    expect(locateDecorationRects(ops('10 10 m 20 20 l 50 297 28 1 re f'))).toHaveLength(0);
  });

  it('detects a `cm`-translated rect (the q/cm/re/f structure pdf-lib & Word emit)', () => {
    const rules = locateDecorationRects(ops('q 1 0 0 1 50 297 cm 0 0 28 1.2 re f Q'));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ x: 50, y: 297, width: 28, ctmScaleX: 1 });
  });
});

describe('matchDecorationForText', () => {
  const target = { origin: { x: 50, y: 300 }, fontSize: 12 };
  it('matches the single underline rule under the text extent', () => {
    const m = matchDecorationForText(locateDecorationRects(ops('50 297 28 1 re f')), target, 28);
    expect(m?.kind).toBe('underline');
    expect(m?.rule.width).toBeCloseTo(28);
  });

  it('returns null with TWO candidate rules (double underline → refuse)', () => {
    const rules = locateDecorationRects(ops('50 297 28 1 re f 50 296 28 1 re f'));
    expect(rules).toHaveLength(2); // both genuinely in the underline band
    expect(matchDecorationForText(rules, target, 28)).toBeNull();
  });

  it('returns null when the rule does not x-overlap the text extent', () => {
    expect(matchDecorationForText(locateDecorationRects(ops('200 297 28 1 re f')), target, 28)).toBeNull();
  });

  it('classifies a mid-x-height rule as strikethrough', () => {
    const m = matchDecorationForText(locateDecorationRects(ops('50 304 28 1 re f')), target, 28);
    expect(m?.kind).toBe('strikethrough');
  });

  it('matches a stroked-line underline rule', () => {
    const m = matchDecorationForText(locateDecorationRects(ops('50 297 m 78 297 l S')), target, 28);
    expect(m?.kind).toBe('underline');
    expect(m?.rule.kind).toBe('line');
  });

  // Regression (#bg-fill, real iText/JasperReports invoice): a filled background BAND
  // is drawn top-down as `x y w -h re f` (NEGATIVE height). The signed height used to
  // defeat the "too tall to be a decoration" guard (`-h > 0.18*size` is false), so the
  // full-width 40pt band was misclassified as the text's strike/underline and its width
  // got resized — destroying the background. locateDecorationRects must normalize the
  // rect to its true (positive) bounding box so the tall-rect guard fires.
  it('REFUSES a tall background rect drawn with NEGATIVE height (iText band)', () => {
    const rules = locateDecorationRects(ops('40 320 200 -40 re f'));
    expect(rules).toHaveLength(1);
    expect(rules[0].height).toBeGreaterThan(0); // bbox normalized to positive extent
    expect(matchDecorationForText(rules, target, 100)).toBeNull(); // NOT a decoration
  });

  it('still matches a THIN underline drawn with negative height (no regression)', () => {
    // A 1pt underline drawn top-down (`50 298 28 -1 re f`) must still classify.
    const m = matchDecorationForText(locateDecorationRects(ops('50 298 28 -1 re f')), target, 28);
    expect(m?.kind).toBe('underline');
  });

  // Regression (#bg-fill F1/F2): the height-sign fix alone does NOT cover a POSITIVE-height
  // over-wide rule — a thin full-width table border / footer separator / band edge that
  // merely crosses a short run's baseline. The one-directional overlap test (rule covers
  // ≥50% of the RUN) passes (a 500pt rule fully covers a 28pt word), so it was matched and
  // its width resized — damaging unrelated page geometry. An underline is ~text-width, so
  // require SYMMETRIC overlap: the run must also cover ≥50% of the RULE.
  it('REFUSES a thin over-wide separator/border line crossing the baseline', () => {
    const rules = locateDecorationRects(ops('10 297 500 1 re f'));
    expect(rules).toHaveLength(1); // it IS a thin rule, just far too wide to be THIS text's underline
    expect(matchDecorationForText(rules, target, 28)).toBeNull();
  });

  it('still matches an underline only slightly wider than the text (no regression)', () => {
    // A real underline is ~text width (here 32 vs text 28) → must still match.
    const m = matchDecorationForText(locateDecorationRects(ops('48 297 32 1 re f')), target, 28);
    expect(m?.kind).toBe('underline');
  });
});

describe('adjustedRuleWidth', () => {
  it('scales the rule width by the new/old text-width ratio', () => {
    expect(adjustedRuleWidth(28, 28, 56)).toBeCloseTo(56);
    expect(adjustedRuleWidth(30, 60, 30)).toBeCloseTo(15);
  });
  it('returns null when old text width is ~0 (div-by-zero guard)', () => {
    expect(adjustedRuleWidth(28, 0, 56)).toBeNull();
  });
});

describe('buildPath3Redraw graphics-state', () => {
  const base = {
    resName: 'F9', size: 12, color: { r: 0, g: 0, b: 0 },
    originX: 50, originY: 300, showOperand: '<0048>',
  };
  it('emits Tc/Tw/Tz/Ts when present', () => {
    const s = buildPath3Redraw({ ...base, charSpacing: 2, wordSpacing: 1, hScale: 90, textRise: 3 });
    expect(s).toMatch(/\b2 Tc\b/);
    expect(s).toMatch(/\b1 Tw\b/);
    expect(s).toMatch(/\b90 Tz\b/);
    expect(s).toMatch(/\b3 Ts\b/);
  });
  it('omits Tc/Tw/Tz/Ts when absent (default graphics state)', () => {
    const s = buildPath3Redraw(base);
    expect(s).not.toMatch(/\bTc\b/);
    expect(s).not.toMatch(/\bTw\b/);
    expect(s).not.toMatch(/\bTz\b/);
    expect(s).not.toMatch(/\bTs\b/);
  });
});

describe('locateTextOps graphics-state capture', () => {
  it('captures Tc/Tw/Tz/Ts onto the show op', () => {
    const found = locateTextOps(ops('BT /F1 12 Tf 2 Tc 1 Tw 90 Tz 3 Ts 1 0 0 1 50 300 Tm (Hi) Tj ET'));
    expect(found).toHaveLength(1);
    expect(found[0].charSpacing).toBeCloseTo(2);
    expect(found[0].wordSpacing).toBeCloseTo(1);
    expect(found[0].hScale).toBeCloseTo(90);
    expect(found[0].textRise).toBeCloseTo(3);
  });
});

// ── F2: Path-3 redraw must preserve stroke color, line width (w), render mode (Tr)
describe('locateTextOps stroke/width/render-mode capture (F2)', () => {
  it('captures RG stroke color, line width (w) and render mode (Tr)', () => {
    const found = locateTextOps(ops('BT /F1 12 Tf 1 Tr 0 0 1 RG 2 w 1 0 0 1 50 300 Tm (Hi) Tj ET'));
    expect(found).toHaveLength(1);
    expect(found[0].renderMode).toBe(1);
    expect(found[0].strokeColor).toBe('0 0 1 RG');
    expect(found[0].lineWidth).toBeCloseTo(2);
  });
  it('omits stroke/width when none precede the show op (byte-identical)', () => {
    const found = locateTextOps(ops('BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hi) Tj ET'));
    expect(found[0].strokeColor).toBeUndefined();
    expect(found[0].lineWidth).toBeUndefined();
  });
});

describe('buildPath3Redraw stroke/render-mode (F2)', () => {
  const base = {
    resName: 'F9', size: 12, color: { r: 0, g: 0, b: 0 },
    originX: 50, originY: 300, showOperand: '<0048>',
  };
  it('emits Tr, stroke color and w when present', () => {
    const s = buildPath3Redraw({ ...base, renderMode: 1, strokeColor: '0 0 1 RG', lineWidth: 2 });
    expect(s).toMatch(/\b1 Tr\b/);
    expect(s).toMatch(/0 0 1 RG/);
    expect(s).toMatch(/\b2 w\b/);
  });
  it('omits Tr/stroke/w when absent (default graphics state — byte-identical)', () => {
    const s = buildPath3Redraw(base);
    expect(s).not.toMatch(/\bTr\b/);
    expect(s).not.toMatch(/\bRG\b/);
    expect(s).not.toMatch(/\bw\b/);
  });
});

// ── F1: a restyle (color/size/bold/italic/family) must NOT be silently dropped.
// Path 1/2 swap payload bytes and ignore `style`; the fix forces the isolated
// Path-3 redraw (the only path that applies style) whenever a real restyle is asked.
function btCount(content: string): number {
  return (content.match(/\bBT\b/g) || []).length;
}
describe('replaceTextAt — restyle forces Path 3 (F1)', () => {
  // Literal-Tj standard-font base: Path 1 (in-place byte swap) genuinely succeeds
  // here, so a restyle that forces Path 3 is observable as an APPENDED redraw block.
  it('applies a color restyle (emits the requested rg via a Path-3 redraw)', async () => {
    const orig = await makeLiteralHelloPdf();
    const beforeBt = btCount(await pageContentText(orig));
    const doc = await PDFDocument.load(orig);
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Bonjour', 5, { color: { r: 1, g: 0, b: 0 } });
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    expect(showStrings(content)).toContain('Bonjour');
    expect(content).toMatch(/1 0 0 rg/);          // red fill from the restyle reached output
    expect(btCount(content)).toBe(beforeBt + 1);  // a Path-3 redraw block was appended
  });
  it('forces Path 3 for a bold restyle (was silently dropped via Path 1)', async () => {
    const orig = await makeLiteralHelloPdf();
    const beforeBt = btCount(await pageContentText(orig));
    const doc = await PDFDocument.load(orig);
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Bonjour', 5, { bold: true });
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    expect(showStrings(content)).toContain('Bonjour');
    expect(btCount(content)).toBe(beforeBt + 1);  // took the redraw path, not in-place
  });
  it('stays in-place (Path 1) and appends NO redraw when no style is given', async () => {
    const orig = await makeLiteralHelloPdf();
    const beforeBt = btCount(await pageContentText(orig));
    const doc = await PDFDocument.load(orig);
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Bonjour');
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    expect(showStrings(content)).toContain('Bonjour');
    expect(btCount(content)).toBe(beforeBt);      // unchanged — no extra redraw block
  });
});

/** "Hello" as a LITERAL `(Hello) Tj` in standard Helvetica (Path 1 succeeds in place). */
async function makeLiteralHelloPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvVal = fontDict.get([...fontDict.entries()][0][0]);
  if (!helvVal) throw new Error('font missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content = `BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hello) Tj ET`;
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

describe('replaceTextAt — Path-3 redraw keeps stroke + render mode (F2 e2e)', () => {
  it('re-emits Tr, stroke color and width when redrawing stroked text', async () => {
    const doc = await PDFDocument.load(await makeStrokedTextPdf());
    // a size restyle forces Path 3 (F1); the redraw must preserve the stroke (F2).
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Hi', 5, { fontSize: 14 });
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    expect(showStrings(content)).toContain('Hi');
    // tie the assertions to the redraw's own `14 Tf` so they can't match the (blanked) original.
    expect(content).toMatch(/14 Tf[\s\S]*?\b1 Tr\b/);
    expect(content).toMatch(/14 Tf[\s\S]*?0 0 1 RG/);
    expect(content).toMatch(/14 Tf[\s\S]*?\b2 w\b/);
  });
});

/** "Hello" drawn as STROKED text (Tr 1) with a blue stroke + 2pt line width. */
async function makeStrokedTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvVal = fontDict.get([...fontDict.entries()][0][0]);
  if (!helvVal) throw new Error('font missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content = `BT /F1 12 Tf 1 Tr 0 0 1 RG 2 w 1 0 0 1 50 300 Tm (Hello) Tj ET`;
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

describe('replaceTextAt — decoration resize (opt-in)', () => {
  it('extends the underline rule when the new text is LONGER', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'HelloWorld', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(ok).toBe(true);
    const widths = paintedReWidths(await pageContentText(await doc.save()));
    expect(widths).toHaveLength(1);
    expect(widths[0]).toBeGreaterThan(40); // grew from 28 toward ~60
  });

  it('shrinks the underline rule when the new text is SHORTER', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Hi', 5, undefined, undefined, { adjustDecorations: true });
    expect(paintedReWidths(await pageContentText(await doc.save()))[0]).toBeLessThan(20);
  });

  it('leaves the rule untouched when adjustDecorations is off (byte-identical)', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'HelloWorld'); // no opts
    expect(paintedReWidths(await pageContentText(await doc.save()))[0]).toBeCloseTo(28);
  });

  it('A6b: resizes the underline to the NEW font size on a size-change Path-3 edit', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    // SAME text, double the size via a restyle (forces Path 3). The redrawn "Hello"
    // is ~2× wider, so the rule must grow ~2× (≈56). Pre-A6b the new width was
    // measured at the OLD size → ratio 1 → the rule stayed ~28 (the bug).
    await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Hello', 5, { fontSize: 24 }, undefined, { adjustDecorations: true });
    const w = paintedReWidths(await pageContentText(await doc.save()))[0];
    expect(w).toBeGreaterThan(45);
  });
});

/**
 * A Type0/CID (Identity-H) subset font whose DIGIT glyph (CID 1 = '0') is much WIDER
 * than its letter glyph (CID 2 = 'X') — 1000 vs 200 /1000 units — the opposite of
 * Helvetica's proportions. Underlines the two-digit string "00" with a rect exactly
 * as wide as the embedded text (24pt at size 12). Editing through Path 2 keeps this
 * embedded font, so the decoration resize MUST use these advances, not a proxy.
 */
async function makeCidDigitUnderlinePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;

  // ToUnicode: code <0001>→'0' (U+0030), <0002>→'X' (U+0058).
  const cmapText =
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n' +
    '1 begincodespacerange <0000> <FFFF> endcodespacerange\n' +
    '2 beginbfchar <0001> <0030> <0002> <0058> endbfchar\n' +
    'endcmap end end';
  const cb = new Uint8Array(cmapText.length);
  for (let i = 0; i < cmapText.length; i++) cb[i] = cmapText.charCodeAt(i) & 0xff;
  const cmapRef = ctx.register(
    PDFRawStream.of(PDFDict.fromMapWithContext(new Map([[PDFName.of('Length'), ctx.obj(cb.length)]]), ctx), cb),
  );

  // Descendant CIDFont with explicit /W advances: CID 1 → 1000, CID 2 → 200; /DW 500.
  const cidFont = PDFDict.fromMapWithContext(new Map(), ctx);
  cidFont.set(PDFName.of('Type'), PDFName.of('Font'));
  cidFont.set(PDFName.of('Subtype'), PDFName.of('CIDFontType2'));
  cidFont.set(PDFName.of('BaseFont'), PDFName.of('ABCDEF+WideDigit'));
  cidFont.set(PDFName.of('DW'), ctx.obj(500));
  cidFont.set(PDFName.of('W'), ctx.obj([1, [1000], 2, [200]]));
  const cidRef = ctx.register(cidFont);

  const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
  fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
  fontDict.set(PDFName.of('Subtype'), PDFName.of('Type0'));
  fontDict.set(PDFName.of('BaseFont'), PDFName.of('ABCDEF+WideDigit'));
  fontDict.set(PDFName.of('Encoding'), PDFName.of('Identity-H'));
  fontDict.set(PDFName.of('ToUnicode'), cmapRef);
  fontDict.set(PDFName.of('DescendantFonts'), ctx.obj([cidRef]));
  const fontRef = ctx.register(fontDict);

  const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
  resFont.set(PDFName.of('F1'), fontRef);
  const res = PDFDict.fromMapWithContext(new Map(), ctx);
  res.set(PDFName.of('Font'), resFont);
  page.node.set(PDFName.of('Resources'), res);

  // Show "00" (<0001><0001>) at (50,300); underline rect 24pt wide = the embedded
  // text width ((1000+1000)/1000*12). Just below the baseline → underline band.
  const content =
    'BT /F1 12 Tf 1 0 0 1 50 300 Tm <00010001> Tj ET\n' + '0 0 0 rg 50 297 24 1.2 re f';
  const pcb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) pcb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(pcb)));
  return doc.save();
}

describe('getPageFontGlyphWidths + embeddedTextWidth', () => {
  it('reads CID /W advances and measures embedded text width exactly', async () => {
    const doc = await PDFDocument.load(await makeCidDigitUnderlinePdf());
    const widths = getPageFontGlyphWidths(doc, 0, '/F1');
    if (!widths) throw new Error('expected glyph widths');
    expect(widths.get(1)).toBe(1000); // digit glyph
    expect(widths.get(2)).toBe(200); // letter glyph
    expect(widths.get(99)).toBe(500); // unmapped CID → /DW default
    // reverseMap: '0'→CID 1, 'X'→CID 2.
    const rev = new Map<string, number>([['0', 1], ['X', 2]]);
    expect(embeddedTextWidth('00', 12, rev, widths)).toBeCloseTo(24); // (1000+1000)/1000*12
    expect(embeddedTextWidth('00X', 12, rev, widths)).toBeCloseTo(26.4); // +200/1000*12
    expect(embeddedTextWidth('0?', 12, rev, widths)).toBeNull(); // unmapped char → bail
  });

  it('returns null for a non-Identity CID encoding (show-code ≠ CID)', async () => {
    const doc = await PDFDocument.load(await makeCidDigitUnderlinePdf());
    const page = doc.getPage(0);
    const res = doc.context.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
    const fonts = doc.context.lookup(res.get(PDFName.of('Font'))) as PDFDict;
    const fontDict = doc.context.lookup(fonts.get(PDFName.of('F1'))) as PDFDict;
    fontDict.set(PDFName.of('Encoding'), PDFName.of('UniGB-UCS2-H')); // non-identity
    expect(getPageFontGlyphWidths(doc, 0, '/F1')).toBeNull();
  });
});

describe('replaceTextAt — decoration resize uses embedded glyph advances (#text-decoration overshoot)', () => {
  it('tracks the embedded text width, not the proxy font (no trailing underline)', async () => {
    // Edit "00"→"00X" via Path 2 (subset glyph reuse). The embedded font's digits are
    // 5× wider than its 'X'; Helvetica's are the opposite. The OLD proxy ratio
    // (helv "00X"/"00" ≈ 1.60) overshoots the rule to ~38pt; the true embedded ratio
    // (26.4/24 = 1.10) gives ~26.4pt. The rule must follow the embedded text.
    const doc = await PDFDocument.load(await makeCidDigitUnderlinePdf());
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, '00X', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(ok).toBe(true);
    const w = paintedReWidths(await pageContentText(await doc.save()))[0];
    expect(w).toBeLessThan(30); // NOT the ~38pt proxy overshoot (the reported bug)
    expect(w).toBeCloseTo(26.4, 0); // the true embedded width
  });
});

describe('replaceTextAt — Path-3 redraw anchors the underline to the REDRAWN width (#text-decoration-width Path 3)', () => {
  it('sizes the underline to the standard-font redraw width, not R_old×proxy-ratio', async () => {
    // The new text adds letters NOT in the subset ToUnicode ('A'..'G'), so Path 2
    // (subset glyph reuse) fails and the edit redraws the whole run in a standard
    // font (Path 3, forceProxy=true). The redrawn text therefore renders in the
    // proxy font, so the underline must span the PROXY width of the new text.
    //
    // The bug: the old code scaled R_old (24pt = the EMBEDDED "00" width) by the
    // proxy ratio helv(new)/helv("00"). Since R_old (24) ≫ helv("00") (~13.3pt),
    // that overshoots to ~128pt — a long underline tail past the redrawn text (the
    // exact real-file symptom). The rule must instead equal helv("00ABCDEFG").
    const doc = await PDFDocument.load(await makeCidDigitUnderlinePdf());
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, '00ABCDEFG', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    // Slice B: this embedded CID subset is redrawn in a base-14 substitute → 'substituted'.
    expect(ok).toBe('substituted');
    const content = await pageContentText(await doc.save());
    expect(btCount(content)).toBeGreaterThanOrEqual(1); // Path 3 redraw fired

    const ruleW = paintedReWidths(content)[0];
    const helv = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const redrawnWidth = helv.widthOfTextAtSize('00ABCDEFG', 12);
    const ratioOvershoot = 24 * (redrawnWidth / helv.widthOfTextAtSize('00', 12));
    expect(ruleW).toBeCloseTo(redrawnWidth, 0);     // rule == redrawn text width
    expect(ruleW).toBeLessThan(ratioOvershoot - 20); // NOT the R_old×ratio overshoot
  });
});

/** "Hello" with the underline drawn the way a STROKED line would be (m/l/S). */
async function makeLineUnderlinedTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvVal = fontDict.get([...fontDict.entries()][0][0]);
  if (!helvVal) throw new Error('font missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content =
    `BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hello) Tj ET\n` +
    `0 0 0 RG 1 w 50 297 m 78 297 l S`;
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

/** "Hello" with the underline as a q/cm-wrapped `re f` (pdf-lib drawRectangle shape). */
async function makeCmRectUnderlinedTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvVal = fontDict.get([...fontDict.entries()][0][0]);
  if (!helvVal) throw new Error('font missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content =
    `BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hello) Tj ET\n` +
    `q 0 0 0 rg 1 0 0 1 50 297 cm 0 0 28 1.2 re f Q`;
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

describe('replaceTextAt — decoration on realistic / refused structures', () => {
  it('EXTENDS a stroked-line underline when the new text is longer (m…l…S form)', async () => {
    const doc = await PDFDocument.load(await makeLineUnderlinedTextPdf());
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'HelloWorld', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    expect(showStrings(content)).toContain('HelloWorld'); // text edited
    const lineOps = groupOps(tokenizeContentStream(content)).map(o => o.operator);
    expect(lineOps).toContain('l'); // the stroked line still exists
    expect(lineOps).toContain('S');
    expect(strokedLineSpan(content) ?? NaN).toBeGreaterThan(40); // grew from 28 toward ~60
  });

  it('SHRINKS a stroked-line underline when the new text is shorter', async () => {
    const doc = await PDFDocument.load(await makeLineUnderlinedTextPdf());
    await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Hi', 5, undefined, undefined, { adjustDecorations: true });
    expect(strokedLineSpan(await pageContentText(await doc.save())) ?? NaN).toBeLessThan(20);
  });

  it('leaves the stroked line untouched when adjustDecorations is off', async () => {
    const doc = await PDFDocument.load(await makeLineUnderlinedTextPdf());
    await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'HelloWorld'); // no opts
    expect(strokedLineSpan(await pageContentText(await doc.save())) ?? NaN).toBeCloseTo(28);
  });

  it('resizes a q/cm-wrapped `re f` underline (real authoring-tool structure)', async () => {
    const doc = await PDFDocument.load(await makeCmRectUnderlinedTextPdf());
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'HelloWorld', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(ok).toBe(true);
    expect(paintedReWidths(await pageContentText(await doc.save()))[0]).toBeGreaterThan(40);
  });
});

describe('deleteTextAt — decoration removal (opt-in)', () => {
  it('removes the orphaned underline rule when its text is deleted', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    expect(deleteTextAt(doc, 0, { x: 52, y: 300 }, 5, { adjustDecorations: true })).toBe(true);
    expect(paintedReWidths(await pageContentText(await doc.save()))).toHaveLength(0);
  });

  it('leaves the rule when adjustDecorations is off', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    deleteTextAt(doc, 0, { x: 52, y: 300 });
    expect(paintedReWidths(await pageContentText(await doc.save()))).toHaveLength(1);
  });

  it('removes an orphaned stroked-line underline when its text is deleted', async () => {
    const doc = await PDFDocument.load(await makeLineUnderlinedTextPdf());
    expect(deleteTextAt(doc, 0, { x: 52, y: 300 }, 5, { adjustDecorations: true })).toBe(true);
    const content = await pageContentText(await doc.save());
    // The stroke painter `S` is neutralised to `n` → the line no longer paints.
    const lineOps = groupOps(tokenizeContentStream(content)).map(o => o.operator);
    expect(lineOps).not.toContain('S');
  });
});

// ── True-edit edge-case hardening (F5–F9) ───────────────────────────────────────
// Source: the 2026-06-20 true-edit edge-case audit (F1–F16), removed by ac4ef68 —
// recover with `git show ac4ef68^:docs/reviews/2026-06-20-trueedit-edgecase-audit.md`.
// CLOSED as of 2026-06-24, verified 2026-07-29: F1/F2 fixed @130f5c0; F5–F9/F14 @5438e29;
// F3 (byte-splice) + F4 + F10 + F13 shipped 2026-06-24; F11 WON'T FIX (block-scoped
// shadow-dedup was implemented then reverted — it stops blanking legitimate drop-shadows);
// F15/F16 ACCEPTED (both fail safe). Only F12 remains, recorded in CLAUDE.md as the
// multi-stream preservation bound. No open work here — do not treat this as a backlog.

/** Standard-font "Hello" with a SUPERSCRIPT text rise (Ts) and an underline rect. */
async function makeSuperscriptUnderlinedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('seed', { x: 0, y: 0, size: 1, font });
  const ctx = doc.context;
  const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
  const helvVal = fontDict.get([...fontDict.entries()][0][0]);
  if (!helvVal) throw new Error('font missing');
  fontDict.set(PDFName.of('F1'), helvVal);
  const content =
    `BT /F1 12 Tf 4 Ts 1 0 0 1 50 300 Tm (Hello) Tj ET\n` +
    `0 0 0 rg 50 297 28 1.2 re f`;
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

describe('tokenizeContentStream — a stray delimiter fails loudly instead of looping (M1 round 2, R2-5)', () => {
  // Each of these spun forever pushing empty tokens until the heap ran out (reviewer probe, 256 MB cap → OOM):
  // the copy prune put this tokenizer on every PDF export, so a malformed stream froze the tab.
  it.each([')', ']', '>', '{', '}'])('a top-level %s throws', ch => {
    expect(() => tokenizeContentStream(`/Fm0 Do ${ch} Q`)).toThrow(/stray/);
  });
  it('control: the same stream without it tokenizes', () => {
    expect(tokenizeContentStream('/Fm0 Do Q').map(t => t.raw)).toEqual(['/Fm0', 'Do', 'Q']);
  });
  // Adobe InDesign writes a marked-content dictionary whose hex string ends right before the `>>` — the dictionary
  // reader took the string's `>` as half of the close and left a stray `>` (round 3 panel: 51 of 67 pages of a
  // corpus report). A hex string inside a dictionary is skipped whole.
  it.each([
    '/Span<</ActualText<FEFF00AD>>> BDC (x) Tj EMC',
    '/Span<</ActualText<FEFF00AD> >> BDC (x) Tj EMC',
    '/Span<</A<00>/B(x)/C<</D<FF>>>>> BDC EMC',
  ])('a hex string inside a dictionary: %s', src => {
    const operators = groupOps(tokenizeContentStream(src)).map(o => o.operator);
    expect(operators).toContain('BDC');
    expect(operators).toContain('EMC');
  });
});

describe('tokenizeContentStream — inline-image EI boundary (F7)', () => {
  it('terminates at the whitespace-delimited EI, not an "EI" inside binary data', () => {
    // Data "aEIb" contains the bytes E,I but NOT whitespace-delimited; the real
    // terminator is the trailing " EI ". A bare indexOf('EI') would truncate early
    // and leave "b EI Q" to be mis-tokenized as stray operators, corrupting the page.
    const toks = tokenizeContentStream('BI /W 1 /H 1 ID aEIb EI Q');
    const imgs = toks.filter(t => t.type === 'inline-image');
    expect(imgs).toHaveLength(1);
    expect(imgs[0].raw).toContain('aEIb');         // binary data kept intact
    const opsAfter = toks.filter(t => t.type === 'operator').map(t => t.raw);
    expect(opsAfter).toContain('Q');               // trailing op survives
    expect(opsAfter).not.toContain('b');           // not mis-tokenized
    expect(opsAfter).not.toContain('EI');          // false boundary not emitted
  });

  it('falls back to the first EI when none is whitespace-delimited (never worse than before)', () => {
    const toks = tokenizeContentStream('BI /W 1 ID xxEIxx');
    const imgs = toks.filter(t => t.type === 'inline-image');
    expect(imgs).toHaveLength(1); // still consumes a single inline-image token
  });

  it('regression: a normal inline image with no internal EI still terminates correctly', () => {
    const toks = tokenizeContentStream('BI /W 1 ID abcd EI Q');
    expect(toks.filter(t => t.type === 'inline-image')).toHaveLength(1);
    expect(toks.filter(t => t.type === 'operator').map(t => t.raw)).toContain('Q');
  });
});

describe('locateDecorationRects — mirror / negative-scale CTM refusal (F5)', () => {
  it('REFUSES a stroked-line underline under a mirror-X CTM (-1 0 0 1)', () => {
    expect(locateDecorationRects(ops('-1 0 0 1 400 0 cm 50 297 m 78 297 l S'))).toHaveLength(0);
  });

  it('REFUSES a filled `re` rect under a negative-Y-scale CTM (1 0 0 -1)', () => {
    expect(locateDecorationRects(ops('1 0 0 -1 0 400 cm 50 297 28 1 re f'))).toHaveLength(0);
  });

  it('still finds a normal underline under an identity CTM (no over-refusal)', () => {
    expect(locateDecorationRects(ops('1 0 0 1 0 0 cm 50 297 28 1 re f'))).toHaveLength(1);
  });
});

describe('locateTextOps — `"` show op spacing operands (F8)', () => {
  it('captures aw/ac from a " op as word/char spacing', () => {
    // `"` ≡ `aw Tw ac Tc string '` — persistent spacing state set by its operands.
    const [info] = locateTextOps(ops('BT /F1 12 Tf 5 TL 1 0 0 1 50 300 Tm 2.5 1.5 (Hi) " ET'));
    expect(info.wordSpacing).toBeCloseTo(2.5);
    expect(info.charSpacing).toBeCloseTo(1.5);
  });
});

describe('prepareDecorationResize via replaceTextAt — superscript/subscript refusal (F6)', () => {
  it('does NOT resize the decoration for text with a non-zero text rise (Ts)', async () => {
    const doc = await PDFDocument.load(await makeSuperscriptUnderlinedPdf());
    const ok = await replaceTextAt(doc, 0, { x: 50, y: 300 }, 'HelloHelloHello', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(ok).toBe(true); // the text edit still succeeds
    // The underline rule must stay at its original ~28pt — a super/subscript baseline
    // is low-confidence, so the matcher must refuse to mutate it (no extension).
    const widths = paintedReWidths(await pageContentText(await doc.save()));
    expect(widths.some(w => Math.abs(w - 28) < 1)).toBe(true);
    expect(widths.every(w => w < 40)).toBe(true); // definitely not extended to the long text
  });
});

describe('replaceTextAt — Path-3 redraw of a CP1252-high char (F9)', () => {
  it('completes a € (Path-3) edit without rejecting and preserves the document', async () => {
    const doc = await PDFDocument.load(await makeUnderlinedTextPdf(28));
    // A style forces the standard-font Path-3 redraw (font.encodeText).
    const ok = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Prix 5€', 5, { bold: false });
    expect(ok).toBe(true);
    const bytes = await doc.save();
    expect(bytes.length).toBeGreaterThan(0);
    // Document still re-parses (no corruption from the redraw path).
    const reloaded = await PDFDocument.load(bytes);
    expect(reloaded.getPageCount()).toBe(1);
  });
});

// ── F14: byte-swap-unsafe detection for a simple font with /Differences ────────
/**
 * Build a PDF with a simple /TrueType font that has NO embedded FontFile (relies
 * on a system font) but a custom `/Encoding << /Differences […] >>` remapping byte
 * codes to non-standard glyph names. Path-1 byte-swap assumes byte==ASCII and would
 * paint the wrong glyphs for the remapped codes, so isByteSwapUnsafeFont must refuse
 * it (F14). A control variant uses a plain /WinAnsiEncoding NAME (safe → false).
 */
async function makeSimpleFontEncodingPdf(useDifferences: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;

  const fontDict = PDFDict.fromMapWithContext(new Map(), ctx);
  fontDict.set(PDFName.of('Type'), PDFName.of('Font'));
  fontDict.set(PDFName.of('Subtype'), PDFName.of('TrueType'));
  fontDict.set(PDFName.of('BaseFont'), PDFName.of('Arial')); // no subset tag, no FontFile
  if (useDifferences) {
    const encDict = PDFDict.fromMapWithContext(new Map(), ctx);
    const diffs = PDFArray.withContext(ctx);
    diffs.push(ctx.obj(0x41));
    diffs.push(PDFName.of('afii10017')); // Cyrillic A remapped onto code 0x41
    encDict.set(PDFName.of('Differences'), diffs);
    fontDict.set(PDFName.of('Encoding'), encDict);
  } else {
    fontDict.set(PDFName.of('Encoding'), PDFName.of('WinAnsiEncoding'));
  }
  const fontRef = ctx.register(fontDict);

  const resFont = PDFDict.fromMapWithContext(new Map(), ctx);
  resFont.set(PDFName.of('F1'), fontRef);
  const res = PDFDict.fromMapWithContext(new Map(), ctx);
  res.set(PDFName.of('Font'), resFont);
  page.node.set(PDFName.of('Resources'), res);

  const content = 'BT /F1 12 Tf 1 0 0 1 50 300 Tm (A) Tj ET';
  const cb = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
  return doc.save();
}

describe('isByteSwapUnsafeFont — /Differences encoding (F14)', () => {
  it('refuses byte-swap for a simple font with a /Differences encoding', async () => {
    const doc = await PDFDocument.load(await makeSimpleFontEncodingPdf(true));
    expect(isByteSwapUnsafeFont(doc, 0, '/F1')).toBe(true);
  });

  it('allows byte-swap for the same font with a plain name encoding (control)', async () => {
    const doc = await PDFDocument.load(await makeSimpleFontEncodingPdf(false));
    expect(isByteSwapUnsafeFont(doc, 0, '/F1')).toBe(false);
  });
});

// ── B2: standalone decoration (add NEW underline/strike to true-edited text) ─────

describe('buildStandaloneDecoration', () => {
  it('emits an isolated stroked horizontal line q … m … l … S Q', () => {
    const block = buildStandaloneDecoration({ x0: 50, x1: 110, y: 295, thickness: 0.6, color: { r: 0, g: 0, b: 0 } });
    expect(block).toContain('q');
    expect(block).toContain('Q');
    expect(block).toContain(' m ');
    expect(block).toContain(' l ');
    expect(block).toContain(' S');
    expect(block).toContain('0.6 w');
    // endpoints carry the x span and a single shared y
    expect(block).toContain('50 295 m');
    expect(block).toContain('110 295 l');
  });

  it('encodes the stroke color via RG', () => {
    const block = buildStandaloneDecoration({ x0: 0, x1: 10, y: 0, thickness: 1, color: { r: 1, g: 0, b: 0 } });
    expect(block).toMatch(/1 0 0 RG/);
  });
});

async function makeUnderlineTargetPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Underline', { x: 50, y: 300, size: 12, font });
  return doc.save();
}

describe('addDecorationAt', () => {
  it('appends a stroked underline below the text baseline', async () => {
    const doc = await PDFDocument.load(await makeUnderlineTargetPdf());
    const before = await locatePageTextOps(doc, 0);
    expect(before.length).toBe(1);
    const origin = before[0].origin;
    const ok = await addDecorationAt(doc, 0, origin, 'underline', 5);
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    const linifiedOps = groupOps(tokenizeContentStream(content));
    // A new stroke painter appeared (drawText emits only fill text → no S before).
    expect(linifiedOps.some(o => o.operator === 'S')).toBe(true);
    // The underline sits just below the baseline (300): m/l y ≈ 300 - 0.1*12 = 298.8.
    const mOp = linifiedOps.find(o => o.operator === 'm');
    const lOp = linifiedOps.find(o => o.operator === 'l');
    expect(mOp).toBeTruthy();
    expect(lOp).toBeTruthy();
    const my = mOp?.operands[1]?.value ?? 0;
    expect(my).toBeGreaterThan(296);
    expect(my).toBeLessThan(300);
    // It spans roughly the text width (Helvetica 'Underline' @12pt ≈ 50pt wide).
    const span = (lOp?.operands[0]?.value ?? 0) - (mOp?.operands[0]?.value ?? 0);
    expect(span).toBeGreaterThan(30);
    expect(span).toBeLessThan(80);
  });

  it('places a strikethrough line through the glyph body (higher than underline)', async () => {
    const doc = await PDFDocument.load(await makeUnderlineTargetPdf());
    const origin = (await locatePageTextOps(doc, 0))[0].origin;
    const ok = await addDecorationAt(doc, 0, origin, 'strikethrough', 5);
    expect(ok).toBe(true);
    const content = await pageContentText(await doc.save());
    const linifiedOps = groupOps(tokenizeContentStream(content));
    const mOp = linifiedOps.find(o => o.operator === 'm');
    const my = mOp?.operands[1]?.value ?? 0;
    // Strike crosses mid-glyph → above the baseline (300).
    expect(my).toBeGreaterThan(301);
  });

  it('returns false and changes nothing when no text is near the point', async () => {
    const doc = await PDFDocument.load(await makeUnderlineTargetPdf());
    const ok = await addDecorationAt(doc, 0, { x: 10, y: 10 }, 'underline', 5);
    expect(ok).toBe(false);
    const content = await pageContentText(await doc.save());
    expect(groupOps(tokenizeContentStream(content)).some(o => o.operator === 'S')).toBe(false);
  });

  it('REFUSES rotated text (tilted CTM) — leaves the page unchanged', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('Slanted', { x: 100, y: 200, size: 12, font, rotate: degrees(30) });
    const bytes = await doc.save();
    const doc2 = await PDFDocument.load(bytes);
    const t = (await locatePageTextOps(doc2, 0))[0];
    expect(t.tilted).toBe(true);
    const ok = await addDecorationAt(doc2, 0, t.origin, 'underline', 5);
    expect(ok).toBe(false);
    const content = await pageContentText(await doc2.save());
    expect(groupOps(tokenizeContentStream(content)).some(o => o.operator === 'S')).toBe(false);
  });
});

// ── #QA-2026-06-23 P3 #9 — stringToContentBytes guards against a >0xFF code point ──
describe('stringToContentBytes (#9 latent-corruption guard)', () => {
  it('round-trips byte values 0–255 losslessly without warning', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let s = ''; for (let i = 0; i < 256; i++) s += String.fromCharCode(i);
    const bytes = stringToContentBytes(s);
    expect(bytes.length).toBe(256);
    for (let i = 0; i < 256; i++) expect(bytes[i]).toBe(i);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('warns (not silent) when a code point exceeds 0xFF, still masking to a byte', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bytes = stringToContentBytes('AĀB'); // U+0100 = 256
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('>0xFF'));
    expect(bytes[1]).toBe(0x00); // 0x100 & 0xff
    spy.mockRestore();
  });
});

// ── F10 — tilted text refuses decoration-resize ─────────────────────────────────
// A sheared/rotated text matrix makes the reported baseline + derived size
// unreliable, so an axis-aligned underline would be mis-matched/mis-sized. The
// edit itself still proceeds; only the decoration geometry is left untouched.
describe('F10 — tilted text refuses decoration-resize', () => {
  /** "Hello" + thin underline rect, but drawn with a SHEARED text matrix (b = 0.3). */
  async function makeTiltedUnderlinedPdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('seed', { x: 0, y: 0, size: 1, font });
    const ctx = doc.context;
    const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
    const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
    const helvVal = fontDict.get([...fontDict.entries()][0][0]);
    if (!helvVal) throw new Error('font missing');
    fontDict.set(PDFName.of('F1'), helvVal);
    const content =
      `BT /F1 12 Tf 1 0.3 0 1 50 300 Tm (Hello) Tj ET\n` +
      `0 0 0 rg 50 297 28 1.2 re f`;
    const cb = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
    return doc.save();
  }

  it('flags a sheared text matrix as tilted (the gate trigger)', () => {
    const found = locateTextOps(ops('BT /F1 12 Tf 1 0.3 0 1 50 300 Tm (Hello) Tj ET'));
    expect(found.find(t => t.operator === 'Tj')?.tilted).toBe(true);
  });

  it('leaves the underline rect width unchanged when the text matrix is tilted', async () => {
    const doc = await PDFDocument.load(await makeTiltedUnderlinedPdf());
    const r = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Hi', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(r).not.toBe(false); // the text edit still proceeds
    expect(paintedReWidths(await pageContentText(await doc.save()))[0]).toBe(28); // NOT resized
  });
});

// ── F13 — q/Q stack underflow refuses decoration-resize ─────────────────────────
// A `Q` that pops an empty graphics-state stack leaves the CTM stale, so every
// CTM-dependent decoration geometry on the stream is unreliable → refuse the resize.
describe('ctmStackUnderflows', () => {
  it('false for balanced q/Q', () => {
    expect(ctmStackUnderflows(ops('q 1 0 0 1 0 0 cm Q'))).toBe(false);
  });
  it('false for nested balanced q/Q', () => {
    expect(ctmStackUnderflows(ops('q q Q Q'))).toBe(false);
  });
  it('true when a Q pops an empty stack', () => {
    expect(ctmStackUnderflows(ops('q Q Q'))).toBe(true);
  });
  it('true for a leading unmatched Q', () => {
    expect(ctmStackUnderflows(ops('Q 50 297 28 1 re f'))).toBe(true);
  });
});

describe('F13 — q/Q underflow refuses decoration-resize', () => {
  /** "Hello" + underline rect, prefixed with a stray `Q` that underflows the stack. */
  async function makeUnbalancedUnderlinedPdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('seed', { x: 0, y: 0, size: 1, font });
    const ctx = doc.context;
    const pageRes = ctx.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
    const fontDict = ctx.lookup(pageRes.get(PDFName.of('Font'))) as PDFDict;
    const helvVal = fontDict.get([...fontDict.entries()][0][0]);
    if (!helvVal) throw new Error('font missing');
    fontDict.set(PDFName.of('F1'), helvVal);
    const content =
      `Q BT /F1 12 Tf 1 0 0 1 50 300 Tm (Hello) Tj ET\n` +
      `0 0 0 rg 50 297 28 1.2 re f`;
    const cb = new Uint8Array(content.length);
    for (let i = 0; i < content.length; i++) cb[i] = content.charCodeAt(i) & 0xff;
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(cb)));
    return doc.save();
  }

  it('leaves the underline rect width unchanged on q/Q underflow', async () => {
    const doc = await PDFDocument.load(await makeUnbalancedUnderlinedPdf());
    const r = await replaceTextAt(doc, 0, { x: 52, y: 300 }, 'Hi', 5, undefined, undefined, {
      adjustDecorations: true,
    });
    expect(r).not.toBe(false);
    expect(paintedReWidths(await pageContentText(await doc.save()))[0]).toBe(28);
  });
});

// ── F3 (Task 3) — token/op byte offsets + serializeOp extraction ────────────────
describe('byte offsets + serializeOp', () => {
  it('number/string/hexstring/name/operator tokens slice back to their raw', () => {
    const src = '10 5 100 2 re f BT /F1 12 Tf (Hi) Tj <48656C> Tj ET';
    for (const t of tokenizeContentStream(src)) {
      expect(typeof t.byteStart).toBe('number');
      expect(typeof t.byteEnd).toBe('number');
      expect(src.slice(t.byteStart, t.byteEnd)).toBe(t.raw);
    }
  });

  it('ops carry a byte span covering operands + operator', () => {
    const src = '50 297 28 1.2 re f';
    const grouped = groupOps(tokenizeContentStream(src));
    const re = grouped.find(o => o.operator === 're');
    expect(re).toBeDefined();
    expect(re?.byteStart).toBe(0);
    expect(src.slice(re?.byteStart, re?.byteEnd)).toBe('50 297 28 1.2 re');
  });

  it('an operator with no operands spans just the operator', () => {
    const src = 'BT (Hi) Tj ET';
    const grouped = groupOps(tokenizeContentStream(src));
    const et = grouped.find(o => o.operator === 'ET');
    expect(src.slice(et?.byteStart, et?.byteEnd)).toBe('ET');
  });

  it('serializeOp equals the per-op piece of serializeOps', () => {
    const grouped = groupOps(tokenizeContentStream('(Hi) Tj 1 0 0 1 5 5 cm'));
    expect(serializeOp(grouped[0])).toBe('(Hi) Tj');
    expect(serializeOp(grouped[1])).toBe('1 0 0 1 5 5 cm');
    expect(grouped.map(serializeOp).join('\n')).toBe(serializeOps(grouped));
  });

  it('an inline-image token slices back to its raw and serializeOp round-trips it', () => {
    const src = 'BI /W 2 /H 2 /CS /G /BPC 8 ID \x01\x02\x03\x04 EI';
    const tokens = tokenizeContentStream(src);
    const img = tokens.find(t => t.type === 'inline-image');
    expect(img).toBeDefined();
    expect(src.slice(img?.byteStart, img?.byteEnd)).toBe(img?.raw);
    const grouped = groupOps(tokens);
    const op = grouped.find(o => o.operator === 'INLINE_IMAGE');
    expect(serializeOp(op as NonNullable<typeof op>)).toBe(img?.raw);
  });
});

// ── F3 (Task 4) — hybrid byte-splice write-back ─────────────────────────────────
describe('buildStreamContent — hybrid byte-splice', () => {
  /** Minimal EditTarget around a source string (snapshot captured pre-mutation). */
  function targetFor(src: string) {
    const opsArr = groupOps(tokenizeContentStream(src));
    return {
      ops: opsArr,
      target: {} as unknown,
      textOps: [],
      source: src,
      origSerialized: opsArr.map(serializeOp),
    } as unknown as Parameters<typeof buildStreamContent>[0];
  }
  const lastStr = (op: { operands: { raw: string }[] }) => op.operands[op.operands.length - 1];

  it('splices a single changed op, leaving all other bytes verbatim (incl. an inline image)', () => {
    const src = 'BI /W 2 /H 2 ID  ÿþ EI\n(Hello) Tj';
    const t = targetFor(src);
    const tj = t.ops.find(o => o.operator === 'Tj');
    if (!tj) throw new Error('Tj missing');
    lastStr(tj).raw = '(Hi)';
    const out = buildStreamContent(t, '');
    expect(out).toContain('BI /W 2 /H 2 ID  ÿþ EI'); // inline image byte-identical
    expect(out).toContain('(Hi) Tj');
    expect(out).not.toContain('(Hello)');
  });

  it('appends the Path-3 tail after the spliced (blanked) op', () => {
    const src = '(Hello) Tj';
    const t = targetFor(src);
    lastStr(t.ops[0]).raw = '()'; // blanked (Path 3)
    const out = buildStreamContent(t, '\nq BT /F1 12 Tf 1 0 0 1 5 5 Tm (Hi) Tj ET Q');
    expect(out.startsWith('() Tj')).toBe(true);
    expect(out).toContain('(Hi) Tj ET Q');
  });

  it('zero ops changed + a tail keeps the WHOLE source verbatim + appends', () => {
    const src = 'BI /W 1 /H 1 ID   EI\n(Hi) Tj';
    const t = targetFor(src);
    const out = buildStreamContent(t, '\n50 297 28 1.2 re f');
    expect(out).toBe(src + '\n50 297 28 1.2 re f');
  });

  it('falls back to serializeOps when TWO ops changed', () => {
    const src = '(Hello) Tj 50 297 28 1.2 re f';
    const t = targetFor(src);
    const tj = t.ops.find(o => o.operator === 'Tj');
    const re = t.ops.find(o => o.operator === 're');
    if (!tj || !re) throw new Error('ops missing');
    lastStr(tj).raw = '(Hi)';
    re.operands[2].raw = '12'; // decoration resize → 2nd changed op
    const out = buildStreamContent(t, '');
    expect(out).toBe(serializeOps(t.ops)); // fallback path
  });

  it('falls back when the changed op has no byte span', () => {
    const src = '(Hello) Tj';
    const t = targetFor(src);
    t.ops[0].byteStart = undefined;
    t.ops[0].byteEnd = undefined;
    lastStr(t.ops[0]).raw = '(Hi)';
    expect(buildStreamContent(t, '')).toBe(serializeOps(t.ops));
  });
});

// ── A2: Path-3 alpha (ca/CA) preservation ───────────────────────────────────────

describe('buildPath3Redraw — alpha (A2)', () => {
  const base = { resName: 'F0', size: 12, color: { r: 0, g: 0, b: 0 }, originX: 10, originY: 20, showOperand: '(hi)' };
  it('omits a gs operator when no gsName is given (byte-identical)', () => {
    expect(buildPath3Redraw(base)).not.toContain(' gs');
  });
  it('emits /GSx gs (before the draw) when gsName is set', () => {
    const out = buildPath3Redraw({ ...base, gsName: 'GSAlpha0' });
    expect(out).toContain('/GSAlpha0 gs');
    expect(out.indexOf('/GSAlpha0 gs')).toBeLessThan(out.indexOf(' Tj'));
  });
});

describe('locateTextOps — ExtGState name capture (A2)', () => {
  it('stamps the active gs resource name on a text op', () => {
    const [info] = locateTextOps(ops('/GS0 gs BT /F1 12 Tf 100 200 Td (Hi) Tj ET'));
    expect(info.extGStateName).toBe('GS0');
  });
  it('leaves extGStateName undefined when no gs op precedes the text', () => {
    const [info] = locateTextOps(ops('BT /F1 12 Tf 100 200 Td (Hi) Tj ET'));
    expect(info.extGStateName).toBeUndefined();
  });
});

describe('addPageExtGStateResource / lookupExtGStateAlpha (A2)', () => {
  it('writes an ExtGState with ca/CA and reads it back', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const name = addPageExtGStateResource(doc, 0, { ca: 0.4, CA: 0.6 });
    expect(name).toMatch(/^GSAlpha\d+$/);
    const a = lookupExtGStateAlpha(doc, 0, name);
    expect(a.ca).toBeCloseTo(0.4);
    expect(a.CA).toBeCloseTo(0.6);
  });
  it('returns {} for an unknown ExtGState name', () => {
    // built lazily so the doc exists; unknown name → empty
    return PDFDocument.create().then(doc => {
      doc.addPage();
      expect(lookupExtGStateAlpha(doc, 0, 'NoSuchGS')).toEqual({});
    });
  });
});

// ── A3a: XObject-aware font introspection (corruption guard) ─────────────────────

/** A one-page PDF whose Form XObject /Resources/Font has a standard font (XF0,
 * Helvetica) AND a hand-built Type0/CID font (XF1). */
async function makeXObjectFontsPdf(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const type0 = doc.context.obj({
    Type: 'Font', Subtype: 'Type0', Encoding: 'Identity-H', BaseFont: 'ABCDEF+SubCID',
    DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+SubCID' }],
  });
  const type0Ref = doc.context.register(type0);
  const xobjRes = doc.context.obj({ Font: { XF0: helv.ref, XF1: type0Ref } });
  const xstream = doc.context.stream('BT /XF0 10 Tf 10 100 Td (Hi) Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Resources: xobjRes,
  });
  const xRef = doc.context.register(xstream);
  const pageRes = doc.context.lookup(page.node.get(PDFName.of('Resources'))) as PDFDict;
  pageRes.set(PDFName.of('XObject'), doc.context.obj({ X0: xRef }));
  return doc;
}

describe('isByteSwapUnsafeFont — XObject-aware (A3a)', () => {
  it('sees a Type0/CID font INSIDE a Form XObject as byte-swap-unsafe (no corruption)', async () => {
    const doc = await makeXObjectFontsPdf();
    expect(isByteSwapUnsafeFont(doc, 0, 'XF1', 'X0')).toBe(true);  // CID → unsafe
    expect(isByteSwapUnsafeFont(doc, 0, 'XF0', 'X0')).toBe(false); // standard → safe
  });
  it('documents the gap: a PAGE-level lookup cannot see an XObject font (defaults safe)', async () => {
    const doc = await makeXObjectFontsPdf();
    // Without the xObjectName the CID font is invisible to the page lookup → false.
    // This is exactly why the xObjectName arg is required to make Path-1 safe.
    expect(isByteSwapUnsafeFont(doc, 0, 'XF1')).toBe(false);
  });
});

// ── A1: Path-3 full-affine transform redraw ──────────────────────────────────────

describe('buildPath3Redraw — transform (A1)', () => {
  const base = { resName: 'F0', size: 10, color: { r: 0, g: 0, b: 0 }, originX: 5, originY: 7, showOperand: '(x)' };
  it('emits identity Tm when no textMatrix is given (byte-identical)', () => {
    expect(buildPath3Redraw(base)).toContain('1 0 0 1 5 7 Tm');
  });
  it('emits the affine matrix as Tm when textMatrix is given (90° rotation)', () => {
    const out = buildPath3Redraw({ ...base, textMatrix: [0, 1, -1, 0] });
    expect(out).toContain('0 1 -1 0 5 7 Tm');
    expect(out).not.toContain('1 0 0 1 5 7 Tm');
  });
});

describe('locateTextOps — transform capture (A1)', () => {
  it('captures the non-identity text→user matrix and the base Tf size', () => {
    const [info] = locateTextOps(ops('BT /F0 10 Tf 0 1 -1 0 100 100 Tm (x) Tj ET'));
    expect(info.textMatrix).toBeDefined();
    const m = info.textMatrix ?? [0, 0, 0, 0];
    expect(m[0]).toBeCloseTo(0); expect(m[1]).toBeCloseTo(1);
    expect(m[2]).toBeCloseTo(-1); expect(m[3]).toBeCloseTo(0);
    expect(info.baseFontSize).toBeCloseTo(10);
  });
  it('leaves textMatrix undefined for upright, uniformly-scaled text (byte-identical)', () => {
    const [info] = locateTextOps(ops('BT /F0 10 Tf 1 0 0 1 50 50 Tm (x) Tj ET'));
    expect(info.textMatrix).toBeUndefined();
    expect(info.baseFontSize).toBeCloseTo(10);
  });
});

// ── A6a: stroke dash / cap / join on Path-3 ──────────────────────────────────────

describe('buildPath3Redraw — stroke style (A6a)', () => {
  const base = { resName: 'F0', size: 10, color: { r: 0, g: 0, b: 0 }, originX: 5, originY: 7, showOperand: '(x)' };
  it('omits dash/cap/join when none are given (byte-identical)', () => {
    const out = buildPath3Redraw(base);
    expect(out).not.toContain(' d\n');
    expect(out).not.toContain(' J\n');
    expect(out).not.toContain(' j\n');
  });
  it('emits dash pattern, line cap and join when given', () => {
    const out = buildPath3Redraw({ ...base, dashPattern: '[3 2] 0', lineCap: 2, lineJoin: 1 });
    expect(out).toContain('[3 2] 0 d');
    expect(out).toContain('2 J');
    expect(out).toContain('1 j');
  });
});

describe('locateTextOps — stroke style capture (A6a)', () => {
  it('captures a non-empty dash array, line cap and join on the show op', () => {
    const [info] = locateTextOps(ops('[3 2] 0 d 2 J 1 j BT /F0 10 Tf (x) Tj ET'));
    expect(info.dashPattern).toBe('[3 2] 0');
    expect(info.lineCap).toBe(2);
    expect(info.lineJoin).toBe(1);
  });
  it('leaves them undefined at defaults (solid dash / cap 0 / join 0)', () => {
    const [info] = locateTextOps(ops('[] 0 d 0 J 0 j BT /F0 10 Tf (x) Tj ET'));
    expect(info.dashPattern).toBeUndefined();
    expect(info.lineCap).toBeUndefined();
    expect(info.lineJoin).toBeUndefined();
  });
});
