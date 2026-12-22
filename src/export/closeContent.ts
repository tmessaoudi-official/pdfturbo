/**
 * Closes what a page's own content leaves open, before anything is appended to it.
 *
 * pdf-lib puts one `q … Q` around the content of a page it draws on. That is enough for a stray `cm`, and for
 * nothing else: an unclosed `q` after a scale or a clip, a `Q` too many, a hidden layer never closed or a stream cut
 * inside a string displaced, clipped, hid or swallowed every overlay, form value and flattened annotation the export
 * added. Only such a page is touched, and only by streams put before and after its own: its bytes stay as they are.
 *
 * This is about overlays landing in their place. It is NOT what a redaction relies on: a page that carries one is
 * drawn from separate pages (`redactionLayers.ts`), whatever this reads or misreads.
 */
import * as pdfLib from '@cantoo/pdf-lib';
import { contentOf } from './copySourcePages';

const SPACE = /[\0\t\n\f\r ]/;
const DELIMITER = /[()<>[\]{}/%]/;
const { PDFArray, PDFName } = pdfLib;

/**
 * What to write before and after a page's content so that pdf-lib's `q … Q` around it brings back the state it began
 * in; null when nothing is needed.
 */
export function contentClosers(text: string): { before: string; after: string } | null {
  /** Open `[`, `<<` and `BI`, innermost last, as the text that closes each. */
  const open: string[] = [];
  let depth = 0, lowest = 0, marked = 0, inText = false, sawImage = false, tail = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (SPACE.test(c)) { i++; continue; }
    if (c === '%') { while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; continue; }
    if (c === '(') {
      let nested = 1;
      for (i++; i < text.length && nested; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '(') nested++;
        else if (text[i] === ')') nested--;
      }
      // A backslash that ends the stream would escape the line feed readers put between streams, not our `)`.
      if (nested) tail = ')'.repeat(nested);
      continue;
    }
    if (c === '<' && text[i + 1] === '<') { open.push(' null >>'); i += 2; continue; }
    if (c === '<') {
      const end = text.indexOf('>', i);
      if (end < 0) tail = '>';
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === '>' && text[i + 1] === '>') { if (open.at(-1) === ' null >>') open.pop(); i += 2; continue; }
    if (c === '[') { open.push(' ]'); i++; continue; }
    if (c === ']') { if (open.at(-1) === ' ]') open.pop(); i++; continue; }
    if (c !== '/' && DELIMITER.test(c)) { i++; continue; } // out of place: nothing to close
    let end = i + 1;
    while (end < text.length && !SPACE.test(text[end]) && !DELIMITER.test(text[end])) end++;
    const word = text.slice(i, end);
    i = end;
    if (open.length) continue; // a name or a number, or an operator the reader takes for a value
    if (word === 'q') depth++;
    else if (word === 'Q') lowest = Math.min(lowest, --depth);
    else if (word === 'BDC' || word === 'BMC') marked++;
    else if (word === 'EMC') marked = Math.max(0, marked - 1);
    else if (word === 'BT') inText = true;
    else if (word === 'ET') inText = false;
    else if (word === 'ID') {
      sawImage = true;
      const ei = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
      ei.lastIndex = i;
      if (ei.exec(text)) i = ei.lastIndex;
      else { tail = '\nEI'; i = text.length; }
    }
  }
  // Where the data of an inline image ends is a guess, for every reader. After one, an unended string is as likely
  // to be the guess that is wrong, and closing one that is not open would itself end the page.
  if (sawImage && tail !== '\nEI') { tail = ''; open.length = 0; }
  if (!tail && !open.length && !depth && !lowest && !marked && !inText) return null;
  // `lowest` states are closed that the content never opened: they are opened first, so that none of ours is.
  const after = tail + open.reverse().join('') + (inText ? '\nET' : '') + '\nEMC'.repeat(marked) + '\nQ'.repeat(depth - lowest);
  return { before: 'q\n'.repeat(-lowest), after };
}

/** Close what `page`'s content leaves open. No change to a page whose content leaves nothing. */
export function closePageContent(page: pdfLib.PDFPage): void {
  const { node } = page, { context } = node;
  const key = PDFName.of('Contents');
  const raw = node.get(key);
  if (!raw) return;
  const text = contentOf(pdfLib, page.doc, raw);
  const closers = text === null ? null : contentClosers(text); // unreadable: left as it was
  if (!closers) return;
  const contents = context.lookup(raw);
  const own: pdfLib.PDFObject[] = contents instanceof PDFArray ? contents.asArray() : [raw];
  const list = PDFArray.withContext(context);
  if (closers.before) list.push(context.register(context.stream(closers.before)));
  for (const entry of own) list.push(entry);
  if (closers.after) list.push(context.register(context.stream(`${closers.after}\n`)));
  node.set(key, list);
}
