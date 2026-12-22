/**
 * The signature dictionary PdfSigner writes, and the slot it fills (signing-2, signing-3, signing-5, signing-11): the
 * texts a user types reach a reader unchanged, the signature lands in its own /Contents whatever the document already
 * holds, and a long certificate chain gets the room it needs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PdfSigner } from '../../src/signing/pdfSigner';
import { verifyAllSignatures } from '../../src/signing/cmsVerify';
import { makeCert, packP12, signerCertificateIndex } from './identities';
import type { SignOptions } from '../../src/signing/types';

const VALID = [expect.objectContaining({ digestMatches: true, signatureValid: true })];
let p12: Uint8Array;

beforeAll(() => {
  const id = makeCert([{ name: 'commonName', value: 'Tester' }]);
  p12 = packP12(id.keys.privateKey, [id.cert]);
  // The bundled Arabic font is an asset URL, which only a browser can fetch: serve the file itself.
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(new Uint8Array(readFileSync('src/assets/fonts/NotoNaskhArabic-Regular.ttf')))));
});
afterAll(() => { vi.unstubAllGlobals(); });

/** One blank A5 page, `edit`ed before it is saved. */
async function blank(edit?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([420, 595]);
  edit?.(doc);
  return doc.save({ useObjectStreams: false });
}

async function sign(pdf: Uint8Array, opts: Partial<SignOptions> = {}): Promise<Uint8Array> {
  const { bytes } = await new PdfSigner().sign(pdf, {
    p12: p12.slice(), passphrase: 'pw', page: 0, rect: { x: 20, y: 20, width: 200, height: 80 }, ...opts,
  });
  return bytes;
}

/** The one signature dictionary of a signed file, reached the way a reader does: AcroForm → field → /V. */
async function signatureDict(bytes: Uint8Array): Promise<PDFDict> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const fields = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('Fields'), PDFArray);
  const sig = fields.asArray().map((_, i) => fields.lookup(i, PDFDict)).filter((f) => f.get(PDFName.of('FT')) === PDFName.of('Sig'));
  expect(sig).toHaveLength(1);
  return sig[0].lookup(PDFName.of('V'), PDFDict);
}

describe('the texts of the signature dictionary', () => {
  it('pdf.js, a reader that knows nothing of the signer, finds the signature field', async () => {
    const bytes = await sign(await blank(), { reason: 'I agree :)', location: 'C:\\' });
    const doc = await pdfjs.getDocument({ data: bytes, verbosity: 0 }).promise;
    const annots = await (await doc.getPage(1)).getAnnotations();
    await doc.loadingTask.destroy();
    expect(annots.map((a: { fieldType?: string }) => a.fieldType)).toEqual(['Sig']);
  });

  it.each([
    ['a smiley', 'I agree :)'],
    ['an open parenthesis', 'see (annex'],
    ['a trailing backslash', 'C:\\new\\'],
    ['balanced parentheses (control)', 'see (annex)'],
    ['Arabic', 'أوافق على العقد'],
    ['Polish', 'Paweł Łukasz'],
    ['a decoy slot', `/Contents <${'0'.repeat(20)}> /ByteRange [ 1 2 3 4 ]`],
  ])('%s survives in Reason, Location, ContactInfo and Name', async (_n, text) => {
    const bytes = await sign(await blank(), { reason: text, location: text, contactInfo: text, name: text });
    const dict = await signatureDict(bytes);
    for (const key of ['Reason', 'Location', 'ContactInfo', 'Name']) {
      const v = dict.get(PDFName.of(key));
      expect((v as PDFString | PDFHexString).decodeText(), key).toBe(text);
    }
    expect(await verifyAllSignatures(bytes)).toEqual(VALID);
  });
});

describe('the slot the signature is written into', () => {
  const annot = (doc: PDFDocument, subtype: string, contents: PDFString | PDFHexString): void => {
    const page = doc.getPage(0);
    const ref = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: subtype, Rect: [10, 10, 50, 50], Contents: contents }));
    page.node.addAnnot(ref);
  };

  it.each(['Link', 'Text'])('a %s annotation with a hex-string /Contents signs, and keeps its text', async (subtype) => {
    const bytes = await sign(await blank((doc) => annot(doc, subtype, PDFHexString.fromText('Visit site'))));
    expect(await verifyAllSignatures(bytes)).toEqual(VALID);
    expect(signerCertificateIndex(bytes)).toBe(0);
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const first = doc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    expect((first.get(PDFName.of('Contents')) as PDFHexString).decodeText()).toBe('Visit site');
  });

  it('an all-zero hex /Contents as long as the slot is still not the slot', async () => {
    const bytes = await sign(await blank((doc) => annot(doc, 'Text', PDFHexString.of('0'.repeat(16384)))));
    expect(await verifyAllSignatures(bytes)).toEqual(VALID);
    // The signature is in the dictionary the field points at, not in the annotation.
    expect((await signatureDict(bytes)).lookup(PDFName.of('Contents'), PDFHexString).asString()).toMatch(/^30/);
  });
});

describe('a document whose form or annotation list is an object of its own', () => {
  it.each([true, false])('keeps every field and every annotation beside the signature (indirect: %s)', async (indirect) => {
    const bytes = await sign(await blank((doc) => {
      const page = doc.getPage(0);
      doc.getForm().createTextField('kept').addToPage(page, { x: 20, y: 300, width: 100, height: 20 });
      const name = (n: string) => PDFName.of(n);
      const place = (dict: PDFDict, key: string) => {
        const value = dict.lookup(name(key));
        dict.set(name(key), indirect ? doc.context.register(value as PDFDict) : value as PDFDict);
      };
      place(doc.catalog.lookup(name('AcroForm'), PDFDict), 'Fields');
      place(doc.catalog, 'AcroForm');
      place(page.node, 'Annots');
    }));
    expect(await verifyAllSignatures(bytes)).toEqual(VALID);
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('Fields'), PDFArray).size()).toBe(2);
    expect(doc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).size()).toBe(2);
  });
});

describe('a long certificate chain', () => {
  it('9 certificates of over 1.2 KB each sign, in both profiles', async () => {
    const ca = makeCert([{ name: 'commonName', value: 'Root' }], undefined, 1200);
    const leaf = makeCert([{ name: 'commonName', value: 'Tester' }], ca, 1200);
    const more = Array.from({ length: 7 }, (_, i) => makeCert([{ name: 'commonName', value: `CA ${i}` }], ca, 1200).cert);
    const long = packP12(leaf.keys.privateKey, [leaf.cert, ca.cert, ...more]);
    for (const profile of ['pkcs7', 'pades'] as const) {
      const bytes = await sign(await blank(), { p12: long.slice(), profile });
      expect(await verifyAllSignatures(bytes)).toEqual(VALID);
      expect(signerCertificateIndex(bytes)).toBe(0);
    }
  });
});
