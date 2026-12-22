/**
 * Which /Contents entries a flatten added, and taking them back out of the page (`redactionLayers.ts`).
 * The pixels are pinned in `tests/browser/redaction-flattened-fields.browser.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, type PDFPage } from '@cantoo/pdf-lib';
import { detachFlattened, watchFlattening } from '../../src/export/redactionLayers';

const VIEW = { x: 0, y: 0, width: 200, height: 300 };

async function twoFieldForm(shared: boolean): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const source = context.register(context.stream('q 0 0 9 9 re f'));
  const list = context.register(context.obj([source]));
  for (const name of ['a', 'b']) {
    const page = doc.addPage([200, 300]);
    page.node.set(PDFName.of('Contents'), shared ? list : source);
    const field = doc.getForm().createTextField(name);
    field.setText(name);
    field.addToPage(page, { x: 10, y: 10, width: 50, height: 20 });
  }
  return PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false });
}

const streams = (page: PDFPage): string[] => {
  const contents = page.node.Contents() as PDFArray;
  return contents.asArray().map((_, i) => new TextDecoder().decode((contents.lookup(i, PDFStream)).getContents()));
};

describe('content a flatten added to a page', () => {
  it('is told apart from the content of the page and from the q and Q put around it', async () => {
    const doc = await twoFieldForm(false);
    const added = watchFlattening(doc);
    doc.getForm().flatten();
    const at = added();
    expect(at.map(a => a.length)).toEqual([1, 1]);

    const page = doc.getPage(0);
    const flattened = detachFlattened(doc, page, at[0], VIEW);
    expect(streams(page).some(s => s.includes('Do'))).toBe(false);
    expect(streams(page).some(s => s.includes('0 0 9 9 re'))).toBe(true);
    const annots = flattened?.node.Annots() as PDFArray;
    expect(annots.size()).toBe(1);
    const drawn = annots.lookup(0, PDFDict).lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream);
    expect(new TextDecoder().decode(drawn.getContents())).toMatch(/^q\n[\s\S]* Do\nQ\n$/);
  });

  it('is found whole when two pages share one /Contents array', async () => {
    const doc = await twoFieldForm(true);
    const added = watchFlattening(doc);
    doc.getForm().flatten();
    const at = added();
    // pdf-lib writes both fields into the shared array, so both pages show both.
    expect(at.map(a => a.length)).toEqual([2, 2]);
    detachFlattened(doc, doc.getPage(0), at[0], VIEW);
    expect(streams(doc.getPage(0)).some(s => s.includes('Do'))).toBe(false);
  });

  it('is nothing on a page no flatten touched', async () => {
    const doc = await twoFieldForm(false);
    const pages = doc.getPageCount();
    const at = watchFlattening(doc)();
    expect(at).toEqual([[], []]);
    expect(detachFlattened(doc, doc.getPage(0), at[0], VIEW)).toBeUndefined();
    expect(doc.getPageCount()).toBe(pages);
  });
});
