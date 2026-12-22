/**
 * A PDF that was locked when it was opened (ruled 2026-12-22). pdf.js had its password and pdf-lib never did, so the file
 * could be annotated and then nothing could be exported. It is unlocked ONCE, on opening: the document model holds a copy
 * without the encryption, and every reader of a source works on that copy as on any other file.
 *
 * What is stored in the browser stays locked: the file as it was opened, or, once its own text was edited, the edited copy
 * locked again with the same password. The password itself is held in memory with the source and is never stored.
 */
import type { PDFDocument } from '@cantoo/pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { SourceLock, SourcePdf } from '../core/documentModel';
import { checkUnlockedCopy } from '../utils/viewerVerdict';
import { loadPdfDocument } from '../utils/pdfLoadGuard';
import { encryptPdf, randomOwnerPassword } from './encryption';

/**
 * What the model should hold for the locked file `bytes`; undefined when `shown`, the file as pdf.js opened it, is not
 * locked. The unlocked copy is compared with what the locked file shows, page by page, as any source is with its own
 * pdf-lib reading; a difference refuses the export. Rejects when pdf-lib cannot unlock the file.
 */
export async function unlockedCopy(shown: PDFDocumentProxy, bytes: Uint8Array, password: string): Promise<SourceLock | undefined> {
  if ((await shown.getPermissions()) === null) return undefined;
  const doc = await loadPdfDocument(bytes, { password, updateMetadata: false, viewerCheck: false });
  // pdf-lib decrypts the file's index as well, which is never encrypted, and so loses what it points to: the properties
  // (/Info), and the catalog, which it then guesses. Read without the password, the index is whole.
  const { PDFParser } = await import('@cantoo/pdf-lib');
  const { Root, Info } = (await PDFParser.forBytesWithOptions(bytes).parseDocument()).trailerInfo;
  doc.context.trailerInfo.Info = Info;
  if (Root) {
    doc.context.trailerInfo.Root = Root;
    Object.assign(doc, { catalog: doc.context.lookup(Root) });
  }
  await dropUnreachable(doc);
  const plain = await doc.save({ useObjectStreams: false });
  checkUnlockedCopy(plain, bytes, password);
  return { password, original: bytes, plain };
}

/**
 * Delete every object that nothing in the document leads to. pdf-lib keeps the index of the locked file as an object it could
 * not parse, and writes it back: it still names the encryption, so the copy was taken for a locked file.
 */
async function dropUnreachable(doc: PDFDocument): Promise<void> {
  const { PDFArray, PDFDict, PDFRef, PDFStream } = await import('@cantoo/pdf-lib');
  const { context } = doc;
  const reached = new Set<unknown>();
  let next: unknown[] = [context.trailerInfo.Root, context.trailerInfo.Info];
  while (next.length) {
    const found: unknown[] = [];
    for (const o of next) {
      if (o === undefined || reached.has(o)) continue;
      reached.add(o); // refs are interned, so a ref is its own identity
      if (o instanceof PDFRef) found.push(context.lookup(o));
      else if (o instanceof PDFArray) found.push(...o.asArray());
      else if (o instanceof PDFDict) found.push(...o.values());
      else if (o instanceof PDFStream) found.push(o.dict);
    }
    next = found;
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!reached.has(ref)) context.delete(ref);
}

const relocked = new WeakMap<Uint8Array, Promise<Uint8Array>>();

/** The bytes of `src` to store in the browser: locked when the file was. */
export async function storedBytes(src: SourcePdf): Promise<Uint8Array> {
  const { lock, bytes } = src;
  if (!lock) return bytes;
  if (bytes === lock.plain) return lock.original;
  let locked = relocked.get(bytes);
  if (!locked) {
    locked = loadPdfDocument(bytes, { updateMetadata: false, viewerCheck: false }).then(async doc => {
      await encryptPdf(doc, { userPassword: lock.password, ownerPassword: randomOwnerPassword() });
      return doc.save({ useObjectStreams: true });
    });
    relocked.set(bytes, locked);
  }
  return locked;
}
