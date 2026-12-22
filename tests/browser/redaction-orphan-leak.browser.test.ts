/**
 * The redaction promise, checked at the BYTE level — because every other way of checking it lies.
 *
 * THREE confirmed leaks, each proven by reverting its fix and watching this file fail (the third added 2026-10-08):
 *
 *  1. A redaction on a BLANK page never reached the rasteriser (the `blank` branch is checked before
 *     `hasRedaction`), so it was an opaque vector rect drawn over live, fully extractable overlay text.
 *  2. `_assemblePdfDoc` pre-copied every needed page, including redaction-bearing ones whose copy is
 *     never `addPage`d. pdf-lib does not garbage-collect, so the un-redacted page still got serialised —
 *     invisible to `getTextContent()` (not in `/Pages`), recoverable from the raw bytes.
 *  3. SEC-1: a page that WAS copied carried the redacted page back through a reference — a link, a form field
 *     spanning both pages, or a `/Resources` dictionary the two pages share (see the SEC-1 block below).
 *
 * #2 was briefly recorded as "could not reproduce end-to-end". That conclusion was an artefact of THIS
 * FILE: `getDocument({ data })` transfers the buffer to the pdf.js worker, so the scan ran over zero
 * bytes and answered "clean" every time. A safety scan that cannot fail is worse than no scan — it
 * launders a leak into a documented non-finding. Hence `.slice(0)` at every `getDocument`, and a hard
 * throw in `leaks()` on an empty buffer.
 *
 * So this file does what the audit's own redaction pin could not: it scans the RAW EXPORTED BYTES,
 * inflating every stream. That is normally the wrong tool — per CLAUDE.md § "A flaky gate", scanning
 * compressed bytes for a short string is a coin flip — which is why the secret here is a long, unique
 * token and the scan DECODES streams rather than pattern-matching the container. The false-positive
 * risk that rule warns about is real; the mitigation is decoding, not avoiding the question.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { unzlibSync } from 'fflate';
import { RedactionElement } from '../../src/elements/redactionElement';
import { TextElement } from '../../src/elements/textElement';
import type { PDFElement } from '../../src/elements/annotationElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const W = 400, H = 300;
/** Long and unique, so a coincidental byte match in compressed data is not a plausible explanation. */
const SECRET = 'CONFIDENTIAL-CASE-4417-WOLGAST-KLEINMACHNOW';

/**
 * Every byte of every stream in `bytes`, inflated where possible, concatenated as latin1 — plus the
 * raw bytes themselves, so an uncompressed stream is covered too.
 */
function decodedBytes(bytes: Uint8Array): string {
  const raw = new TextDecoder('latin1').decode(bytes);
  let all = raw;
  const marker = 'stream';
  for (let i = raw.indexOf(marker); i !== -1; i = raw.indexOf(marker, i + 1)) {
    if (raw.startsWith('endstream', i - 3)) continue;
    let s = i + marker.length;
    if (raw[s] === '\r') s++;
    if (raw[s] === '\n') s++;
    const end = raw.indexOf('endstream', s);
    if (end === -1) continue;
    let slice = bytes.subarray(s, end);
    // TRIM the trailing EOL before the `endstream` keyword. Without this `unzlibSync` THROWS on every
    // pdf-lib stream, the catch swallows it, only the raw bytes get searched — and since pdf-lib
    // Flate-compresses content streams, the scan then finds nothing and the test passes vacuously.
    // That is exactly what the first version of this file did.
    while (slice.length && (slice[slice.length - 1] === 0x0a || slice[slice.length - 1] === 0x0d)) {
      slice = slice.subarray(0, slice.length - 1);
    }
    if (slice.length < 2) continue;
    try {
      all += new TextDecoder('latin1').decode(unzlibSync(slice));
    } catch {
      /* not a zlib stream — the raw copy above already covers it */
    }
  }
  return all;
}

/** Hex-encoded show-op form, e.g. `<434F4E...> Tj`, which is how a CID font emits the same text. */
function hexOf(s: string): string {
  return [...s].map(c => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('');
}

/** The same in UTF-16, which is how pdf-lib writes a bookmark's title: neither form above is in the file then. */
function hex16Of(s: string): string {
  return [...s].map(c => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('');
}

function leaks(bytes: Uint8Array): boolean {
  // A zero-length input can only ever answer "no", so refuse it outright. `getDocument({ data })`
  // TRANSFERS the buffer to the pdf.js worker and leaves `byteLength === 0` behind — which silently made
  // the first version of this scan inert and produced a confident, wrong "the leak does not reproduce".
  // Every `getDocument` call in this file therefore passes `.slice(0)`, and this guard is the backstop.
  if (bytes.byteLength === 0) throw new Error('leaks(): empty buffer — detached by pdf.js?');
  const decoded = decodedBytes(bytes);
  const upper = decoded.toUpperCase();
  return decoded.includes(SECRET) || upper.includes(hexOf(SECRET)) || upper.includes(hex16Of(SECRET));
}

/** Source PDF bytes carrying the secret on page 1, as the title of a bookmark and in a page label (export-11). */
async function secretSource(): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const page = doc.addPage([W, H]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 1, 1) });
  page.drawText(SECRET, { x: 20, y: H - 60, size: 9, font });
  const root = doc.context.nextRef(), item = doc.context.nextRef();
  doc.context.assign(item, doc.context.obj({ Title: PDFString.of(SECRET), Parent: root, Dest: [page.ref, 'Fit'] }));
  doc.context.assign(root, doc.context.obj({ First: item, Last: item }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  doc.catalog.set(PDFName.of('PageLabels'), doc.context.obj({ Nums: [0, { P: PDFString.of(SECRET) }] }));
  return doc.save({ useObjectStreams: false });
}

/**
 * Run the production export over a one-page document carrying `elements`.
 *
 * The cast is scoped to `documentModel` (a class with methods a literal cannot satisfy) rather than
 * applied to the whole ctx: every other field — `elements` above all — stays type-checked, and a missing
 * `elements` is exactly the omission that an outer `as never` let through in a sibling test.
 */
async function assembleWithRedaction(elements: PDFElement[]): Promise<Uint8Array> {
  const { ExportService } = await import('../../src/export/exportService');
  const { InkLayer } = await import('../../src/infra/inkLayer');
  const bytes = await secretSource();
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 1,
      currentPageIndex: 0,
      pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 }],
      sourcePdfs: new Map([['s1', { bytes, doc }]]),
      watermark: { enabled: false },
      bates: { enabled: false },
    } as unknown as import('../../src/core/documentModel').DocumentModel,
    elements,
    formValues: {},
    currentFilename: 'case.pdf',
    exportPassword: null,
    inkLayer: new InkLayer(),
    reportError: {
      info() {},
      // Fail loud: a swallowed render error would make every assertion below meaningless.
      warn(k: string, params?: Record<string, string | number>) { if (k !== 'toast.bookmarksLeftOut') throw new Error(`export warned: ${k} ${JSON.stringify(params ?? {})}`); },
      // Carry the CAUSE, not just the i18n key. `reportError.error(key, err)` is handed the
      // real exception and this ctx used to drop it, so a failure reported a toast name and
      // nothing else — useless for the one thing a rare flake needs, which is its first
      // occurrence being legible. See CLAUDE.md § the orphan-leak flake investigation.
      error(k: string, err?: unknown) { throw new Error(`export errored: ${k}${err === undefined ? '' : ` — ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`}`); },
      silent() {},
    },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {},
    renderCurrentPage: () => Promise.resolve(),
    rebuildElementLayer() {},
  };
  return new ExportService(ctx).assemblePdfBytes();
}

describe('AUDIT — a redacted page leaves NO recoverable copy in the exported bytes', () => {
  it('the un-redacted page is not serialised as an orphan object', async () => {
    // Drives the REAL assembler (`assemblePdfBytes` → `_assemblePdfDoc`), not a hand-rolled copy of it.
    // That distinction is the whole value of this test: the defect lived in the assembler's decision to
    // pre-copy pages it would later rasterise, so a test that performs the copy itself proves nothing
    // about the shipped code — it just re-creates the bug and asserts it exists.
    const redaction = new RedactionElement(15, 30, 320, 30, 'p1', '#000000') as unknown as PDFElement;
    const out = await assembleWithRedaction([redaction]);

    // pdf.js agrees the secret is gone — and that is precisely the false negative that hid this leak.
    const pdf = await pdfjsLib.getDocument({ data: out.slice(0) }).promise;
    const content = await (await pdf.getPage(1)).getTextContent();
    const extracted = (content.items as unknown as { str?: string }[]).map(t => t.str ?? '').join('');
    expect(extracted).not.toContain(SECRET);

    // The real question, and the one the audit's own redaction pin structurally could not ask.
    expect(leaks(out), 'the un-redacted page must not survive as an orphan object').toBe(false);
  });

  it('the scan is non-vacuous — it DOES find the secret when the page is genuinely present', async () => {
    // Without this control, `leaks() === false` above could mean "the scanner is broken".
    const { PDFDocument, StandardFonts, rgb } = await import('@cantoo/pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([W, H]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 1, 1) });
    page.drawText(SECRET, { x: 20, y: H - 60, size: 9, font });
    expect(leaks(await doc.save({ useObjectStreams: false }))).toBe(true);
  });
});

describe('AUDIT — a redaction on a BLANK page removes the overlay text under it (end-to-end)', () => {
  it('the covered text is not extractable from the exported blank page', async () => {
    const { ExportService } = await import('../../src/export/exportService');
    const { InkLayer } = await import('../../src/infra/inkLayer');
    const covered = new TextElement(20, 40, 'p1', { width: 300, height: 20, fontSize: 12 }) as unknown as PDFElement;
    (covered as unknown as { text: string }).text = SECRET;
    const redaction = new RedactionElement(15, 35, 320, 30, 'p1', '#000000') as unknown as PDFElement;
    const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
    const ctx = {
      documentModel: {
        pageCount: 1,
        currentPageIndex: 0,
        // A BLANK page — no source PDF, so the assembler's `blank` branch runs and the redaction
        // never reaches the rasteriser. That branch precedes the `hasRedaction` one, which is how a
        // black box over live overlay text shipped as extractable text.
        pages: [{ id: 'p1', sourcePdfId: 'blank', sourcePageNum: 1, rotation: 0, blankWidth: W, blankHeight: H }],
        sourcePdfs: new Map(),
        watermark: { enabled: false },
        bates: { enabled: false },
      } as unknown as import('../../src/core/documentModel').DocumentModel,
      elements: [covered, redaction],
      formValues: {},
      currentFilename: 'case.pdf',
      exportPassword: null,
      inkLayer: new InkLayer(),
      reportError: {
        info() {},
        warn(k: string, params?: Record<string, string | number>) { throw new Error(`export warned: ${k} ${JSON.stringify(params ?? {})}`); },
        // Carry the CAUSE, not just the i18n key. `reportError.error(key, err)` is handed the
        // real exception and this ctx used to drop it, so a failure reported a toast name and
        // nothing else — useless for the one thing a rare flake needs, which is its first
        // occurrence being legible. See CLAUDE.md § the orphan-leak flake investigation.
        error(k: string, err?: unknown) { throw new Error(`export errored: ${k}${err === undefined ? '' : ` — ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`}`); },
        silent() {},
      },
      progress: { begin: () => handle },
      cleanEmptyTextElements() {},
      renderCurrentPage: () => Promise.resolve(),
      rebuildElementLayer() {},
    };
    const out = await new ExportService(ctx).assemblePdfBytes();

    const pdf = await pdfjsLib.getDocument({ data: out.slice(0) }).promise;
    const content = await (await pdf.getPage(1)).getTextContent();
    const extracted = (content.items as unknown as { str?: string }[]).map(t => t.str ?? '').join('');
    expect(extracted, 'redacted overlay text must not survive on a blank page').not.toContain(SECRET);
    expect(leaks(out), 'nor anywhere in the raw bytes').toBe(false);
  });
});

/**
 * SEC-1 (review 2026-10-07, P0): the redacted page came back through a REFERENCE. The index filter above keeps the
 * assembler from copying a redaction-bearing page — but pdf-lib's copier follows every reference a COPIED page
 * holds, so a contents-page link (`/Dest`) or a form field whose widgets span both pages carried the un-redacted page
 * in whole. Ruled 2026-10-08: the link lands on the redacted page's IMAGE page instead; a widget of that page is cut.
 */
async function linkedSource(via: 'link' | 'field' | 'shared'): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (via === 'shared') {
    // M1-S1 (FPDF/FPDI style): both pages draw a Form XObject from ONE /Resources dictionary, so copying page 1
    // as it is would carry page 2's form — and the secret under page 2's redaction — in that shared dictionary.
    const ctx = doc.context;
    const form = (text: string) => ctx.register(ctx.stream(`BT /F1 9 Tf 20 ${H - 60} Td (${text}) Tj ET`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, W, H],
    }));
    const resources = ctx.register(ctx.obj({ Font: { F1: font.ref }, XObject: { Fm0: form('Contents: see page 2'), Fm1: form(SECRET) } }));
    [0, 1].forEach(i => {
      const p = doc.addPage([W, H]);
      p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`/Fm${i} Do`)));
      p.node.set(PDFName.of('Resources'), resources);
    });
    return doc.save({ useObjectStreams: false });
  }
  const p1 = doc.addPage([W, H]);
  p1.drawText('Contents: see page 2', { x: 20, y: H - 60, size: 9, font });
  const p2 = doc.addPage([W, H]);
  p2.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 1, 1) });
  p2.drawText(SECRET, { x: 20, y: H - 60, size: 9, font });
  const ctx = doc.context;
  if (via === 'link') {
    const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, H - 70, 200, H - 50], Border: [0, 0, 0], Dest: [p2.ref, PDFName.of('Fit')] }));
    p1.node.set(PDFName.of('Annots'), ctx.obj([link]));
  } else {
    const field = ctx.nextRef();
    const w1 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [20, 20, 120, 40], Parent: field, P: p1.ref }));
    const w2 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [20, 20, 120, 40], Parent: field, P: p2.ref }));
    ctx.assign(field, ctx.obj({ FT: 'Tx', T: PDFString.of('name'), Kids: [w1, w2] }));
    p1.node.set(PDFName.of('Annots'), ctx.obj([w1]));
    p2.node.set(PDFName.of('Annots'), ctx.obj([w2]));
  }
  return doc.save({ useObjectStreams: false });
}

async function assembleTwoPages(bytes: Uint8Array, elements: PDFElement[]): Promise<Uint8Array> {
  const { ExportService } = await import('../../src/export/exportService');
  const { InkLayer } = await import('../../src/infra/inkLayer');
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 2,
      currentPageIndex: 0,
      pages: [
        { id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 },
        { id: 'p2', sourcePdfId: 's1', sourcePageNum: 2, rotation: 0 },
      ],
      sourcePdfs: new Map([['s1', { bytes, doc }]]),
      watermark: { enabled: false },
      bates: { enabled: false },
    } as unknown as import('../../src/core/documentModel').DocumentModel,
    elements,
    formValues: {},
    currentFilename: 'case.pdf',
    exportPassword: null,
    inkLayer: new InkLayer(),
    reportError: {
      info() {},
      warn(k: string, params?: Record<string, string | number>) { throw new Error(`export warned: ${k} ${JSON.stringify(params ?? {})}`); },
      error(k: string, err?: unknown) { throw new Error(`export errored: ${k}${err === undefined ? '' : ` — ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`}`); },
      silent() {},
    },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {},
    renderCurrentPage: () => Promise.resolve(),
    rebuildElementLayer() {},
  };
  return new ExportService(ctx).assemblePdfBytes();
}

describe('SEC-1 — a page that references the redacted page does not carry it back', () => {
  const redactPage2 = () => [new RedactionElement(15, 50, 320, 30, 'p2', '#000000') as unknown as PDFElement];

  it('control: without the redaction, page 2\'s text is in the export (the scan can see it)', async () => {
    expect(leaks(await assembleTwoPages(await linkedSource('link'), []))).toBe(true);
  });

  it('a contents link to the redacted page: no copy of it in the bytes, and the link opens its image page', async () => {
    const out = await assembleTwoPages(await linkedSource('link'), redactPage2());
    expect(leaks(out), 'the un-redacted page must not ride in on the link').toBe(false);
    const pdf = await pdfjsLib.getDocument({ data: out.slice(0) }).promise;
    const link = (await (await pdf.getPage(1)).getAnnotations()).find(a => a.subtype === 'Link');
    if (!link) throw new Error('the contents link must survive the export');
    expect(await pdf.getPageIndex(link.dest[0])).toBe(1);
  });

  it('a form field with a widget on the redacted page: no copy of it in the bytes', async () => {
    expect(leaks(await assembleTwoPages(await linkedSource('field'), redactPage2()))).toBe(false);
  });

  it('control: a resources dictionary shared with the redacted page holds its text when nothing is redacted', async () => {
    expect(leaks(await assembleTwoPages(await linkedSource('shared'), []))).toBe(true);
  });

  it('a /Resources dictionary shared with the redacted page: no copy of its form in the bytes (M1-S1)', async () => {
    const out = await assembleTwoPages(await linkedSource('shared'), redactPage2());
    expect(leaks(out), 'the redacted page\'s form must not ride in on the shared dictionary').toBe(false);
    const pdf = await pdfjsLib.getDocument({ data: out.slice(0) }).promise;
    const kept = (await (await pdf.getPage(1)).getTextContent()).items.map(i => ('str' in i ? i.str : '')).join('');
    expect(kept, 'the kept page still draws its own form').toContain('Contents: see page 2');
  });
});
