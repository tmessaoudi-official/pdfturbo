/**
 * What a camera, a phone or an editor writes BESIDE the picture in a JPEG: EXIF (position, owner, device, the unturned
 * thumbnail), XMP, Photoshop/IPTC blocks, comments, maker blocks, and whatever stands before the image starts or is
 * appended after it ends (a second full picture with its own EXIF, a motion clip). None of it is needed to draw the
 * picture.
 *
 * What stays is only the three application blocks a decoder reads — JFIF, the ICC profile, Adobe's colour
 * transform — so an unknown block goes rather than being passed on. EXIF Orientation goes with the rest, and the
 * picture does not turn: a PDF reader draws the stored rows and never applies that tag.
 */

const KEPT_BLOCKS: Record<number, string> = {
  0xe0: 'JFIF\0',
  0xe2: 'ICC_PROFILE\0',
  0xee: 'Adobe',
};
/** These name themselves, so they go even where a marker may be chance: in the data of a damaged scan. */
const NAMED_METADATA: Record<number, readonly string[]> = {
  0xe1: ['Exif\0', 'http://ns.adobe.com/'],
  0xed: ['Photoshop '],
};

function startsWith(bytes: Uint8Array, at: number, end: number, text: string): boolean {
  if (at + text.length > end) return false;
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

const isNamedMetadata = (bytes: Uint8Array, marker: number, at: number, end: number): boolean =>
  (NAMED_METADATA[marker] ?? []).some(id => startsWith(bytes, at, end, id));

function isMetadataSegment(bytes: Uint8Array, marker: number, at: number, end: number): boolean {
  if (marker === 0xfe) return true; // a comment
  if (marker < 0xe0 || marker > 0xef) return false;
  return !(marker in KEPT_BLOCKS) || !startsWith(bytes, at, end, KEPT_BLOCKS[marker]);
}

const hasContent = (bytes: Uint8Array): boolean => bytes.some(b => b !== 0 && b !== 0x0a && b !== 0x0d && b !== 0x20);

/** `jpeg` without its metadata; the same array when it carries none, or is no JPEG. The picture's own bytes never change. */
export function stripJpegMetadata(jpeg: Uint8Array): Uint8Array {
  // A reader skips bytes before the start-of-image marker, so they do not make it less of a JPEG, nor are they missed.
  let pos = jpeg.indexOf(0xff);
  while (pos >= 0 && jpeg[pos + 1] !== 0xd8) pos = jpeg.indexOf(0xff, pos + 1);
  if (pos < 0) return jpeg;
  const start = pos;
  pos += 2;

  const n = jpeg.length;
  const kept: Array<[number, number]> = [];
  let from = 0;
  const cut = (a: number, b: number) => { kept.push([from, a]); from = b; };
  if (hasContent(jpeg.subarray(0, start))) cut(0, start);
  let inHeader = true;
  for (;;) {
    pos = jpeg.indexOf(0xff, pos); // steps over scan data, and over stray bytes between segments
    if (pos < 0 || pos + 1 >= n) break;
    const marker = jpeg[pos + 1];
    if (marker === 0xff) { pos++; continue; }                                                   // fill byte
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; }           // stuffed 0xFF, restart: no length
    if (marker === 0xd9) {                                                                      // end of image
      if (hasContent(jpeg.subarray(pos + 2))) cut(pos + 2, n);
      break;
    }
    if (pos + 4 > n) break;
    const next = pos + 2 + Math.max(2, (jpeg[pos + 2] << 8) | jpeg[pos + 3]);
    const end = Math.min(next, n);
    if (marker === 0xda) inHeader = false;
    else if (isNamedMetadata(jpeg, marker, pos + 4, end)) cut(pos, end);
    // Past the first scan a real block ends where the next marker or the file does; anything else is a damaged scan
    // that happens to read like one, and neither its bytes nor what its made-up length covers may be skipped.
    else if (!inHeader && next !== n && !(jpeg[next] === 0xff && jpeg[next + 1] !== 0)) { pos += 2; continue; }
    else if (isMetadataSegment(jpeg, marker, pos + 4, end)) cut(pos, end);
    pos = end;
  }
  if (!kept.length) return jpeg;
  kept.push([from, n]);
  const out = new Uint8Array(kept.reduce((sum, [a, b]) => sum + b - a, 0));
  let o = 0;
  for (const [a, b] of kept) { out.set(jpeg.subarray(a, b), o); o += b - a; }
  return out;
}
