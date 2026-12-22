import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib';
import { deflateSync } from 'node:zlib';
import { stripJpegMetadata } from '../../src/utils/jpegMetadata';
import { sanitizePdf } from '../../src/utils/pdfSanitizer';

const ascii = (s: string) => [...s].map(c => c.charCodeAt(0));
const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const JFIF = seg(0xe0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const ICC = seg(0xe2, [...ascii('ICC_PROFILE\0'), 1, 1, 9, 9]);
const ADOBE = seg(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1]);
const DQT = seg(0xdb, [0, ...Array.from({ length: 64 }, () => 1)]);
const SOF = seg(0xc0, [8, 0, 2, 0, 3, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0]);
const SCAN = [...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 0xff, 0, 2, 0xff, 0xd0, 3, 0xff, 0, 0xe1];
const EXIF = seg(0xe1, [...ascii('Exif\0\0GPS-SECRET-48.8584N owner Jane Doe'), 0xff, 0xd9, 0xff, 0xda]);
const XMP = seg(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>XMP-SECRET</x:xmpmeta>'));
const XMP_EXT = seg(0xe1, ascii('http://ns.adobe.com/xmp/extension/\0XMPEXT-SECRET'));
const IPTC = seg(0xed, ascii('Photoshop 3.0\x008BIM-IPTC-SECRET'));
const COMMENT = seg(0xfe, ascii('COMMENT-SECRET'));
const MPF = seg(0xe2, ascii('MPF\0MPF-SECRET'));
const CLEAN = [...SOI, ...JFIF, ...ICC, ...ADOBE, ...DQT, ...SOF, ...SCAN, ...EOI];
const strip = (...parts: number[][]) => Array.from(stripJpegMetadata(new Uint8Array(parts.flat())));

describe('stripJpegMetadata', () => {
  it('drops EXIF, XMP, Photoshop, comment and unknown application blocks, wherever they sit in the header', () => {
    expect(strip(SOI, EXIF, JFIF, XMP, ICC, XMP_EXT, ADOBE, IPTC, DQT, COMMENT, SOF, MPF, seg(0xe5, ascii('maker')), SCAN, EOI)).toEqual(CLEAN);
  });

  it('drops what follows the end of the image: a second picture carries its own EXIF', () => {
    expect(strip(CLEAN, SOI, EXIF, SCAN, EOI)).toEqual(CLEAN);
  });

  it('drops a named block between two scans, and keeps every scan byte', () => {
    expect(strip(SOI, DQT, SOF, SCAN, EXIF, SCAN, IPTC, EOI)).toEqual([...SOI, ...DQT, ...SOF, ...SCAN, ...SCAN, ...EOI]);
    const oddity = seg(0xe5, [1, 2, 3]);
    expect(strip(SOI, SOF, SCAN, oddity, EOI)).toEqual([...SOI, ...SOF, ...SCAN, ...oddity, ...EOI]);
  });

  it('copes with fill bytes, junk before the start and a file cut short', () => {
    expect(strip(SOI, [0xff, 0xff], EXIF, JFIF, SCAN, EOI)).toEqual([...SOI, 0xff, 0xff, ...JFIF, ...SCAN, ...EOI]);
    expect(strip([10, 0xff, 10], SOI, EXIF, SCAN)).toEqual([10, 0xff, 10, ...SOI, ...SCAN]);
    expect(strip(SOI, JFIF, EXIF.slice(0, 20))).toEqual([...SOI, ...JFIF]);
  });

  it('returns the same array when there is nothing to drop, padding after the image included', () => {
    for (const bytes of [CLEAN, [...CLEAN, 0x0d, 0x0a, 0], ascii('not a jpeg'), [], [0xff]]) {
      const input = new Uint8Array(bytes);
      expect(stripJpegMetadata(input)).toBe(input);
    }
  });
});

const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const DIRTY = [...SOI, ...EXIF, ...JFIF, ...XMP, ...IPTC, ...ICC, ...ADOBE, ...DQT, ...SOF, ...SCAN, ...EOI];

async function pdfWith(contents: number[], filter: string | string[], parms?: unknown): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([200, 200]);
  const ctx = doc.context;
  const dict = ctx.obj({
    Type: 'XObject', Subtype: 'Image', Width: 3, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: filter,
    ...(parms ? { DecodeParms: parms as never } : {}),
  });
  page.node.set(PDFName.of('Resources'), ctx.obj({ XObject: { Im0: ctx.register(PDFRawStream.of(dict, new Uint8Array(contents))) } }));
  return doc.save({ useObjectStreams: false });
}
async function imageIn(bytes: Uint8Array): Promise<PDFRawStream> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const image = doc.context.enumerateIndirectObjects().map(([, o]) => o)
    .find((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  if (!image) throw new Error('no image in the output');
  return image;
}

describe('sanitizePdf — a photo carries its own metadata', () => {
  it.each(['DCTDecode', 'DCT'])('takes EXIF, XMP and Photoshop blocks out of a /%s stream and says so', async filter => {
    const src = await pdfWith(DIRTY, filter);
    expect(latin(src)).toContain('GPS-SECRET');
    const { bytes, report } = await sanitizePdf(src);
    expect(latin(bytes)).not.toMatch(/SECRET|Jane Doe/);
    expect(report.imageMetadata).toBe(true);
    const image = await imageIn(bytes);
    expect(Array.from(image.contents)).toEqual(CLEAN);
    expect(image.dict.lookup(PDFName.of('Length'), PDFNumber).asNumber()).toBe(CLEAN.length);
  });

  it('reaches a JPEG packed in an outer filter, and leaves a plain JPEG stream behind', async () => {
    const { bytes, report } = await sanitizePdf(await pdfWith([...deflateSync(Buffer.from(DIRTY))], ['FlateDecode', 'DCTDecode'], [null, { ColorTransform: 1 }]));
    expect(report.imageMetadata).toBe(true);
    const image = await imageIn(bytes);
    expect(Array.from(image.contents)).toEqual(CLEAN);
    expect(image.dict.get(PDFName.of('Filter'))).toBe(PDFName.of('DCTDecode'));
    expect(image.dict.get(PDFName.of('DecodeParms'))?.toString()).toContain('/ColorTransform 1');
  });

  it('refuses a packed JPEG it cannot open, rather than passing it on unread', async () => {
    await expect(sanitizePdf(await pdfWith([1, 2, 3, 4], ['JBIG2Decode', 'DCTDecode']))).rejects.toThrow('SANITIZE_REFUSED');
    const predicted = await pdfWith([...deflateSync(Buffer.from(DIRTY))], ['FlateDecode', 'DCTDecode'], [{ Predictor: 15 }, null]);
    await expect(sanitizePdf(predicted)).rejects.toThrow('SANITIZE_REFUSED');
  });

  it('does not reach a JPEG 2000 picture or one written inline in the page content (SECURITY.md says so)', async () => {
    const jpx = await sanitizePdf(await pdfWith(ascii('JPX uuid box JPX-KEPT'), 'JPXDecode'));
    expect(latin(jpx.bytes)).toContain('JPX-KEPT');
    const doc = await PDFDocument.create({ updateMetadata: false });
    const content = `q BI /W 3 /H 2 /BPC 8 /CS /RGB /F /DCT ID ${String.fromCharCode(...DIRTY)} EI Q`;
    doc.addPage([200, 200]).node.set(PDFName.of('Contents'), doc.context.register(PDFRawStream.of(doc.context.obj({}), new Uint8Array(ascii(content)))));
    const inline = await sanitizePdf(await doc.save({ useObjectStreams: false }));
    expect(latin(inline.bytes)).toContain('GPS-SECRET');
    expect([jpx.report.imageMetadata, inline.report.imageMetadata]).toEqual([false, false]);
  });

  it('leaves a JPEG without metadata byte for byte, and reports nothing for it', async () => {
    const { bytes, report } = await sanitizePdf(await pdfWith(CLEAN, 'DCTDecode'));
    expect(report.imageMetadata).toBe(false);
    expect(Array.from((await imageIn(bytes)).contents)).toEqual(CLEAN);
  });
});
