/**
 * Shared fixture: a one-page PDF (612 × 792) whose content stream is exactly the given string, plus a reader that asks
 * pdf.js what the page shows. The true-edit engine places text by its own reading of the stream, so a test that asked
 * the engine where its text went would agree with any mistake it makes; pdf.js is the independent reader.
 *
 * Fonts F1 (Helvetica) and F2 (Helvetica-Bold) are the non-embedded base-14 ones; `fonts` adds or replaces entries.
 */
import { PDFDocument, PDFArray, PDFName, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface ContentPdfOptions {
  fonts?: Record<string, Record<string, unknown>>;
  /** Extra page /Resources entries (ExtGState, Properties …). */
  resources?: Record<string, unknown>;
  /** A form XObject `/Fm0`, its own content sharing the page's fonts. */
  form?: { content: string; resources?: Record<string, unknown> };
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
  rotate?: number;
}

export async function makeContentPdf(content: string, o: ContentPdfOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const base = (name: string) => ({ Type: 'Font', Subtype: 'Type1', BaseFont: name, Encoding: 'WinAnsiEncoding' });
  const Font = Object.fromEntries(Object.entries({ F1: base('Helvetica'), F2: base('Helvetica-Bold'), ...o.fonts })
    .map(([k, v]) => [k, ctx.register(ctx.obj(v as never))]));
  const form = o.form && ctx.register(ctx.stream(o.form.content, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources: { Font, ...o.form.resources },
  } as never));
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font, ...(form ? { XObject: { Fm0: form } } : {}), ...o.resources } as never));
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
  if (o.mediaBox) page.node.set(PDFName.of('MediaBox'), ctx.obj(o.mediaBox));
  if (o.cropBox) page.node.set(PDFName.of('CropBox'), ctx.obj(o.cropBox));
  if (o.rotate) page.node.set(PDFName.of('Rotate'), ctx.obj(o.rotate));
  return doc.save();
}

export const loadContentPdf = async (content: string, o?: ContentPdfOptions): Promise<PDFDocument> =>
  PDFDocument.load(await makeContentPdf(content, o), { updateMetadata: false });

export interface ShownText { str: string; x: number; y: number; size: number; up: number; width: number }

/** The non-blank text items pdf.js reads on page 1, rounded: origin, glyph size, sign of the up direction, width. */
export async function shownText(source: PDFDocument | Uint8Array): Promise<ShownText[]> {
  const data = source instanceof Uint8Array ? source.slice() : await source.save();
  const task = pdfjs.getDocument({ data, verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const { items } = await page.getTextContent();
    const r = (n: number): number => Math.round(n * 10) / 10;
    return (items as { str: string; transform: number[]; width: number }[]).filter(i => i.str.trim()).map(i => ({
      str: i.str, x: r(i.transform[4]), y: r(i.transform[5]), size: r(Math.hypot(i.transform[2], i.transform[3])),
      up: Math.sign(i.transform[3]), width: r(i.width),
    }));
  } finally {
    await task.destroy();
  }
}

/** The stroke colour in force at each show op of page 1, as pdf.js resolves it. */
export async function strokesOf(doc: PDFDocument): Promise<string[]> {
  const task = pdfjs.getDocument({ data: await doc.save(), verbosity: 0 });
  try {
    const { fnArray, argsArray } = await (await (await task.promise).getPage(1)).getOperatorList();
    const out: string[] = [], stack: string[] = [];
    let stroke = '#000000';
    fnArray.forEach((fn: number, i: number) => {
      if (fn === pdfjs.OPS.save) stack.push(stroke);
      else if (fn === pdfjs.OPS.restore) stroke = stack.pop() ?? stroke;
      else if (fn === pdfjs.OPS.setStrokeRGBColor) [stroke] = argsArray[i];
      else if (fn === pdfjs.OPS.showText) out.push(stroke);
    });
    return out;
  } finally {
    await task.destroy();
  }
}

/** The page's decoded content, as a byte string. */
export function pageStream(doc: PDFDocument): string {
  const c = doc.getPage(0).node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map(r => doc.context.lookup(r)) : [c];
  return streams.map(s => Array.from(decodePDFRawStream(s as PDFRawStream).decode(), b => String.fromCharCode(b)).join('')).join('\n');
}
