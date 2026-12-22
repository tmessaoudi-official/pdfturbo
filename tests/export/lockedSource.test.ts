/** What a locked PDF is turned into on opening, on files another program locked (`_lockedPdfFixture.ts`). */
import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist';
import { PDFDict, PDFDocument, PDFName, PDFString, PDFHexString } from '@cantoo/pdf-lib';
import { encryptPdf } from '../../src/export/encryption';
import { storedBytes, unlockedCopy } from '../../src/export/lockedSource';
import { hasViewerVerdict, viewerVerdict } from '../../src/utils/viewerVerdict';
import type { SourceLock, SourcePdf } from '../../src/core/documentModel';
import { LOCKED_BY_PYPDF } from './_lockedPdfFixture';

const open = (bytes: Uint8Array, password?: string) => pdfjs.getDocument({ data: bytes.slice(), password, verbosity: 0 }).promise;
async function unlock(bytes: Uint8Array, password: string): Promise<SourceLock> {
  const shown = await open(bytes, password);
  const lock = await unlockedCopy(shown, bytes, password);
  await shown.loadingTask.destroy();
  if (!lock) throw new Error('the file was not seen as locked');
  return lock;
}
const source = (bytes: Uint8Array, lock?: SourceLock): SourcePdf => ({ id: 's', doc: {} as SourcePdf['doc'], name: 'a.pdf', pageCount: 1, bytes, lock });

describe('unlockedCopy', () => {
  for (const [method, bytes] of LOCKED_BY_PYPDF) {
    it(`opens a file locked with ${method} without a password, with everything in it`, async () => {
      await expect(open(bytes)).rejects.toThrow(/password/i); // control
      const { plain, original, password } = await unlock(bytes, 'user1234');
      expect([original === bytes, password]).toEqual([true, 'user1234']);
      expect(hasViewerVerdict(plain)).toBe(true); // started on opening
      expect(new TextDecoder('latin1').decode(plain)).not.toContain('/Encrypt');
      const doc = await PDFDocument.load(plain, { updateMetadata: false });
      expect(doc.getTitle()).toBe('The title');
      const note = doc.getPage(0).node.Annots()?.lookup(0, PDFDict).lookup(PDFName.of('Contents'));
      expect((note as PDFString | PDFHexString).decodeText()).toBe('a private note');
      const page = await (await open(plain)).getPage(1);
      expect((await page.getTextContent()).items.map(i => ('str' in i ? i.str : '')).join('')).toBe('Account 12345');
      expect((await viewerVerdict(plain)).pages).toEqual([]);
    });
  }

  it('opens with the owner password too', async () => {
    const { plain } = await unlock(LOCKED_BY_PYPDF[4][1], 'owner5678');
    expect((await PDFDocument.load(plain)).getPageCount()).toBe(1);
  });

  it('compares the copy with what the LOCKED file shows, not with itself', async () => {
    const shown = await open(LOCKED_BY_PYPDF[2][1], 'user1234');
    const lost = await PDFDocument.create();
    lost.addPage([200, 200]);
    const { checkUnlockedCopy } = await import('../../src/utils/viewerVerdict');
    const plain = await lost.save();
    checkUnlockedCopy(plain, LOCKED_BY_PYPDF[2][1], 'user1234');
    expect((await viewerVerdict(plain)).pages).toEqual([1]);
    await shown.loadingTask.destroy();
  });

  it('keeps the properties and the right catalog of a file whose index is a stream, as Lock PDF writes it', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.setTitle('mine');
    const { context } = doc;
    // What an earlier version of the file left behind: a catalog nothing points to.
    context.register(context.obj({ Type: 'Catalog', Pages: context.register(context.obj({ Type: 'Pages', Kids: [], Count: 0 })) }));
    await encryptPdf(doc, { userPassword: 'user1234', ownerPassword: 'owner5678' });
    const { plain } = await unlock(await doc.save({ useObjectStreams: true }), 'user1234');
    const copy = await PDFDocument.load(plain, { updateMetadata: false });
    expect([copy.getTitle(), copy.getPageCount()]).toEqual(['mine', 1]);
  });

  it('is nothing for a file that is not locked', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const bytes = await doc.save();
    expect(await unlockedCopy(await open(bytes), bytes, '')).toBeUndefined();
  });
});

describe('storedBytes', () => {
  it('is the file as it was opened, then the edited copy locked with the same password, made once', async () => {
    const lock = await unlock(LOCKED_BY_PYPDF[3][1], 'user1234');
    expect(await storedBytes(source(lock.plain, lock))).toBe(lock.original);
    const edited = await PDFDocument.load(lock.plain);
    edited.setTitle('edited');
    const bytes = await edited.save();
    const stored = await storedBytes(source(bytes, lock));
    await expect(open(stored)).rejects.toThrow(/password/i);
    expect((await PDFDocument.load((await unlock(stored, 'user1234')).plain)).getTitle()).toBe('edited');
    expect(await storedBytes(source(bytes, lock))).toBe(stored);
  });

  it('is the bytes themselves when the file was never locked', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await storedBytes(source(bytes))).toBe(bytes);
  });
});
