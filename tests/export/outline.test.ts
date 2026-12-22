/**
 * export-11 — a download keeps the bookmarks and page labels of the pages it keeps, and nothing of the ones it leaves out.
 * Read back with pdf.js, which shares no code with the writer.
 */
import { describe, it, expect } from 'vitest';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { carryOutline } from '../../src/export/outline';
import { RedactionElement } from '../../src/elements/redactionElement';

type Mark = { title: string; to?: PDFObject | PDFRef | unknown; a?: Record<string, unknown>; kids?: Mark[]; closed?: boolean; more?: Record<string, unknown> };

async function blank(n: number): Promise<PDFDocument> {
  const d = await PDFDocument.create({ updateMetadata: false });
  for (let i = 0; i < n; i++) d.addPage([300, 400]).drawText(`page ${i + 1}`, { x: 20, y: 200 });
  return d;
}

/** Give `d` these bookmarks; `to` is a page index, or anything to write as the destination. */
function mark(d: PDFDocument, marks: Mark[]): void {
  const ctx = d.context;
  const level = (items: Mark[], parent: PDFRef): { First: PDFRef; Last: PDFRef } => {
    const refs = items.map(() => ctx.nextRef());
    items.forEach((m, i) => ctx.assign(refs[i], ctx.obj({
      Title: PDFHexString.fromText(m.title), Parent: parent,
      ...(i ? { Prev: refs[i - 1] } : {}), ...(refs[i + 1] ? { Next: refs[i + 1] } : {}),
      ...(typeof m.to === 'number' ? { Dest: [d.getPage(m.to).ref, 'XYZ', 10, 350, null] } : m.to ? { Dest: m.to } : {}),
      ...(m.a ? { A: m.a } : {}),
      ...(m.kids ? { ...level(m.kids, refs[i]), Count: m.closed ? -m.kids.length : m.kids.length } : {}),
      ...m.more,
    } as never)));
    return { First: refs[0], Last: refs[refs.length - 1] };
  };
  const root = ctx.nextRef();
  ctx.assign(root, ctx.obj({ Type: 'Outlines', ...level(marks, root) }));
  d.catalog.set(PDFName.of('Outlines'), root);
}

const save = (d: PDFDocument): Promise<Uint8Array> => d.save({ useObjectStreams: false });
const has = (bytes: Uint8Array, title: string): boolean =>
  Buffer.from(bytes).toString('latin1').includes(PDFHexString.fromText(title).asString());

/** An export of `pages` ([source, source page] pairs) of these sources, and what it warned about. */
function service(sources: Record<string, Uint8Array>, pages: Array<[string, number]>, elements: unknown[] = []) {
  const said: string[] = [];
  const handle = { done() {}, failed() {}, update() {}, setFraction() {} };
  const svc = new ExportService({
    documentModel: {
      pageCount: pages.length, currentPageIndex: 0,
      pages: pages.map(([s, n], i) => ({ id: `p${i}`, sourcePdfId: s, sourcePageNum: n + 1, rotation: 0 })),
      sourcePdfs: new Map(Object.entries(sources).map(([k, bytes]) => [k, { bytes }])),
      watermark: { enabled: false }, bates: { enabled: false },
    },
    elements, formValues: {}, currentFilename: 'o.pdf', exportPassword: null, inkLayer: { getStrokes: () => [] },
    reportError: { info() {}, warn: (k: string) => said.push(k), error() {} },
    progress: { begin: () => handle }, cleanEmptyTextElements() {}, renderCurrentPage: () => Promise.resolve(), rebuildElementLayer() {},
  } as unknown as IExportContext);
  return { svc, said };
}

type Node = { title: string; dest: unknown; url: string | null; count?: number; bold: boolean; items: Node[] };

/** The bookmarks as pdf.js reads them: `title>page`, children in brackets. */
async function read(bytes: Uint8Array): Promise<{ marks: string; labels: string[] | null; tree: Node[] }> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    const show = async (n: Node): Promise<string> => {
      const at = Array.isArray(n.dest) ? await doc.getPageIndex(n.dest[0]) + 1 : n.url ?? '-';
      const kids = await Promise.all(n.items.map(show));
      return `${n.title}>${at}${kids.length ? `[${kids.join(' ')}]` : ''}`;
    };
    const tree = (await doc.getOutline() ?? []) as unknown as Node[];
    return { marks: (await Promise.all(tree.map(show))).join(' '), labels: await doc.getPageLabels(), tree };
  } finally { await doc.loadingTask.destroy(); }
}

const all = (s: string, n: number): Array<[string, number]> => Array.from({ length: n }, (_, i) => [s, i]);

describe('bookmarks in a download', () => {
  it('keeps titles, order, levels, the open state, the colour and the place', async () => {
    const d = await blank(3);
    mark(d, [
      { title: 'Café № 1', to: 0, kids: [{ title: 'a', to: 1 }, { title: 'b', to: 2 }] },
      { title: 'الفصل', to: 1, closed: true, more: { F: 2, C: [1, 0, 0] }, kids: [{ title: 'c', to: 2 }] },
    ]);
    const out = await read(await service({ s: await save(d) }, all('s', 3)).svc.assemblePdfBytes());
    expect(out.marks).toBe('Café № 1>1[a>2 b>3] الفصل>2[c>3]');
    expect(out.tree.map(n => n.count)).toEqual([2, -1]);
    expect(out.tree[1].bold).toBe(true);
    expect((out.tree[0].dest as unknown[]).slice(2)).toEqual([10, 350, null]);
  });

  it('follows a named destination, in a name tree and in the old dictionary, and a GoTo action', async () => {
    const d = await blank(3), ctx = d.context;
    const kid = ctx.register(ctx.obj({ Limits: [PDFString.of('x'), PDFString.of('x')], Names: [PDFString.of('x'), { D: [d.getPage(2).ref, 'Fit'] }] } as never));
    d.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: { Kids: [kid] } }));
    d.catalog.set(PDFName.of('Dests'), ctx.obj({ old: [d.getPage(1).ref, 'Fit'] }));
    mark(d, [{ title: 'tree', to: PDFString.of('x') }, { title: 'dict', to: PDFName.of('old') }, { title: 'act', a: { S: 'GoTo', D: PDFHexString.of('78') } }]);
    const { svc } = service({ s: await save(d) }, [['s', 2], ['s', 1]]);
    expect((await read(await svc.assemblePdfBytes())).marks).toBe('tree>1 dict>2 act>1');
  });

  it('leaves out a bookmark to a page left out, title and all, and moves up what was under it', async () => {
    const d = await blank(3);
    mark(d, [
      { title: 'gone-title', to: 0, kids: [{ title: 'kept', to: 1 }] },
      { title: 'group', kids: [{ title: 'gone-too', to: 0 }, { title: 'last', to: 2 }] },
      { title: 'empty-group', kids: [{ title: 'gone-again', to: 0 }] },
      { title: 'unreadable', to: PDFString.of('nowhere'), kids: [{ title: 'under', to: 2 }] },
    ]);
    const bytes = await service({ s: await save(d) }, [['s', 1], ['s', 2]]).svc.assemblePdfBytes();
    expect((await read(bytes)).marks).toBe('kept>1 group>-[last>2] under>2');
    for (const t of ['gone-title', 'gone-too', 'empty-group', 'gone-again', 'unreadable']) expect(has(bytes, t), t).toBe(false);
    expect(has(bytes, 'kept')).toBe(true); // the control: a kept title IS found this way
  });

  it('keeps web addresses that are safe, and no other action', async () => {
    const d = await blank(1);
    mark(d, [
      { title: 'web', a: { S: 'URI', URI: PDFString.of('https://example.com/a') } },
      { title: 'js', a: { S: 'JavaScript', JS: PDFString.of('app.alert(1)') } },
      { title: 'bad', a: { S: 'URI', URI: PDFString.of('javascript:alert(1)') } },
    ]);
    const bytes = await service({ s: await save(d) }, all('s', 1)).svc.assemblePdfBytes();
    expect((await read(bytes)).marks).toBe('web>https://example.com/a js>- bad>-');
    expect(Buffer.from(bytes).toString('latin1')).not.toMatch(/app\.alert|javascript:/);
  });

  it('writes an address so that nothing in it can end the string or add an action', async () => {
    const urls = ['https://e.com/a)b', 'https://e.com/a\\b(', 'https://e.com/x) /S /JavaScript /JS (needle'];
    const d = await blank(1);
    mark(d, urls.map(u => ({ title: 'u', a: { S: 'URI', URI: PDFHexString.fromText(u) } })));
    const bytes = await service({ s: await save(d) }, all('s', 1)).svc.assemblePdfBytes();
    const re = await PDFDocument.load(bytes, { updateMetadata: false });
    const got: string[] = [];
    const root = re.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    for (let n = root.lookupMaybe(PDFName.of('First'), PDFDict); n; n = n.lookupMaybe(PDFName.of('Next'), PDFDict)) {
      const a = n.lookup(PDFName.of('A'), PDFDict);
      expect(a.keys().map(String)).toEqual(['/S', '/URI']);
      expect(String(a.get(PDFName.of('S')))).toBe('/URI');
      got.push(decodeURIComponent(a.lookup(PDFName.of('URI'), PDFString).decodeText()));
    }
    // An address is ASCII in a PDF: what is not allowed in one is percent-coded, and pdf.js opens the same place.
    const place = (u: string | null): string => decodeURIComponent(new URL(u ?? '').href);
    expect(got).toEqual(urls.map(place));
    expect((await read(bytes)).tree.map(n => place(n.url))).toEqual(urls.map(place));
  });

  it('with a Lock PDF password: titles, addresses and labels are encrypted, and read back with it', async () => {
    const d = await blank(2);
    mark(d, [{ title: 'Title-needle', to: 1 }, { title: 'web', a: { S: 'URI', URI: PDFString.of('https://needle.example/') } }]);
    d.catalog.set(PDFName.of('PageLabels'), d.context.obj({ Nums: [0, { P: PDFString.of('Label-needle-'), S: 'D' }] } as never));
    const { svc } = service({ s: await save(d) }, all('s', 2));
    const priv = svc as unknown as { _assemblePdfDoc(): Promise<PDFDocument>; _saveForExport(p: PDFDocument, l: unknown): Promise<Uint8Array> };
    const bytes = await priv._saveForExport(await priv._assemblePdfDoc(), { user: 'u', owner: 'o' });
    const raw = Buffer.from(bytes).toString('latin1');
    for (const t of ['Title-needle', 'Label-needle-']) expect(has(bytes, t), t).toBe(false);
    expect(raw).toContain('/Encrypt');
    expect(raw).not.toMatch(/needle/);
    const doc = await pdfjs.getDocument({ data: bytes.slice(), password: 'u' }).promise;
    const tree = await doc.getOutline();
    expect(tree.map(n => n.title)).toEqual(['Title-needle', 'web']);
    expect(tree[1].url).toBe('https://needle.example/');
    expect(await doc.getPageLabels()).toEqual(['Label-needle-1', 'Label-needle-2']);
    await doc.loadingTask.destroy();
  });

  it('puts two documents one after the other, and points a repeated page at its first copy', async () => {
    const a = await blank(2), b = await blank(1);
    mark(a, [{ title: 'A', to: 1 }]);
    mark(b, [{ title: 'B', to: 0 }]);
    const { svc } = service({ a: await save(a), b: await save(b) }, [['b', 0], ['a', 1], ['a', 0], ['a', 1]]);
    expect((await read(await svc.assemblePdfBytes())).marks).toBe('B>1 A>2');
  });

  it('ends on a chain that loops, and copies no object of the source', async () => {
    const d = await blank(1), ctx = d.context;
    const one = ctx.nextRef(), root = ctx.nextRef();
    ctx.assign(one, ctx.obj({ Title: PDFString.of('loop'), Parent: root, Next: one, First: one, Dest: [d.getPage(0).ref, 'Fit'], SE: { S: 'StructNeedle' } }));
    ctx.assign(root, ctx.obj({ First: one, Last: one }));
    d.catalog.set(PDFName.of('Outlines'), root);
    const bytes = await service({ s: await save(d) }, all('s', 1)).svc.assemblePdfBytes();
    expect((await read(bytes)).marks).toBe('loop>1');
    expect(Buffer.from(bytes).toString('latin1')).not.toContain('StructNeedle');
  });

  it('reads a book-sized list, and a tree nested past any real one, without failing', async () => {
    const d = await blank(1);
    let deep: Mark = { title: 'leaf', to: 0 };
    for (let i = 0; i < 300; i++) deep = { title: `d${i}`, to: 0, kids: [deep] };
    mark(d, [...Array.from({ length: 12_000 }, (_, i) => ({ title: `m${i}`, to: 0 })), deep]);
    const { tree } = await read(await service({ s: await save(d) }, all('s', 1)).svc.assemblePdfBytes());
    expect(tree).toHaveLength(12_001);
    expect(tree[11_999].title).toBe('m11999');
  });

  it('with a redaction anywhere there are none, and the user is told once', async () => {
    const d = await blank(2);
    mark(d, [{ title: 'secret-name', to: 1 }]);
    d.catalog.set(PDFName.of('PageLabels'), d.context.obj({ Nums: [0, { S: 'r' }] }));
    const el = new RedactionElement(10, 10, 50, 20, 'p0');
    const { svc, said } = service({ s: await save(d) }, all('s', 2), [el]);
    // Only the clean page is exported, so jsdom draws no picture; the redaction is still in the document.
    const pages = (svc as unknown as { _ctx: IExportContext })._ctx.documentModel.pages;
    const doc = await (svc as unknown as { _assemblePdfDoc(a: undefined, b: unknown): Promise<PDFDocument> })._assemblePdfDoc(undefined, [pages[1]]);
    const bytes = await save(doc);
    expect(has(bytes, 'secret-name')).toBe(false);
    expect((await read(bytes)).labels).toBeNull();
    expect(said).toEqual(['toast.bookmarksLeftOut']);
  });

  it('says nothing about a document that had none, and adds nothing to it', async () => {
    const d = await blank(2);
    const el = new RedactionElement(10, 10, 50, 20, 'p0');
    const { svc, said } = service({ s: await save(d) }, all('s', 2), [el]);
    const pages = (svc as unknown as { _ctx: IExportContext })._ctx.documentModel.pages;
    await (svc as unknown as { _assemblePdfDoc(a: undefined, b: unknown): Promise<PDFDocument> })._assemblePdfDoc(undefined, [pages[1]]);
    expect(said).toEqual([]);
    const out = await PDFDocument.create(), before = (await save(out)).length;
    await carryOutline(out, [{ source: d, index: 0, ref: d.getPage(0).ref }]);
    expect((await save(out)).length).toBe(before);
  });
});

describe('page labels in a download', () => {
  const labelled = async (): Promise<Uint8Array> => {
    const d = await blank(5);
    d.catalog.set(PDFName.of('PageLabels'), d.context.obj({ Nums: [0, { S: 'r' }, 2, { S: 'D' }, 4, { P: PDFString.of('A-'), S: 'D', St: 7 }] } as never));
    return save(d);
  };

  it('are the same for the same pages', async () => {
    expect((await read(await service({ s: await labelled() }, all('s', 5)).svc.assemblePdfBytes())).labels).toEqual(['i', 'ii', '1', '2', 'A-7']);
  });

  it('go with their page when pages are left out or moved; a page with none is numbered by its place', async () => {
    const { svc } = service({ s: await labelled(), t: await save(await blank(1)) }, [['s', 4], ['s', 1], ['t', 0], ['s', 3]]);
    expect((await read(await svc.assemblePdfBytes())).labels).toEqual(['A-7', 'ii', '3', '2']);
  });

  it('a document without any gets none', async () => {
    expect((await read(await service({ s: await save(await blank(2)) }, all('s', 2)).svc.assemblePdfBytes())).labels).toBeNull();
  });
});
