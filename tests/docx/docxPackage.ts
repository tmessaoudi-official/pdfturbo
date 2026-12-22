/**
 * docxPackage — TEST-ONLY builder of a small, complete .docx from raw WordprocessingML, and helpers to
 * read a saved one back part by part. The body is written as Word writes it (tabs, fields, tracked
 * changes, …), never by the code under test. Not `*.test.ts`, so vitest does not collect it.
 */
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
  + `xmlns:r="${REL}" `
  + 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" '
  + 'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" '
  + 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
  + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
  + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const SECT = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';
/** A paragraph: `inner` is raw inline XML. */
export const P = (inner: string, pPr = ''): string => !inner && !pPr ? '<w:p/>' : `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
/** A text run. */
export const R = (text: string, rPr = ''): string =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
/** A list item. */
export const L = (text: string, numId: number, ilvl = 0, pPr = ''): string =>
  P(R(text), `${pPr}<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);
export const TC = (blocks: string, tcPr = ''): string => `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${blocks}</w:tc>`;
export const TR = (cells: string, trPr = ''): string => `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cells}</w:tr>`;
export const TBL = (cols: number, rows: string): string =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl>`;
export const DRAWING = '<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Picture 1"/>'
  + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill>'
  + '<a:blip r:embed="rId9"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

const lvls = (fmt: string, text: string): string => [0, 1, 2].map(i =>
  `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/></w:lvl>`).join('');
/** numId 1 `1.` · 2 `1)` · 3 `(a)` · 4 bullets · 5 `I.` */
export const NUMBERING = `${DECL}<w:numbering ${NS}>${[['decimal', '%1.'], ['decimal', '%1)'], ['lowerLetter', '(%1)'], ['bullet', '-'], ['upperRoman', '%1.']]
  .map(([fmt, text], i) => `<w:abstractNum w:abstractNumId="${i}">${lvls(fmt, text)}</w:abstractNum>`).join('')}${
  [1, 2, 3, 4, 5].map(n => `<w:num w:numId="${n}"><w:abstractNumId w:val="${n - 1}"/></w:num>`).join('')}</w:numbering>`;
const STYLES = `${DECL}<w:styles ${NS}>${[1, 2, 3, 4].map(n =>
  `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/></w:style>`).join('')}</w:styles>`;

/** 1×1 red PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));

/** The document part for a body (its own final `w:sectPr` is added unless the body brings one). */
export function documentXml(body: string): string {
  return `${DECL}<w:document ${NS}><w:body>${body}${/<w:sectPr>(?:(?!<w:p>|<w:p ).)*$/.test(body) && !body.endsWith('</w:p>') ? '' : SECT}</w:body></w:document>`;
}

/** A whole .docx. `links` adds external hyperlink relationships (id → target). */
export function makeDocx(body: string, links: Record<string, string> = {}): Uint8Array {
  const rel = (id: string, type: string, target: string, ext = false): string =>
    `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"${ext ? ' TargetMode="External"' : ''}/>`;
  const withImage = body.includes('rId9');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8(`${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('rId1', 'officeDocument', 'word/document.xml')}</Relationships>`),
    'word/document.xml': strToU8(documentXml(body)),
    'word/styles.xml': strToU8(STYLES),
    'word/numbering.xml': strToU8(NUMBERING),
    'word/_rels/document.xml.rels': strToU8(`${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
      rel('rId1', 'styles', 'styles.xml')}${rel('rId2', 'numbering', 'numbering.xml')}${withImage ? rel('rId9', 'image', 'media/image1.png') : ''}${
      Object.entries(links).map(([id, url]) => rel(id, 'hyperlink', url, true)).join('')}</Relationships>`),
  };
  if (withImage) files['word/media/image1.png'] = PNG;
  return zipSync(files);
}

/** One part of a .docx as text. */
export function part(bytes: Uint8Array, path = 'word/document.xml'): string {
  return strFromU8(unzipSync(bytes)[path] ?? new Uint8Array());
}
/** Every part, decoded. */
export function parts(bytes: Uint8Array): Record<string, string> {
  return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([k, v]) => [k, strFromU8(v)]));
}
/** The top-level blocks of the body, serialized one by one without namespace declarations. */
export function bodyBlocks(bytes: Uint8Array): string[] {
  const xml = part(bytes);
  if (/\sns\d+:/.test(xml)) throw new Error('saved document.xml lost a namespace prefix');
  const dom = new DOMParser().parseFromString(xml, 'application/xml');
  if (dom.getElementsByTagName('parsererror').length > 0) throw new Error('saved document.xml is not well-formed');
  const body = dom.getElementsByTagName('w:body')[0];
  return Array.from(body.children).map(c => new XMLSerializer().serializeToString(c).replace(/ xmlns(?::\w+)?="[^"]*"/g, '')
    .replace(/ ns\d+:(id|embed)=/g, ' r:$1=')); // a block serialized on its own gets a made-up prefix
}
