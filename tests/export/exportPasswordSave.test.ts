/**
 * WS7 round 10, safety lens P2 — "Lock PDF" left strings in PLAINTEXT, and broke them for the reader.
 *
 * pdf-lib's writer encrypts `PDFStream` objects only. Every other string — a link's /URI, a note's
 * /Contents, /Info — is written as-is, while the /Encrypt dictionary tells a compliant reader that
 * every string IS encrypted. So a locked export leaked those strings to anyone with a text editor,
 * AND a reader with the correct password "decrypted" the plaintext into garbage: measured, pdf.js
 * with the password read both annotations as "".
 *
 * Saving with object streams puts ordinary objects inside compressed, encrypted streams, which
 * fixes both halves. It is applied ONLY when a password is set: the signer consumes the assembled
 * bytes and refuses xref streams (`assertClassicXref`), so the password-less save must stay classic.
 * What stays uncompressed, and therefore plaintext, is bounded in SECURITY.md.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import { ExportService, type IExportContext } from '../../src/export/exportService';

const URI_TOKEN = 'R10URITOKEN';
const NOTE_TOKEN = 'R10NOTETOKEN';
// Limits row 15 (C8): a note written INLINE in the page's /Annots array rather than as its own object. The page
// dictionary is always written outside object streams, so an inline annotation rode along with it in plaintext.
const INLINE_TOKEN = 'C8INLINETOKEN';

async function sourceBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const link = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 60, 60],
    A: { S: 'URI', URI: PDFString.of(`https://leak.example/${URI_TOKEN}`) },
  }));
  const note = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [100, 10, 130, 40], Contents: PDFString.of(NOTE_TOKEN),
  }));
  const inline = ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [160, 10, 190, 40], Contents: PDFString.of(INLINE_TOKEN),
  });
  page.node.set(PDFName.of('Annots'), ctx.obj([link, note, inline]));
  return doc.save({ useObjectStreams: false });
}

function buildService(src: Uint8Array, password: { user: string; owner: string } | null) {
  const downloads: Blob[] = [];
  const errors: string[] = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const ctx = {
    documentModel: {
      pageCount: 1,
      currentPageIndex: 0,
      pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 }],
      sourcePdfs: new Map([['s1', { bytes: src }]]),
      watermark: { enabled: false },
      bates: { enabled: false },
    },
    elements: [],
    formValues: {},
    currentFilename: 'report.pdf',
    exportPassword: password,
    inkLayer: { getStrokes: () => [] },
    reportError: { info() {}, warn() {}, error: (k: string) => errors.push(k) },
    progress: { begin: () => handle },
    cleanEmptyTextElements() {},
    renderCurrentPage: () => Promise.resolve(),
    rebuildElementLayer() {},
  } as unknown as IExportContext;
  const svc = new ExportService(ctx);
  (svc as unknown as { _downloadBlob: (b: Blob, f: string) => void })._downloadBlob = blob => { downloads.push(blob); };
  return { svc, downloads, errors, ctx };
}

// The third field: does this path write pdf-lib's /Info (Producer "…Hopding/pdf-lib")? The three
// user-facing downloads build with `cleanMetadata` and write none; `downloadPage` keeps the stamp.
// The fourth: does the path keep a classic xref when unlocked? Every path that can feed the signer
// must; compress never does, because object streams ARE its optimisation.
const ENTRY_POINTS: Array<[string, (svc: ExportService) => Promise<void>, boolean, boolean]> = [
  ['downloadPDF', svc => svc.downloadPDF(), false, true],
  ['downloadPageRange', svc => svc.downloadPageRange([0]), false, true],
  ['downloadFlattened', svc => svc.downloadFlattened(), false, true],
  ['downloadPage', svc => svc.downloadPage(0), true, true],
  // WS7 round 11, safety lens P2: sanitize never applied the password, so a locked document's
  // "sanitized" copy opened with no password at all. The sanitizer strips /Info, so it writes none.
  ['sanitizeAndDownload', svc => svc.sanitizeAndDownload(), false, true],
  // WS7 round 12, completeness F7: compress applies the password on its own save and had no pin. The
  // lossy mode rasterises through a canvas, so its case is in tests/browser/compress.browser.test.ts.
  ['compressAndDownload (lossless)', svc => svc.compressAndDownload({ mode: 'lossless' }), false, false],
  // Limits row 27: "shrink images" saves through the same seam; this fixture has no JPEG, so what it pins is
  // that the mode reaches the password (its re-encode is in tests/browser/compress-images.browser.test.ts).
  ['compressAndDownload (images)', svc => svc.compressAndDownload({ mode: 'images', dpi: 150, quality: 0.8 }), false, false],
];

async function exported(run: (svc: ExportService) => Promise<void>, password: { user: string; owner: string } | null): Promise<Uint8Array> {
  const { svc, downloads, errors } = buildService(await sourceBytes(), password);
  await run(svc);
  expect(errors).toEqual([]);
  expect(downloads).toHaveLength(1);
  return new Uint8Array(await downloads[0].arrayBuffer());
}

const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

describe.each(ENTRY_POINTS)('%s with an export password', (_name, run, stampsInfo) => {
  it('writes no annotation string in plaintext', async () => {
    const text = latin1(await exported(run, { user: 'u-pass', owner: 'o-pass' }));
    expect(text).toContain('/Encrypt');
    expect(text).not.toContain(URI_TOKEN);
    expect(text).not.toContain(NOTE_TOKEN);
    expect(text).not.toContain(INLINE_TOKEN);
  });

  it('and a reader with the password reads the strings back intact', async () => {
    const bytes = await exported(run, { user: 'u-pass', owner: 'o-pass' });
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: bytes.slice(0), password: 'u-pass' }).promise;
    const annots = await (await doc.getPage(1)).getAnnotations() as Array<{ url?: string; contentsObj?: { str: string } }>;
    expect(annots.some(a => a.url === `https://leak.example/${URI_TOKEN}`)).toBe(true);
    expect(annots.some(a => a.contentsObj?.str === NOTE_TOKEN)).toBe(true);
    expect(annots.some(a => a.contentsObj?.str === INLINE_TOKEN)).toBe(true);
  });

  it('leaves no document-information string in plaintext (SECURITY.md § "Lock PDF")', async () => {
    const bytes = await exported(run, { user: 'u-pass', owner: 'o-pass' });
    expect(latin1(bytes)).not.toContain('Hopding');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: bytes.slice(0), password: 'u-pass' }).promise;
    const { info } = await doc.getMetadata() as { info: { Producer?: string } };
    if (stampsInfo) {
      expect(info.Producer).toContain('Hopding'); // present, encrypted, and readable with the password
    } else {
      // Non-vacuity: this path writes no /Info at all, even unlocked — so there was nothing to leak.
      expect(info.Producer).toBeUndefined();
      expect(latin1(await exported(run, null))).not.toContain('Hopding');
    }
  });
});

// A close, or another PDF opened, forgets the lock of the document it leaves (each belongs to one document). The export
// read it at its very end, so a file the user had locked was written with no password at all.
describe.each(ENTRY_POINTS)('%s of a locked document that is closed meanwhile', (_name, run) => {
  it('still writes the file locked', async () => {
    const { svc, downloads, errors, ctx } = buildService(await sourceBytes(), { user: 'u-pass', owner: 'o-pass' });
    const { begin } = ctx.progress;
    let left = false;
    // The microtask runs at the export's first wait after it began: long before any byte is written.
    ctx.progress.begin = (...a) => { queueMicrotask(() => { left = downloads.length === 0; ctx.exportPassword = null; }); return begin(...a); };
    await run(svc);
    expect(left, 'the close must land before the file is written').toBe(true);
    expect(errors).toEqual([]);
    expect(downloads).toHaveLength(1);
    expect(latin1(new Uint8Array(await downloads[0].arrayBuffer()))).toContain('/Encrypt');
  });
});

describe.each(ENTRY_POINTS.filter(([, , , classic]) => classic))('%s WITHOUT a password (control)', (_name, run) => {
  it('keeps the classic xref save the signer needs', async () => {
    const text = latin1(await exported(run, null));
    expect(text).toMatch(/\nxref\s/);
    expect(text).not.toContain('/ObjStm');
    expect(text).toContain(URI_TOKEN); // unencrypted, so plaintext is correct here
    // The hoist runs only under a password: unlocked, the inline note stays inline in the page dictionary.
    expect(text).toMatch(/\/Annots \[[^\]]*<<[^>]*C8INLINETOKEN/);
  });
});

describe('compressAndDownload (lossless) WITHOUT a password (control)', () => {
  it('writes no /Encrypt — so the locked case\'s /Encrypt is the password\'s doing', async () => {
    const entry = ENTRY_POINTS.find(([name]) => name.startsWith('compressAndDownload'));
    expect(entry).toBeDefined();
    const text = latin1(await exported((entry as (typeof ENTRY_POINTS)[number])[1], null));
    expect(text).not.toContain('/Encrypt');
    expect(text).toContain('/ObjStm');
  });
});

describe('a page whose /Annots is not an array (malformed; pdf.js ignores it) — limits row 15', () => {
  const TOKEN = 'C8MALFORMEDTOKEN';
  async function malformedSource(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    page.node.set(PDFName.of('Annots'), doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 40, 40], Contents: PDFString.of(TOKEN) }));
    return doc.save({ useObjectStreams: false });
  }

  it('a locked export still succeeds, and the stray dictionary\'s string is not written in plaintext', async () => {
    const { svc, downloads, errors } = buildService(await malformedSource(), { user: 'u-pass', owner: 'o-pass' });
    await svc.downloadPDF();
    expect(errors).toEqual([]);
    expect(downloads).toHaveLength(1);
    const text = latin1(new Uint8Array(await downloads[0].arrayBuffer()));
    expect(text).toContain('/Encrypt');
    expect(text).not.toContain(TOKEN);
  });

  it('unlocked, the same file exports with the dictionary untouched (control)', async () => {
    const { svc, downloads, errors } = buildService(await malformedSource(), null);
    await svc.downloadPDF();
    expect(errors).toEqual([]);
    expect(latin1(new Uint8Array(await downloads[0].arrayBuffer()))).toMatch(/\/Annots <<[^>]*C8MALFORMEDTOKEN/);
  });
});
