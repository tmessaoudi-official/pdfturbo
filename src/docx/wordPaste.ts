/**
 * wordPaste — pure sanitiser for HTML pasted from Word/Google Docs/web sources.
 * Strips Microsoft Office clipboard cruft (mso-* styles, <o:p>, conditional
 * comments, empty MsoNormal paragraphs, office-namespaced tags) and leaves only
 * the markup the DOCX editor's ProseMirror schema can parse (b/i/u/a/h1-6/ul/ol/
 * li/p/span[style]). Runs as the EditorView's transformPastedHTML hook.
 *
 * Total: any input returns a string; malformed HTML returns a best-effort
 * cleaned fragment and never throws.
 */

import { pictureSizePx, pxToPt, sniffImageMime } from './docxImagePaste';
import { isAllowedUrlScheme } from '../utils/urlScheme';

// CSS style declarations the schema's parseDOM rules actually read.
const _KEEP_STYLE = /^(font-family|font-size|font-weight|font-style|text-decoration)$/;
// Office-namespaced or metadata elements removed wholesale (content dropped).
const _DROP_TAGS = new Set(['xml', 'style', 'meta', 'link', 'title', 'script']);

/** Handle Word's two conditional-comment forms on the raw string before parsing. */
function _stripConditionals(html: string): string {
  // Downlevel-hidden: <!--[if ...]> ... <![endif]--> — remove entirely.
  let out = html.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '');
  // Downlevel-revealed: <![if ...]> ... <![endif]> — keep inner, drop delimiters.
  out = out.replace(/<!\[if[^\]]*\]>/gi, '').replace(/<!\[endif\][^>]*>/gi, '');
  return out;
}

/** Keep only schema-readable style declarations; remove the attr if none survive. */
function _cleanStyle(el: Element): void {
  const style = el.getAttribute('style');
  if (style === null) return;
  const kept = style
    .split(';')
    .map(d => d.trim())
    .filter(d => {
      const prop = d.split(':')[0]?.trim().toLowerCase() ?? '';
      return prop !== '' && _KEEP_STYLE.test(prop);
    });
  if (kept.length > 0) el.setAttribute('style', kept.join('; '));
  else el.removeAttribute('style');
}

/** A <p>/<div> with no text (only NBSP/whitespace) and no image/br is a spacer. */
function _isEmptyBlock(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag !== 'p' && tag !== 'div') return false;
  if (el.hasAttribute('data-docx-src')) return false; // an empty line of the document being edited
  if (el.querySelector('img, br, [data-docx-atom]') !== null) return false;
  return (el.textContent ?? '').replace(/ /g, ' ').trim() === '';
}

/** ~5 MB ceiling on inline data: image payloads from elsewhere (a base64 char ≈ 0.75 raw bytes). */
const MAX_DATA_IMG_LEN = 5_000_000;

/**
 * Turn a pasted <img> into a picture of the editor (docx_image), or return false when the save could not
 * write it: only a PNG or a JPEG that is in the HTML itself can be. A remote one is never fetched, not even
 * by showing it: nothing may leave the browser, and a request tells the server who pasted.
 */
function _keepPicture(img: Element): boolean {
  const own = img.hasAttribute('data-docx-image');
  const b64 = /^data:image\/[^,]*;base64,(.+)$/is.exec((img.getAttribute('src') ?? '').trim())?.[1];
  if (!b64 || (!own && b64.length > MAX_DATA_IMG_LEN)) return false;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  } catch {
    return false; // atob throws on what is not base64
  }
  const [mime, natural] = [sniffImageMime(bytes), pictureSizePx(bytes)];
  if (!mime || !natural || natural.width === 0 || natural.height === 0) return false;
  img.setAttribute('src', `data:${mime};base64,${b64.replace(/\s+/g, '')}`);
  img.setAttribute('data-docx-image', '1');
  if (!own || !/[1-9]/.test(img.getAttribute('data-docx-size') ?? '')) { // one of ours has its size, unless it was 0 0
    const [w, h] = ['width', 'height'].map(name => Number(img.getAttribute(name) ?? NaN)); // what the page showed it at
    const { widthPt, heightPt } = w > 0 && h > 0 ? pxToPt(w, h) : pxToPt(natural.width, natural.height);
    img.setAttribute('data-docx-size', `${widthPt} ${heightPt}`);
  }
  return true;
}

/** What the cleaner has to know about the document the text goes into. */
export interface PasteTarget {
  /** Whether the document itself gives the text of source run `run` the address `href`. */
  ownLink?: (run: string, href: string) => boolean;
  /** Called for every picture that is not taken over. */
  pictureLeftOut?: () => void;
}

/** A `javascript:`, `data:` or `vbscript:` address, however a browser would still read it as one. */
function _isScriptUrl(href: string): boolean {
  const bare = Array.from(href).filter(c => c.charCodeAt(0) > 0x1f).join('').trim();
  return /^(javascript|data|vbscript):/i.test(bare);
}
/** A link cut or copied in this very document keeps an address of any other scheme (tel:, file:): its text
 * names a source run, and that run has this address in the file. A page that forges the mark can only name an
 * address the document already holds. */
function _isOwnLink(a: Element, href: string, target: PasteTarget): boolean {
  return !_isScriptUrl(href) && Array.from(a.querySelectorAll('[data-docx-run]'))
    .some(el => target.ownLink?.(el.getAttribute('data-docx-run') ?? '', href) === true);
}

export function cleanWordHtml(html: string, target: PasteTarget = {}): string {
  if (html === '') return '';
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(_stripConditionals(html), 'text/html');
  } catch {
    return html.replace(/<[^>]*>/g, '');
  }
  const body = doc.body;

  // Pass 1: drop metadata tags wholesale; unwrap office-namespaced tags to text.
  body.querySelectorAll('*').forEach(el => {
    const tag = el.tagName.toLowerCase();
    if (_DROP_TAGS.has(tag)) {
      el.remove();
      return;
    }
    if (tag.includes(':')) {
      const text = el.textContent ?? '';
      if (text.trim() !== '') el.replaceWith(doc.createTextNode(text));
      else el.remove();
    }
  });

  // Pass 2: take over or drop images; sanitize anchor href schemes; clean styles + noise attributes.
  body.querySelectorAll('*').forEach(el => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'img' && !_keepPicture(el)) {
      if (el.hasAttribute('src')) target.pictureLeftOut?.();
      el.remove();
      return;
    }
    // #QA-2026-06-23 P3 (#15): keep the link TEXT but drop a javascript:/data:/etc. href so a
    // pasted anchor can't smuggle a script URL into the editor (and through the OPC save).
    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href !== null && !isAllowedUrlScheme(href) && !_isOwnLink(el, href, target)) el.removeAttribute('href');
    }
    _cleanStyle(el);
    el.removeAttribute('class');
    el.removeAttribute('lang');
  });

  // The lines of a <pre> are lines of one paragraph.
  body.querySelectorAll('pre').forEach(pre => {
    const walker = doc.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const text of texts) {
      const lines = text.data.split(/\r\n?|\n/);
      if (lines.length > 1) text.replaceWith(...lines.flatMap((line, i) => (i > 0 ? [doc.createElement('br'), line] : [line])));
    }
  });

  // Pass 3: remove empty block paragraphs (Word's MsoNormal spacers).
  body.querySelectorAll('p, div').forEach(el => {
    if (_isEmptyBlock(el)) el.remove();
  });

  return body.innerHTML.replace(/ /g, ' ');
}
