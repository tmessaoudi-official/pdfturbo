/**
 * docxSchema — the ProseMirror schema for the DOCX rich-text editor. Extends the
 * MIT prosemirror-schema-basic (which already provides a `heading` node, levels 1–6,
 * and strong/em/code/link marks) with:
 *   - bullet/ordered lists via prosemirror-schema-list (MIT)
 *   - an `underline` mark and `fontFamily` / `fontSize` attribute-marks
 *   - `src` identities on paragraphs, headings, rows and cells, a `srcRun` mark on text, and the opaque
 *     inline `docx_atom` — what the save needs to leave alone everything the user did not change
 * Everything maps cleanly to OOXML run/paragraph properties on save (docxProseMirror).
 */
import { Schema, type DOMOutputSpec, type Mark, type Node as PMNode } from 'prosemirror-model';
import { schema as basicSchema } from 'prosemirror-schema-basic';
import { addListNodes } from 'prosemirror-schema-list';
import { tableNodes } from 'prosemirror-tables';
import { t } from '../utils/i18n';

// list_item content = a paragraph followed by any block (allows nested lists).
// schema.spec.{nodes,marks} are OrderedMaps (the prosemirror-example-setup pattern).
// Without the basic nodes the save cannot write, so that nothing is shown that the file will not hold: what
// is pasted in a quotation or a code block becomes paragraphs. A picture is a docx_image; showing a remote
// one would fetch it.
const writable = ['blockquote', 'code_block', 'horizontal_rule', 'image'].reduce((map, name) => map.remove(name), basicSchema.spec.nodes);
let nodes = addListNodes(writable, 'paragraph block*', 'block');

/** Identity of the source element, carried through the clipboard so a cut and pasted paragraph is still
 * itself. It holds the document's key: pasted into another document it means nothing there. */
const SRC_ATTR = 'data-docx-src';
const srcOf = (dom: HTMLElement): string | null => dom.getAttribute(SRC_ATTR);
const srcAttrs = (node: PMNode): Record<string, string> => (node.attrs.src ? { [SRC_ATTR]: node.attrs.src as string } : {});
/** Width and height of a picture in points. */
const SIZE_ATTR = 'data-docx-size';
nodes = nodes
  .update('paragraph', {
    ...basicSchema.spec.nodes.get('paragraph'),
    attrs: { src: { default: null } },
    parseDOM: [{ tag: 'p', getAttrs: (dom: HTMLElement) => ({ src: srcOf(dom) }) }],
    toDOM: (node: PMNode): DOMOutputSpec => ['p', srcAttrs(node), 0],
  })
  .update('heading', {
    ...basicSchema.spec.nodes.get('heading'),
    attrs: { level: { default: 1, validate: 'number' }, src: { default: null } },
    parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: `h${level}`, getAttrs: (dom: HTMLElement) => ({ level, src: srcOf(dom) }) })),
    toDOM: (node: PMNode): DOMOutputSpec => [`h${node.attrs.level as number}`, srcAttrs(node), 0],
  });

const tables = tableNodes({
  tableGroup: 'block',     // tables are top-level + nestable block content
  cellContent: 'block+',   // cells hold paragraphs, headings, lists, nested tables
  cellAttributes: {
    src: { default: null }, // identity of the source w:tc
    pad: { // the columns an indented row skips — see DocCell.pad
      default: false,
      setDOMAttr: (on, attrs) => { if (on) attrs.style = `${(attrs.style as string | undefined) ?? ''}border:none`; },
    },
  },
});
nodes = nodes.append({
  ...tables,
  table: { ...tables.table, attrs: { src: { default: null } } },
  table_row: { ...tables.table_row, attrs: { src: { default: null } } },
});
// Read-only opaque ANCHOR atoms (Sub-project C Phase 1): a docx_image renders the real
// extracted picture; a docx_link shows the words of a paragraph with a link inside the document, or a sign
// for a picture that cannot be shown. Both are leaf atoms: they can be deleted, moved or copied, and the
// save leaves the paragraph behind them as it is.
nodes = nodes.append({
  docx_image: {
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    attrs: {
      dataB64: { default: '' },
      mime: { default: 'image/png' },
      widthPt: { default: 0 },
      heightPt: { default: 0 },
      // C2 image-edit identity (index among top-level drawing anchors); -1 = none.
      anchorId: { default: -1 },
      src: { default: null }, // identity of the source w:p, for a picture that stood in a table cell
    },
    // Cut&paste (B sub-slice 3): parse a data-uri image back into a docx_image so it survives the
    // HTML-clipboard path; anchorId -1 = treat as new (the save mints fresh media). Scoped to
    // data:image/png|jpeg with the data-docx-image marker, which the paste cleaner puts on every picture the
    // save can write — any other <img> never matches.
    parseDOM: [{
      tag: 'img[data-docx-image]',
      priority: 60,
      getAttrs(dom: HTMLElement): false | { mime: string; dataB64: string; anchorId: number; widthPt: number; heightPt: number; src: string | null } {
        const src = dom.getAttribute('src') ?? '';
        const m = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(src);
        if (m === null) return false; // non-data: src (web image) → never match
        const [widthPt, heightPt] = (dom.getAttribute(SIZE_ATTR) ?? '').split(' ').map(v => (Number(v) > 0 && Number.isFinite(Number(v)) ? Number(v) : 0));
        return { mime: m[1], dataB64: m[2], anchorId: -1, widthPt, heightPt: heightPt ?? 0, src: srcOf(dom) };
      },
    }],
    toDOM(node: PMNode): DOMOutputSpec {
      const a = node.attrs;
      const dims = `${a.widthPt ? `width:${a.widthPt as number}pt;` : ''}${a.heightPt ? `height:${a.heightPt as number}pt;` : ''}`;
      return ['img', {
        src: `data:${a.mime as string};base64,${a.dataB64 as string}`,
        style: `max-width:100%;${dims}`,
        'data-docx-image': '1',
        [SIZE_ATTR]: `${a.widthPt as number} ${a.heightPt as number}`, // the paste cleaner drops the style
        ...srcAttrs(node),
      }];
    },
  },
  docx_link: {
    group: 'block',
    atom: true,
    selectable: true,
    // anchorId carries the drawing identity for an UNEXTRACTED-format image that fell back to a link
    // node (so the C2 save pre-pass preserves it instead of deleting it); -1 for a real hyperlink anchor.
    attrs: { text: { default: '' }, anchorId: { default: -1 }, src: { default: null } },
    // Cut and pasted, it is still itself: the save finds the paragraph by `src`.
    parseDOM: [{
      tag: 'p[data-docx-link]',
      priority: 60,
      getAttrs: (dom: HTMLElement) => ({ text: dom.getAttribute('data-docx-link') ?? '', src: srcOf(dom) }),
    }],
    toDOM(node: PMNode): DOMOutputSpec {
      const text = node.attrs.text as string;
      return ['p', { 'data-docx-link': text, ...srcAttrs(node) },
        ['a', { class: 'docx-link-ro', title: t('docxEditor.keptObject') }, text || '▣']];
    },
  },
  // Something in a line that the reader sees and the editor cannot edit: a tab, a break, a footnote
  // mark, a field, an equation, a tracked insertion, an embedded object. One character wide; it can be
  // stepped over or deleted, and the save writes its source elements back (docInline).
  docx_atom: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: { kind: {}, text: { default: '' }, src: { default: null } },
    leafText: (node: PMNode): string => node.attrs.text as string,
    parseDOM: [{
      tag: 'span[data-docx-atom]',
      priority: 60,
      getAttrs: (dom: HTMLElement) => ({ kind: dom.getAttribute('data-docx-atom'), text: dom.getAttribute('data-docx-text') ?? '', src: srcOf(dom) }),
    }],
    toDOM(node: PMNode): DOMOutputSpec {
      const kind = node.attrs.kind as string;
      const text = node.attrs.text as string;
      const attrs = { 'data-docx-atom': kind, 'data-docx-text': text, ...srcAttrs(node) };
      if (kind === 'tab' || kind === 'ptab') return ['span', { ...attrs, style: 'white-space:pre' }, '\t'];
      if (kind === 'br' || kind === 'cr') return ['span', attrs, ['br']];
      if (kind === 'pageBreak' || kind === 'columnBreak') {
        return ['span', { ...attrs, style: 'display:block;border-top:1px dashed #6b7280;margin:4px 0', title: t('docxEditor.keptObject') }];
      }
      return ['span', { ...attrs, style: 'background:#e5e7eb;border-radius:2px', title: t('docxEditor.keptObject') }, text || ATOM_GLYPH[kind] || '▣'];
    },
  },
});

/** What an atom with no text of its own shows in the editor. */
const ATOM_GLYPH: Record<string, string> = { footnoteReference: '†', endnoteReference: '†', softHyphen: '¬', sym: '�' };

/** A font list as CSS. The names come from a file or a paste, so one that is not a plain word is quoted. */
function fontFamilyCss(family: string): string {
  return family.split(',').map(name => name.trim()).filter(Boolean)
    .map(name => (/^[A-Za-z-][\w-]*$/.test(name) ? name : `"${name.replace(/["\\\p{Cc}]/gu, '')}"`)).join(', ');
}

const COLOR_ATTR = 'data-docx-color';
const marks = basicSchema.spec.marks.append({
  underline: {
    parseDOM: [{ tag: 'u' }, { style: 'text-decoration=underline' }],
    toDOM(): DOMOutputSpec {
      return ['u', 0];
    },
  },
  fontFamily: {
    attrs: { family: {} },
    parseDOM: [
      {
        style: 'font-family',
        getAttrs: (value: string): { family: string } => ({ family: value.replace(/["']/g, '').trim() }),
      },
    ],
    toDOM(mark: Mark): DOMOutputSpec {
      return ['span', { style: `font-family: ${fontFamilyCss(mark.attrs.family as string)}` }, 0];
    },
  },
  fontSize: {
    attrs: { size: {} },
    parseDOM: [
      {
        style: 'font-size',
        getAttrs: (value: string): { size: number } | false => {
          const pt = parseFloat(value);
          return Number.isFinite(pt) && pt > 0 ? { size: pt } : false;
        },
      },
    ],
    toDOM(mark: Mark): DOMOutputSpec {
      return ['span', { style: `font-size: ${mark.attrs.size as number}pt` }, 0];
    },
  },
  color: {
    attrs: { value: {} },
    parseDOM: [
      // Our own clipboard says the colour in an attribute: the paste cleaner drops the style of every
      // source, and what comes from elsewhere is still pasted without its colour.
      {
        tag: `span[${COLOR_ATTR}]`,
        getAttrs: (dom: HTMLElement): { value: string } | false => {
          const hex = cssColorToHex(dom.getAttribute(COLOR_ATTR) ?? '');
          return hex ? { value: hex } : false;
        },
      },
      {
        style: 'color',
        getAttrs: (value: string): { value: string } | false => {
          const hex = cssColorToHex(value);
          return hex ? { value: hex } : false;
        },
      },
    ],
    toDOM(mark: Mark): DOMOutputSpec {
      const value = mark.attrs.value as string;
      return ['span', { style: `color: ${value}`, [COLOR_ATTR]: value }, 0];
    },
  },
  // Which source run the text came from; text typed next to it inherits it. The save starts from that
  // run's own properties, so formatting the editor does not model (strike, hidden, highlight) stays.
  srcRun: {
    attrs: { id: {} },
    parseDOM: [{ tag: 'span[data-docx-run]', getAttrs: (dom: HTMLElement) => ({ id: dom.getAttribute('data-docx-run') }) }],
    toDOM(mark: Mark): DOMOutputSpec {
      return ['span', { 'data-docx-run': mark.attrs.id as string }, 0];
    },
  },
});

/** Normalize a CSS color (`#rgb`, `#rrggbb`, `rgb(r,g,b)`) to `#rrggbb`, or null if unparseable. */
export function cssColorToHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const long = /^#([0-9a-f]{6})$/.exec(v);
  if (long) return `#${long[1]}`;
  const rgbm = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(v);
  if (rgbm) {
    const h = (n: string): string => Math.min(255, parseInt(n, 10)).toString(16).padStart(2, '0');
    return `#${h(rgbm[1])}${h(rgbm[2])}${h(rgbm[3])}`;
  }
  return null;
}

export const docxSchema = new Schema({ nodes, marks });
