/**
 * docModel — a small editable model over a .docx main document part.
 *
 * Scope (Phase 1 #1b/#1c): the TOP-LEVEL paragraphs of `w:body` only — runs with
 * bold/italic. Anything else (tables `w:tbl`, section props, styles, …) is NOT
 * modeled and therefore passes through verbatim on save (the #1a guarantee). The
 * editor saves via applyParagraphRuns (per-run bold/italic preserved); the older
 * text-level applyParagraphTexts is retained for callers that only carry plain text.
 *
 * Every block carries `src`, the identity of its source element (docInline's SourceIndex). The save
 * compares each block with what it was at open and writes ONLY what the user changed: an untouched
 * paragraph, row or cell is not rewritten at all, and a document with no change comes back as the very
 * same string. A model built by hand has no `src`; it is matched to the document by position.
 */
import {
  W_NS, SourceIndex, InlineWriter, brokenFieldParts, childEl, holdsId, hyperlinkRelId, isInlineMarker, neededEnds, ownAtoms,
  readInline, readingText, sameRuns, type DocRun,
} from './docInline';

export type { DocRun } from './docInline';

const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const DML_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const REL_R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export interface DocParagraph {
  /** Discriminates DocBlock; optional (absent ⇒ paragraph) to keep existing literals valid. */
  kind?: 'paragraph';
  runs: DocRun[];
  /** Heading level 1–3 (w:pStyle = HeadingN); undefined = body paragraph. */
  heading?: 1 | 2 | 3;
  /** List membership (w:numPr): ordered=decimal vs bullet; level = w:ilvl. */
  list?: { ordered: boolean; level: number };
  /** Identity of the source `w:p`. Two paragraphs share it after a split or a copy. */
  src?: string;
}
export interface DocCell {
  blocks: DocBlock[];                                   // recursive → nested tables
  /** Identity of the source `w:tc`. */
  src?: string;
  /** Not a real cell: the grid columns an indented row skips (w:gridBefore / w:gridAfter), kept in the
   * model so every row covers the whole grid. Written back as the row property, never as a `w:tc`. */
  pad?: boolean;
  /** Horizontal merge span (OOXML w:gridSpan ↔ PM colspan). Absent/1 = no h-merge. */
  colspan?: number;
  /** Vertical merge span (OOXML w:vMerge restart run ↔ PM rowspan). Absent/1 = no v-merge. */
  rowspan?: number;
}
export interface DocRow { cells: DocCell[]; src?: string; }
export interface DocTable { kind: 'table'; rows: DocRow[]; src?: string; }
/**
 * An OPAQUE anchor block (third DocBlock variant, sibling of DocTable): a top-level
 * `w:p` that contains a `w:drawing` or a `w:hyperlink`. It carries ONLY display data
 * (image bytes / link text); the source `w:p` is preserved verbatim by the reconciler's
 * DOM-structural anchor skip — so the model and DOM cannot drift into data loss.
 */
export interface DocImageBlock {
  kind: 'image';
  image?: { dataB64: string; mime: 'image/png' | 'image/jpeg'; widthPt: number; heightPt: number };
  linkText?: string;
  /** 0-based index among TOP-LEVEL drawing anchors (w:p with w:drawing), in document order.
   * Stamped at parse; absent for hyperlink anchors and cell-nested anchors (those are known by `src`). */
  anchorId?: number;
  /** Identity of the source `w:p`. */
  src?: string;
}
export type DocBlock = DocParagraph | DocTable | DocImageBlock;
export interface DocModel {
  /** Full ordered body content (top-level paragraphs + tables). */
  blocks: DocBlock[];
  /** Top-level paragraphs only (cells excluded) = blocks.filter(kind !== 'table'). Back-compat. */
  paragraphs: DocParagraph[];
}

/** Narrow a DocBlock to DocTable. */
export function isDocTable(b: DocBlock): b is DocTable {
  return (b as DocTable).kind === 'table';
}

/** Narrow a DocBlock to DocImageBlock (opaque image/hyperlink anchor). */
export function isDocImageBlock(b: DocBlock): b is DocImageBlock {
  return (b as DocImageBlock).kind === 'image';
}

/** Resolved style/numbering ids for writing paragraph-level props (from opcParts). Read only when a
 * paragraph actually needs one, so the editor passes getters that inject a part on first use. */
export interface DocApplyIds {
  heading: { 1: string; 2: string; 3: string };
  bulletNumId: number;
  orderedNumId: number;
  /** url → rId for external hyperlinks (C3): consecutive runs sharing a linkUrl are wrapped
   * in a `w:hyperlink r:id`. Resolved (reuse-or-create) by the caller via opcParts. */
  links?: Map<string, string>;
}

/** numId → list format, used to resolve a paragraph's `ordered` on read. */
export type NumberingMap = Map<number, 'bullet' | 'decimal' | 'other' | 'none'>;

/** Direct children of `el` with the given tag, in order. */
function childEls(el: Element, tag: string): Element[] {
  return Array.from(el.children).filter(c => c.tagName === tag);
}

/** Direct-child `w:p` elements of `w:body` (NOT paragraphs nested inside tables). */
function topLevelParagraphs(dom: Document): Element[] {
  const body = dom.getElementsByTagName('w:body')[0];
  if (!body) return [];
  return Array.from(body.children).filter(el => el.tagName === 'w:p');
}

/** What reading the document needs besides the element itself. */
interface ReadCtx { ix: SourceIndex; numberingMap?: NumberingMap; linkMap?: Map<string, string> }

/** The heading level (1–6) a paragraph style id names, or 0. */
function headingOfStyle(styleId: string): number {
  return Number(/heading\s*-?\s*([1-6])/i.exec(styleId)?.[1] ?? 0);
}

/** Parse one `w:p` element into a DocParagraph (runs + heading/list). */
function parseParagraph(p: Element, cx: ReadCtx): DocParagraph {
  const para: DocParagraph = { runs: readInline(cx.ix, p, cx.linkMap), src: cx.ix.idOf(p) };
  const pPr = childEl(p, 'w:pPr');
  const lvl = headingOfStyle(childEl(pPr, 'w:pStyle')?.getAttribute('w:val') ?? '');
  if (lvl >= 1 && lvl <= 3) para.heading = lvl as 1 | 2 | 3;
  const numPr = childEl(pPr, 'w:numPr');
  const numId = Number(childEl(numPr, 'w:numId')?.getAttribute('w:val') ?? '0');
  if (numId !== 0) { // numId 0 switches the numbering of the style OFF: not a list
    const ilvl = Number(childEl(numPr, 'w:ilvl')?.getAttribute('w:val') ?? '0');
    const format = cx.numberingMap?.get(numId); // 'other' = letters, roman numerals, …: a numbered list too
    para.list = { ordered: format === 'decimal' || format === 'other', level: Number.isFinite(ilvl) ? ilvl : 0 };
  }
  return para;
}

/** A `w:hyperlink` that is an INTERNAL anchor only (a `w:anchor` bookmark/GoTo target with
 * NO external `r:id`). These cannot round-trip as a URL link, so they stay opaque (C3 ceiling). */
export function isInternalOnlyHyperlink(hl: Element): boolean {
  return !hyperlinkRelId(hl) && hl.getAttribute('w:anchor') !== null;
}

/**
 * A `w:p` is an OPAQUE ANCHOR (preserved verbatim, never reconciled) iff it deeply contains a
 * `w:drawing` (inline OR floating) OR a `w:hyperlink` that is internal-anchor-only. EXTERNAL
 * hyperlinks (with an `r:id`) are NOT opaque (C3): they parse into editable linkUrl runs.
 * Detection is purely structural so it holds in both the parse and reconcile passes.
 */
export function isAnchorParagraphEl(p: Element): boolean {
  if (p.getElementsByTagName('w:drawing').length > 0) return true;
  const hls = p.getElementsByTagName('w:hyperlink');
  for (let i = 0; i < hls.length; i++) if (isInternalOnlyHyperlink(hls[i])) return true;
  return false;
}

/** Build the display-only DocImageBlock for an anchor `w:p` (image bytes are merged later
 * by the caller via the extractDocImages channel). A link paragraph shows ALL its words: it is deleted
 * as a whole, and nobody may lose words they were not shown. */
function parseAnchorBlock(p: Element, cx: ReadCtx): DocImageBlock {
  const block: DocImageBlock = { kind: 'image', src: cx.ix.idOf(p) };
  if (p.getElementsByTagName('w:drawing').length === 0) block.linkText = readingText([p]);
  return block;
}

/** Parse the ordered w:p / w:tbl children of a container (body or cell) into DocBlocks.
 * `stampAnchorIds` (body level only) numbers top-level drawing anchors so the C2 save pre-pass can
 * map an edited image block back to its source w:p; cell parsing leaves it false (cell images opaque). */
function parseContainerBlocks(container: Element, cx: ReadCtx, stampAnchorIds = false): DocBlock[] {
  const out: DocBlock[] = [];
  let drawingCount = 0;
  for (const el of Array.from(container.children)) {
    if (el.tagName === 'w:p') {
      if (isAnchorParagraphEl(el)) {
        const blk = parseAnchorBlock(el, cx);
        if (stampAnchorIds && el.getElementsByTagName('w:drawing').length > 0) blk.anchorId = drawingCount++;
        out.push(blk);
      } else out.push(parseParagraph(el, cx));
    } else if (el.tagName === 'w:tbl') out.push(parseTable(el, cx));
  }
  return out;
}
/** The w:gridSpan value of a w:tc (horizontal span), default 1. */
function cellGridSpan(tc: Element): number {
  const v = Number(childEl(childEl(tc, 'w:tcPr'), 'w:gridSpan')?.getAttribute('w:val') ?? '1');
  return Number.isFinite(v) && v > 1 ? v : 1;
}
/** The w:vMerge state of a w:tc: 'restart' (top of a v-merge), 'continue' (placeholder), or null. */
function cellVMerge(tc: Element): 'restart' | 'continue' | null {
  const el = childEl(childEl(tc, 'w:tcPr'), 'w:vMerge');
  if (!el) return null;
  return el.getAttribute('w:val') === 'restart' ? 'restart' : 'continue';
}

/** Grid columns a row skips before (`w:gridBefore`) or after (`w:gridAfter`) its cells. */
function rowGridSkip(tr: Element, tag: 'w:gridBefore' | 'w:gridAfter'): number {
  const v = Number(childEl(childEl(tr, 'w:trPr'), tag)?.getAttribute('w:val') ?? '0');
  return Number.isFinite(v) && v > 0 ? v : 0;
}
const padCell = (span: number): DocCell => ({ pad: true, blocks: [{ runs: [] }], ...(span > 1 ? { colspan: span } : {}) });

/** One `w:tc` with the grid column it starts at. */
interface GridCell { tc: Element; col: number; span: number; vMerge: 'restart' | 'continue' | null }
function rowGridCells(tr: Element): GridCell[] {
  let col = rowGridSkip(tr, 'w:gridBefore');
  return childEls(tr, 'w:tc').map(tc => {
    const cell = { tc, col, span: cellGridSpan(tc), vMerge: cellVMerge(tc) };
    col += cell.span;
    return cell;
  });
}

/**
 * Parse a w:tbl into a DocTable in the PM shape: w:gridSpan → DocCell.colspan,
 * a w:vMerge restart+continue run → rowspan on the restart cell with the continuation
 * placeholders DROPPED (covered grid positions are simply absent, matching
 * prosemirror-tables). Cells tile the grid left-to-right from the row's w:gridBefore; a
 * 'continue' is matched to the restart open at the same start column. A 'continue' that
 * matches none stays a cell of its own.
 */
function parseTable(tbl: Element, cx: ReadCtx): DocTable {
  const rows: DocRow[] = [];
  const openRestart = new Map<number, DocCell>(); // startCol → the restart cell to grow
  for (const tr of childEls(tbl, 'w:tr')) {
    const cells: DocCell[] = [];
    const before = rowGridSkip(tr, 'w:gridBefore');
    const after = rowGridSkip(tr, 'w:gridAfter');
    if (before > 0) cells.push(padCell(before));
    for (const { tc, col, span, vMerge } of rowGridCells(tr)) {
      const restart = vMerge === 'continue' ? openRestart.get(col) : undefined;
      if (restart) { restart.rowspan = (restart.rowspan ?? 1) + 1; continue; } // absorb the placeholder
      const cell: DocCell = { blocks: parseContainerBlocks(tc, cx), src: cx.ix.idOf(tc) };
      if (span > 1) cell.colspan = span;
      if (vMerge === 'restart') { cell.rowspan = 1; openRestart.set(col, cell); }
      else openRestart.delete(col); // a normal cell here ends any open v-merge
      cells.push(cell);
    }
    if (after > 0) cells.push(padCell(after));
    rows.push({ cells, src: cx.ix.idOf(tr) });
  }
  // A row may end early without a w:gridAfter. Left so, the editor's table plugin adds the missing cells at the first
  // edit, outside the undo history, whose older steps then point at the wrong text.
  const covered = rowCoverage(rows);
  const width = Math.max(0, ...covered);
  rows.forEach((r, i) => { if (covered[i] < width) r.cells.push(padCell(width - covered[i])); });
  return { kind: 'table', rows, src: cx.ix.idOf(tbl) };
}

/** Parse the main document XML into the editable top-level-paragraph model.
 * `numberingMap` (numId→format) resolves each list paragraph's `ordered`;
 * `linkMap` (rId→external Target) resolves each external hyperlink's `linkUrl`. */
export function parseDocModel(documentXml: string, numberingMap?: NumberingMap, linkMap?: Map<string, string>): DocModel {
  const dom = new DOMParser().parseFromString(documentXml, 'application/xml');
  if (dom.getElementsByTagName('parsererror').length > 0) throw new Error('document.xml not well-formed');
  const body = dom.getElementsByTagName('w:body')[0];
  const cx: ReadCtx = { ix: new SourceIndex(dom, documentXml), numberingMap, linkMap };
  const blocks: DocBlock[] = body ? parseContainerBlocks(body, cx, true) : [];
  const paragraphs = blocks.filter((b): b is DocParagraph => !isDocTable(b) && !isDocImageBlock(b));
  return { blocks, paragraphs };
}

/** Concatenated text of a paragraph (helper for callers). */
export function paragraphText(p: DocParagraph): string {
  return p.runs.map(r => r.text).join('');
}

/**
 * Write edited paragraph texts back into the ORIGINAL document XML IN PLACE.
 * Pass-through everything else (tables, styles). #1b is text-level: each top-level
 * paragraph's text replaces its first run's `w:t` (preserving that run's `w:rPr`
 * formatting), and trailing runs are dropped; extra paragraphs are appended by
 * cloning the last paragraph as a template; removed paragraphs are deleted.
 * Text-level only — for per-run bold/italic preservation use applyParagraphRuns (#1c).
 */
export function applyParagraphTexts(documentXml: string, texts: string[]): string {
  const dom = new DOMParser().parseFromString(documentXml, 'application/xml');
  if (dom.getElementsByTagName('parsererror').length > 0) return documentXml;
  const body = dom.getElementsByTagName('w:body')[0];
  if (!body) return documentXml;
  let ps = topLevelParagraphs(dom);
  if (ps.length === 0) return documentXml;

  const setText = (p: Element, text: string): void => {
    const runs = Array.from(p.children).filter(c => c.tagName === 'w:r');
    if (runs.length === 0) return;
    // Keep the first run (and its rPr); set its text; drop the rest.
    for (let k = runs.length - 1; k >= 1; k--) runs[k].remove();
    const first = runs[0];
    let t = Array.from(first.children).find(c => c.tagName === 'w:t');
    if (!t) {
      t = dom.createElementNS(W_NS, 'w:t');
      first.appendChild(t);
    }
    // Preserve significant whitespace.
    t.setAttribute('xml:space', 'preserve');
    t.textContent = text;
  };

  // Update / append.
  const template = ps[ps.length - 1];
  for (let i = 0; i < texts.length; i++) {
    if (i < ps.length) {
      setText(ps[i], texts[i]);
    } else {
      const clone = template.cloneNode(true) as Element;
      setText(clone, texts[i]);
      body.appendChild(clone);
    }
  }
  // Remove paragraphs beyond the new count.
  ps = topLevelParagraphs(dom);
  for (let i = ps.length - 1; i >= texts.length; i--) ps[i].remove();

  return new XMLSerializer().serializeToString(dom);
}

/** Tags managed by the model run — dropped from a template so they are never applied by accident. */
const MANAGED_RPR = new Set(['w:b', 'w:i', 'w:u', 'w:rFonts', 'w:sz', 'w:szCs', 'w:color']);
/** Run properties that say in which script a text is written. */
const SCRIPT_RPR = new Set(['w:rtl', 'w:cs', 'w:lang']);

/** Paragraph-property (CT_PPr) child order per ECMA-376. */
const PPR_ORDER = [
  'w:pStyle', 'w:keepNext', 'w:keepLines', 'w:pageBreakBefore', 'w:framePr', 'w:widowControl', 'w:numPr',
  'w:suppressLineNumbers', 'w:pBdr', 'w:shd', 'w:tabs', 'w:suppressAutoHyphens', 'w:kinsoku', 'w:wordWrap',
  'w:overflowPunct', 'w:topLinePunct', 'w:autoSpaceDE', 'w:autoSpaceDN', 'w:bidi', 'w:adjustRightInd',
  'w:snapToGrid', 'w:spacing', 'w:ind', 'w:contextualSpacing', 'w:mirrorIndents', 'w:suppressOverlap', 'w:jc',
  'w:textDirection', 'w:textAlignment', 'w:textboxTightWrap', 'w:outlineLvl', 'w:divId', 'w:cnfStyle', 'w:rPr',
  'w:sectPr', 'w:pPrChange',
];
/** Cell-property (CT_TcPr) children that come before w:gridSpan / w:vMerge. */
const TCPR_ORDER = ['w:cnfStyle', 'w:tcW', 'w:gridSpan', 'w:hMerge', 'w:vMerge'];
/** Insert `el` into `parent` at its place in the schema order (unknown children sort last). */
function insertInOrder(parent: Element, el: Element, order: string[]): void {
  const at = order.indexOf(el.tagName);
  const next = Array.from(parent.children).find(c => { const i = order.indexOf(c.tagName); return i < 0 || i > at; });
  parent.insertBefore(el, next ?? null);
}

/** Get the paragraph's `w:pPr`, creating it as the FIRST child of `w:p` if absent
 * (pPr must precede runs per CT_P). */
function ensurePPr(dom: Document, p: Element): Element {
  const existing = childEl(p, 'w:pPr');
  if (existing) return existing;
  const pPr = dom.createElementNS(W_NS, 'w:pPr');
  p.insertBefore(pPr, p.firstChild);
  return pPr;
}
const sectPrOf = (p: Element): Element | undefined => childEl(childEl(p, 'w:pPr'), 'w:sectPr');
const numPrOf = (p: Element | undefined): Element | undefined => childEl(childEl(p, 'w:pPr'), 'w:numPr');

/** A copy of a paragraph's properties for ANOTHER paragraph: without what belongs to one paragraph only
 * (its section break, its page break, its place in a frame, its tracked-change marks). */
function copyPPr(p: Element | undefined): Element | undefined {
  const pPr = childEl(p, 'w:pPr')?.cloneNode(true) as Element | undefined;
  for (const tag of ['w:sectPr', 'w:pageBreakBefore', 'w:framePr', 'w:pPrChange']) childEl(pPr, tag)?.remove();
  for (const tag of ['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo']) childEl(childEl(pPr, 'w:rPr'), tag)?.remove();
  return pPr;
}

const isPara = (b: DocBlock): b is DocParagraph => !isDocTable(b) && !isDocImageBlock(b);
const isPlainP = (el: Element | null | undefined): el is Element => el?.tagName === 'w:p' && !isAnchorParagraphEl(el);
const sameList = (a: DocParagraph, b: DocParagraph): boolean =>
  (a.list && a.list.level) === (b.list && b.list.level) && (a.list && a.list.ordered) === (b.list && b.list.ordered);
const sameProps = (a: DocParagraph, b: DocParagraph): boolean => a.heading === b.heading && sameList(a, b);
const spans = (c: DocCell): string => `${Math.max(1, c.colspan ?? 1)}x${Math.max(1, c.rowspan ?? 1)}`;
/** A cell holding nothing but empty paragraphs. */
const isBlankCell = (c: DocCell): boolean => c.blocks.every(b => isPara(b) && b.runs.every(r => !r.text && !r.atom));

/** True when `a` still says what `b` said — same blocks, same identities, same content. */
function sameBlocks(a: DocBlock[], b: DocBlock[]): boolean {
  return a.length === b.length && a.every((x, i) => {
    const y = b[i];
    if (x.src !== y.src) return false;
    if (isDocTable(x)) {
      return isDocTable(y) && x.rows.length === y.rows.length && x.rows.every((r, k) =>
        r.src === y.rows[k].src && r.cells.length === y.rows[k].cells.length && r.cells.every((c, n) => {
          const d = y.rows[k].cells[n];
          return c.src === d.src && c.pad === d.pad && spans(c) === spans(d) && sameBlocks(c.blocks, d.blocks);
        }));
    }
    if (isDocImageBlock(x)) return isDocImageBlock(y) && x.image?.widthPt === y.image?.widthPt && x.image?.heightPt === y.image?.heightPt;
    return isPara(y) && sameRuns(x.runs, y.runs) && sameProps(x, y);
  });
}

/** The identities of every paragraph under `blocks`, tables included. */
function paraSrcs(blocks: DocBlock[], out = new Set<string>()): Set<string> {
  for (const b of blocks) {
    if (isDocTable(b)) for (const r of b.rows) for (const c of r.cells) paraSrcs(c.blocks, out);
    else if (b.src) out.add(b.src);
  }
  return out;
}

/**
 * Give a hand-built model (no `src` anywhere in the container) the identities of the document's blocks,
 * by position: tables with tables, link anchors with link anchors, and paragraphs with the paragraphs of
 * the same stretch between tables. A model read from the document already has them and passes unchanged,
 * except that a table without identity (cut and pasted) is the one left over that its paragraphs come from.
 * In a model that comes from the editor (`handBuilt` false) any other block without identity is simply new.
 */
function matchByPosition(blocks: DocBlock[], source: DocBlock[], handBuilt: boolean): DocBlock[] {
  const byHand = handBuilt && blocks.every(b => !b.src);
  const claimed = new Set(blocks.map(b => b.src));
  const tables = source.filter(isDocTable).filter(t => !claimed.has(t.src));
  const moved = new Map<DocBlock, DocTable>();
  for (const b of blocks) {
    if (!isDocTable(b) || b.src) continue;
    const srcs = paraSrcs([b]);
    const i = tables.findIndex(t => Array.from(paraSrcs([t])).some(id => srcs.has(id)));
    if (i >= 0) moved.set(b, tables.splice(i, 1)[0]);
  }
  const anchors = source.filter(isDocImageBlock).filter(a => a.anchorId === undefined);
  const counted = blocks.filter(isDocTable).length === source.filter(isDocTable).length;
  const stretches: DocParagraph[][] = [[]];
  for (const b of source) {
    if (isDocTable(b)) { if (counted) stretches.push([]); }
    else if (isPara(b)) stretches[stretches.length - 1].push(b);
  }
  let stretch = 0;
  return blocks.map(b => {
    if (isDocTable(b)) {
      if (counted) stretch += 1;
      const from = b.src ? source.find(t => t.src === b.src) : moved.get(b) ?? (handBuilt ? tables.shift() : undefined);
      return from && isDocTable(from) ? matchTable(b, from, handBuilt) : b;
    }
    if (!byHand) return b;
    if (isDocImageBlock(b)) return b.image || b.anchorId !== undefined ? b : { ...b, src: anchors.shift()?.src };
    return { ...b, src: stretches[stretch]?.shift()?.src };
  });
}
/**
 * A cell without identity is the source cell in its place — after the cell on its left — when that one is
 * gone from the table: the editor makes a new cell when something is pasted over a selected one.
 */
function matchTable(table: DocTable, from: DocTable, handBuilt: boolean): DocTable {
  const claimed = new Set(table.rows.flatMap(r => r.cells.map(c => c.src)));
  const rowsByHand = table.rows.every(r => !r.src);
  return {
    ...table,
    src: from.src,
    rows: table.rows.map((row, i) => {
      const fromRow = rowsByHand ? from.rows[i] : from.rows.find(r => row.src && r.src === row.src);
      if (!fromRow) return row;
      let at = -1;
      return {
        src: fromRow.src,
        cells: row.cells.map(cell => {
          const k = cell.src ? fromRow.cells.findIndex(c => c.src === cell.src) : at + 1;
          const fromCell = fromRow.cells.at(k);
          if (k < 0 || !fromCell) return cell;
          if (!cell.src && (fromCell.src ? claimed.has(fromCell.src) : !rowsByHand && !cell.pad)) return cell;
          at = k;
          return { ...cell, src: fromCell.src, pad: fromCell.pad, blocks: matchCell(cell.blocks, fromCell.blocks, handBuilt) };
        }),
      };
    }),
  };
}
/** The content of a cell. When nothing of the old content is left (the cell was cleared, or pasted over) its
 * first new paragraph takes the place of the first old one, whose alignment and spacing are the cell's. */
function matchCell(blocks: DocBlock[], source: DocBlock[], handBuilt: boolean): DocBlock[] {
  const out = matchByPosition(blocks, source, handBuilt);
  const old = source.filter(isPara).map(b => b.src);
  const i = out.findIndex(b => isPara(b) && !b.src);
  if (handBuilt || i < 0 || out.some(b => b.src && old.includes(b.src))) return out;
  return out.map((b, k) => (k === i ? { ...b, src: old[0] } : b));
}

/** Reorder `container`'s children so `wanted` appear in that order, moving only what is out of place.
 * Children not in `wanted` keep their place. `first` is where the first new child goes. */
function placeInOrder(container: Element, wanted: Element[], first: Element | null): void {
  const want = new Set(wanted);
  let at: Element | null = null;
  for (const el of wanted) {
    let next: Element | null = at ? at.nextElementSibling : container.firstElementChild;
    while (next && !want.has(next)) next = next.nextElementSibling;
    if (next !== el) container.insertBefore(el, at ? at.nextSibling : first);
    at = el;
  }
}

/** Direct w:p / w:tbl children of a container, in document order. */
function containerBlockEls(container: Element): Element[] {
  return Array.from(container.children).filter(c => c.tagName === 'w:p' || c.tagName === 'w:tbl');
}

/** The w:p / w:tbl right before or after a block, past any bookmark that stands between them. */
function blockBeside(el: Element, side: 'previousElementSibling' | 'nextElementSibling'): Element | null {
  let at = el[side];
  while (at && at.tagName !== 'w:p' && at.tagName !== 'w:tbl') at = at[side];
  return at;
}

/** The table right before `tbl`, with nothing but range ends between them: Word shows the two as one. */
function tableRightBefore(tbl: Element): Element | undefined {
  let at = tbl.previousElementSibling;
  while (at && isInlineMarker(at.tagName)) at = at.previousElementSibling;
  return at?.tagName === 'w:tbl' ? at : undefined;
}

/** Ensure w:tblGrid has exactly `cols` w:gridCol children (clone the last to add,
 * trim to remove). No-op when the count already matches and for tables whose grid omits gridCol. */
function syncTableGrid(tbl: Element, cols: number): void {
  const grid = childEl(tbl, 'w:tblGrid');
  if (!grid || cols <= 0) return;
  const cur = childEls(grid, 'w:gridCol');
  if (cur.length === 0) return;
  for (let i = cur.length; i < cols; i++) grid.appendChild(cur[cur.length - 1].cloneNode(true));
  for (let i = cur.length - 1; i >= cols; i--) cur[i].remove();
}

/** Give a w:tc the span/merge a model cell asks for; an unchanged cell is not touched. */
function setCellSpan(dom: Document, tc: Element, colspan: number, vMerge: 'restart' | 'continue' | null): void {
  const wide = cellGridSpan(tc) !== colspan;
  if (!wide && cellVMerge(tc) === vMerge) return;
  let tcPr = childEl(tc, 'w:tcPr');
  if (!tcPr) { tcPr = dom.createElementNS(W_NS, 'w:tcPr'); tc.insertBefore(tcPr, tc.firstChild); }
  for (const tag of ['w:gridSpan', 'w:vMerge']) childEl(tcPr, tag)?.remove();
  if (wide) childEl(tcPr, 'w:tcW')?.remove(); // the width of another span
  if (colspan > 1) {
    const gs = dom.createElementNS(W_NS, 'w:gridSpan');
    gs.setAttribute('w:val', String(colspan));
    insertInOrder(tcPr, gs, TCPR_ORDER);
  }
  if (vMerge) {
    const vm = dom.createElementNS(W_NS, 'w:vMerge');
    if (vMerge === 'restart') vm.setAttribute('w:val', 'restart'); // continue = no val
    insertInOrder(tcPr, vm, TCPR_ORDER);
  }
}
/** Set (or, at 0, remove) a row's w:gridBefore / w:gridAfter. */
function setRowGridSkip(dom: Document, tr: Element, tag: 'w:gridBefore' | 'w:gridAfter', cols: number): void {
  if (rowGridSkip(tr, tag) === cols) return;
  let trPr = childEl(tr, 'w:trPr');
  if (!trPr) { trPr = dom.createElementNS(W_NS, 'w:trPr'); tr.insertBefore(trPr, childEl(tr, 'w:tc') ?? null); }
  childEl(trPr, tag)?.remove();
  childEl(trPr, tag === 'w:gridBefore' ? 'w:wBefore' : 'w:wAfter')?.remove();
  if (cols <= 0) return;
  const el = dom.createElementNS(W_NS, tag);
  el.setAttribute('w:val', String(cols));
  trPr.insertBefore(el, trPr.firstChild);
}

/** Grid columns each row covers, counting cells that reach down from the rows above. */
function rowCoverage(rows: DocRow[]): number[] {
  const down: number[] = []; // rows still covered from above, per column
  return rows.map(row => {
    let col = 0;
    for (const c of row.cells) {
      while ((down[col] ?? 0) > 0) col += 1;
      for (let k = 0; k < Math.max(1, c.colspan ?? 1); k++, col++) down[col] = Math.max(1, c.rowspan ?? 1);
    }
    let covered = 0;
    down.forEach((n, i) => { if (n > 0) { covered += 1; down[i] = n - 1; } });
    return covered;
  });
}

/** Width of the text on a letter page, in twips: what a table made in the editor shares between its columns. */
const TEXT_WIDTH_TWIPS = 9360;
/** A callback, because docModel must not import opcParts (an import cycle). */
type MintImage = (bytes: Uint8Array, mime: 'image/png' | 'image/jpeg') => string;
/** Where a block or a cell of the source stood: its cell, row and table. */
interface Home { cell?: string; row?: string; table?: string }

/** The state of one save: the document being written, its identities, and the model on both sides. */
class SavePass {
  /** Elements of the image blocks, set by the image pre-pass. */
  placed = new Map<DocBlock, Element>();
  /** Adds the bytes of a new picture to the package and gives its relationship id. */
  mintImage: MintImage | undefined;
  /** `wp:docPr` id for the next new picture. Read before the save changes anything: a picture on its way to another
   * place is in no container, so the body does not show its id. */
  private nextPicture: number;
  private readonly inline: InlineWriter;
  private readonly baseParas = new Map<string, DocParagraph>();
  private readonly baseTables = new Map<string, DocTable>();
  private readonly baseCells = new Map<string, DocCell>();
  /** By the identity of a cell, or of a block that stood in one. */
  private readonly homes = new Map<string, Home>();
  /** Which of the paragraphs sharing a source gets the source element itself. */
  private readonly primary = new Map<string, DocParagraph>();
  /** How many paragraphs sharing a source are still to be written. */
  private readonly left = new Map<string, number>();
  private readonly alive = new Set<Element>();
  /** Which of the tables, pictures or link paragraphs sharing a source gets the source element itself: the
   * one still in its container, beside the block it stood beside, else the first. The others are copies. */
  private readonly owners = new Map<Element, DocBlock>();
  /** Cells a paragraph was moved out of. */
  private readonly robbed = new Set<Element>();
  /** The tables of the source, each with the first one of its unbroken row of tables. */
  private readonly tableRows = new Map<Element, Element>();
  /** Properties of a source shared by several paragraphs, as they were before the first was written. */
  private readonly pristinePPr = new Map<string, Element | undefined>();

  constructor(
    private readonly dom: Document,
    private readonly ix: SourceIndex,
    private readonly ids: DocApplyIds | undefined,
    bodyEl: Element,
    model: DocBlock[],
    baseline: DocBlock[],
    /** The model was not read from this document by the editor. */
    private readonly handBuilt: boolean,
  ) {
    this.nextPicture = nextDocPrId(bodyEl);
    for (const tbl of Array.from(bodyEl.getElementsByTagName('w:tbl'))) {
      const before = tableRightBefore(tbl);
      this.tableRows.set(tbl, before ? this.tableRows.get(before) ?? before : tbl);
    }
    const baseRuns = new Map<string, DocRun>();
    this.readBaseline(baseline, baseRuns);
    const best = new Map<string, number>();
    const owners = new Map<string, DocRun>();
    const paras: [DocParagraph, Element | undefined][] = [];
    const claims = new Map<Element, number>();
    const shown: [DocBlock, Element][] = [];
    const elOfBlock = (b: DocBlock | undefined): Element | undefined => b && this.ix.elOf(b.src, isDocTable(b) ? 'w:tbl' : 'w:p');
    const claim = (blocks: DocBlock[], i: number, container: Element | undefined): void => {
      const el = elOfBlock(blocks[i]);
      if (!el) return;
      this.alive.add(el);
      const beside = (blockBeside(el, 'previousElementSibling') ?? undefined) === elOfBlock(blocks[i - 1])
        || (blockBeside(el, 'nextElementSibling') ?? undefined) === elOfBlock(blocks[i + 1]);
      const score = el.parentNode !== container ? 0 : beside ? 2 : 1;
      if (score > (claims.get(el) ?? -1)) { claims.set(el, score); this.owners.set(el, blocks[i]); }
      shown.push([blocks[i], el]);
    };
    const visit = (blocks: DocBlock[], container: Element | undefined): void => {
      for (const [i, b] of blocks.entries()) {
        if (!isPara(b)) claim(blocks, i, container);
        if (isDocTable(b)) {
          for (const r of b.rows) for (const c of r.cells) visit(c.blocks, this.ix.elOf(c.src, 'w:tc'));
          continue;
        }
        if (!isPara(b)) continue;
        const el = this.sourceP(b);
        paras.push([b, el]);
        if (!el || !b.src) continue;
        shown.push([b, el]);
        this.alive.add(el);
        this.left.set(b.src, (this.left.get(b.src) ?? 0) + 1);
        // The source element goes to the piece that is still what it was, then to one still in its
        // place, then to one with text.
        const base = this.baseParas.get(b.src);
        const score = (base && sameRuns(b.runs, base.runs) ? 4 : 0) + (el.parentNode === container ? 2 : 0) + (b.runs.length > 0 ? 1 : 0);
        if (score > (best.get(b.src) ?? -1)) { best.set(b.src, score); this.primary.set(b.src, b); }
      }
    };
    visit(model, bodyEl);
    this.leaveFields(shown.filter(([b, el]) => (this.owners.get(el) ?? b) === b).map(([, el]) => el), el => claims.get(el) ?? 0);
    const textKept = new Set<Element>();
    for (const [b, el] of paras) ownAtoms(ix, b.runs, b.src && this.primary.get(b.src) === b ? el : undefined, owners, textKept);
    this.inline = new InlineWriter(dom, ix, baseRuns, () => ids?.links, this.alive, owners, textKept);
    for (const [src, n] of this.left) {
      if (n > 1) this.pristinePPr.set(src, copyPPr(this.ix.elOf(src, 'w:p')));
      const b = this.primary.get(src);
      const el = this.ix.elOf(src, 'w:p');
      if (b && el && this.keepsRuns(b)) this.inline.keepAsIs(el);
    }
  }

  /** A link paragraph that holds a part of a longer field, and moved past another part or into another
   * container, is written as a copy: the field stays where it was, its parts in their order. The one
   * furthest from its place (`score` 0: another container, 2: beside its old neighbour) gives way first. */
  private leaveFields(shown: Element[], score: (el: Element) => number): void {
    const holds = (el: Element): boolean => el.tagName === 'w:p' && brokenFieldParts(el).length > 0;
    const movable = shown.filter(el => this.owners.has(el) && !isImageAnchorEl(el) && holds(el)).sort((a, b) => score(a) - score(b));
    if (movable.length === 0) return;
    let parts = shown.filter(holds);
    for (const el of movable) {
      const [i, at] = [parts.indexOf(el), this.ix.order(el)];
      if (score(el) > 0 && parts.every((o, j) => o === el || (j < i) === (this.ix.order(o) < at))) continue;
      parts = parts.filter(o => o !== el);
      this.owners.delete(el);
      this.alive.delete(el);
    }
  }

  private readBaseline(blocks: DocBlock[], runs: Map<string, DocRun>): void {
    for (const b of blocks) {
      if (isDocTable(b)) {
        if (b.src) this.baseTables.set(b.src, b);
        for (const r of b.rows) for (const c of r.cells) {
          if (c.src) this.baseCells.set(c.src, c);
          for (const id of [c.src, ...c.blocks.map(x => x.src)]) if (id) this.homes.set(id, { cell: c.src, row: r.src, table: b.src });
          this.readBaseline(c.blocks, runs);
        }
      } else if (isPara(b)) {
        if (b.src) this.baseParas.set(b.src, b);
        for (const r of b.runs) {
          if (r.src && !runs.has(r.src)) runs.set(r.src, r);
          // The run next to an atom, as far as its own text does not say it (it may hold none).
          if (r.fmtSrc && !runs.has(r.fmtSrc)) runs.set(r.fmtSrc, b.runs.find(x => x.src === r.fmtSrc) ?? r);
        }
      }
    }
  }
  /** The source `w:p` of a paragraph — never an anchor paragraph, which stays immutable. */
  private sourceP(b: DocParagraph): Element | undefined {
    const el = this.ix.elOf(b.src, 'w:p');
    return isPlainP(el) && b.src && this.baseParas.has(b.src) ? el : undefined;
  }
  private keepsRuns(b: DocParagraph): boolean {
    const base = b.src ? this.baseParas.get(b.src) : undefined;
    return base !== undefined && sameRuns(b.runs, base.runs);
  }

  /** Bring a container (w:body or w:tc) to `blocks`. */
  container(el: Element, blocks: DocBlock[]): void {
    const before = containerBlockEls(el);
    const wanted: Element[] = [];
    let prev: { b: DocBlock; el: Element } | undefined;
    blocks.forEach((b, i) => {
      const target = isPara(b) ? this.paragraph(b, prev, blocks[i + 1]) : this.anchorOrTable(b);
      if (!target) return;
      wanted.push(target);
      const was = target.parentElement;
      if (was && was !== el && was.tagName === 'w:tc') this.robbed.add(was);
      if (prev && isPara(b) && b.src && prev.b.src === b.src) this.passSectPr(prev.el, target);
      prev = { b, el: target };
    });
    placeInOrder(el, wanted, before.find(e => e.parentNode === el) ?? childEl(el, 'w:sectPr') ?? null);
    const keep = new Set(wanted);
    for (const old of before) {
      if (keep.has(old) || old.parentNode !== el || !(isPlainP(old) || this.wasShown(old, el))) continue;
      this.release(old);
    }
    if (el.tagName === 'w:tc') this.closeCell(el);
  }
  /** A cell must end with a paragraph. */
  private closeCell(tc: Element): void {
    const now = containerBlockEls(tc);
    if (now[now.length - 1]?.tagName !== 'w:p') tc.appendChild(this.dom.createElementNS(W_NS, 'w:p'));
  }
  /** A table, a picture or a link paragraph the user could see: when the model has it no more, they deleted
   * it. A model built by hand may leave them out, and a table without a cell (its rows stand in a content
   * control) is not on the screen. Pictures of the body are the image pre-pass's. */
  private wasShown(el: Element, container: Element): boolean {
    if (this.handBuilt) return false;
    if (el.tagName === 'w:tbl') return this.baseTables.get(this.ix.idOf(el))?.rows.some(r => r.cells.length > 0) ?? false;
    return container.tagName === 'w:tc' || !isImageAnchorEl(el);
  }
  /** Write the whole body. */
  body(el: Element, blocks: DocBlock[]): void {
    this.container(el, blocks);
    this.robbed.forEach(tc => this.closeCell(tc));
    this.partTables(el);
  }
  /** Keep tables apart that stand next to each other now and did not in the file. */
  private partTables(el: Element): void {
    for (const tbl of Array.from(el.getElementsByTagName('w:tbl'))) {
      const before = tableRightBefore(tbl);
      if (!before) continue;
      const row = this.tableRows.get(tbl);
      if (!row || row !== this.tableRows.get(before)) tbl.before(this.dom.createElementNS(W_NS, 'w:p'));
    }
  }

  private anchorOrTable(b: DocTable | DocImageBlock): Element | undefined {
    if (isDocTable(b)) {
      const tbl = this.ix.elOf(b.src, 'w:tbl');
      if (!tbl || this.owners.get(tbl) !== b) return this.handBuilt ? undefined : this.newTable(b);
      this.table(tbl, b);
      return tbl;
    }
    const source = this.ix.elOf(b.src, 'w:p');
    const el = this.placed.get(b) ?? (source && this.owners.get(source) === b ? source : undefined);
    if (el) {
      if (b.image) resizeDrawing(el, b.image);
      return el;
    }
    if (b.image) return b.anchorId === undefined ? this.newPicture(b.image) : undefined;
    if (this.handBuilt) return undefined;
    // A second one, or one from another document, of which only the words are known.
    return source ? this.copyOf(source) : this.paragraph({ runs: b.linkText ? [{ text: b.linkText, atom: 'link' }] : [] }, undefined, undefined);
  }
  /** The `w:p` for a picture put in with the editor. */
  private newPicture(image: NonNullable<DocImageBlock['image']>): Element | undefined {
    if (!this.mintImage) return undefined;
    const rId = this.mintImage(b64ToBytes(image.dataB64), image.mime);
    return buildDrawingParagraph(this.dom, rId, toEmu(image.widthPt), toEmu(image.heightPt), this.nextPicture++);
  }
  /** A paragraph the editor shows but does not edit, a second time: without what stands once in a document
   * (the ends of a range, the parts of a longer field); of what holds an identity, the words. */
  private copyOf(el: Element): Element {
    const p = this.dom.createElementNS(W_NS, 'w:p');
    const pPr = copyPPr(el);
    if (pPr && pPr.children.length > 0) p.appendChild(pPr);
    const broken = new Set<Element | null>(brokenFieldParts(el).map(c => c.parentElement));
    for (const c of Array.from(el.children)) {
      if (c.tagName === 'w:pPr' || isInlineMarker(c.tagName) || broken.has(c)) continue;
      if (!holdsId([c])) { p.appendChild(c.cloneNode(true)); continue; }
      const text = readingText([c]);
      if (!text) continue;
      const t = p.appendChild(this.dom.createElementNS(W_NS, 'w:r')).appendChild(this.dom.createElementNS(W_NS, 'w:t'));
      t.setAttribute('xml:space', 'preserve');
      t.textContent = text;
    }
    return p;
  }

  /** The `w:p` for a model paragraph: its source element, written only where the user changed it, or a
   * new one that takes its properties from its source (a split, a copy) or from the paragraph above. */
  private paragraph(b: DocParagraph, prev: { b: DocBlock; el: Element } | undefined, next: DocBlock | undefined): Element {
    const src = this.sourceP(b);
    const base = b.src ? this.baseParas.get(b.src) : undefined;
    const last = src && b.src ? this.countDown(b.src) === 0 : true;
    if (src && base && b.src && this.primary.get(b.src) === b) {
      if (!this.keepsRuns(b)) this.inline.write(src, b.runs, src, last, this.template(src, b));
      this.props(src, b, base, prev, next);
      return src;
    }
    const p = this.dom.createElementNS(W_NS, 'w:p');
    let from: DocParagraph = base ?? { runs: [] };
    let pPr = src && b.src ? this.pristinePPr.get(b.src)?.cloneNode(true) as Element | undefined : undefined;
    if (!src && prev && isPara(prev.b) && !prev.b.heading && !prev.b.list === !b.list && isPlainP(prev.el)) {
      pPr = copyPPr(prev.el);
      from = prev.b;
      const style = childEl(pPr, 'w:pStyle');
      if (style && /heading|titre|title|caption|^toc/i.test(style.getAttribute('w:val') ?? '')) style.remove();
    }
    if (pPr && pPr.children.length > 0) p.appendChild(pPr);
    this.inline.write(p, b.runs, src, last);
    this.props(p, b, from, prev, next);
    return p;
  }
  private countDown(src: string): number {
    const n = (this.left.get(src) ?? 1) - 1;
    this.left.set(src, n);
    return n;
  }
  /** Runs without identity in the place of all the text take the first run's unmodelled formatting. From
   * the editor that is its script only: nobody saw there that the old text was hidden or struck. */
  private template(p: Element, b: DocParagraph): Element | undefined {
    if (b.runs.some(r => r.src)) return undefined;
    const first = Array.from(p.getElementsByTagName('w:r')).find(r => r.parentNode === p || r.parentNode?.parentNode === p);
    const rPr = childEl(first, 'w:rPr')?.cloneNode(true) as Element | undefined;
    for (const c of Array.from(rPr?.children ?? [])) if (this.handBuilt ? MANAGED_RPR.has(c.tagName) : !SCRIPT_RPR.has(c.tagName)) c.remove();
    return rPr;
  }

  /** Write the heading style and list membership of `p` — only when they differ from `base`. */
  private props(p: Element, b: DocParagraph, base: DocParagraph, prev: { b: DocBlock; el: Element } | undefined, next: DocBlock | undefined): void {
    const { ids, dom } = this;
    if (!ids || sameProps(b, base)) return;
    const pPr = ensurePPr(dom, p);
    if (b.heading !== base.heading) {
      childEl(pPr, 'w:pStyle')?.remove(); // was a Heading 1–3, or is about to be replaced
      if (b.heading) {
        const s = dom.createElementNS(W_NS, 'w:pStyle');
        s.setAttribute('w:val', ids.heading[b.heading]);
        insertInOrder(pPr, s, PPR_ORDER);
      }
    }
    if (sameList(b, base)) return;
    if (!b.list) { childEl(pPr, 'w:numPr')?.remove(); return; }
    // Same kind of list → same numbering, only the level moves. Else join the list next to it, else a new one.
    const near = (nb: DocBlock | undefined, nEl: Element | undefined): { numPr: Element; list: { level: number } } | undefined => {
      const numPr = numPrOf(nEl);
      return nb && isPara(nb) && nb.list && numPr && nb.list.ordered === b.list?.ordered ? { numPr, list: nb.list } : undefined;
    };
    const nextP = next && isPara(next) ? this.sourceP(next) : undefined;
    const from = near({ ...base, list: base.list }, p) ?? near(prev?.b, prev?.el) ?? near(next, nextP);
    const val = (numPr: Element | undefined, tag: string): number => Number(childEl(numPr, tag)?.getAttribute('w:val') ?? '0');
    const level = from ? val(from.numPr, 'w:ilvl') + b.list.level - from.list.level : b.list.level;
    const num = from ? val(from.numPr, 'w:numId') : b.list.ordered ? ids.orderedNumId : ids.bulletNumId;
    childEl(pPr, 'w:numPr')?.remove();
    const numPr = dom.createElementNS(W_NS, 'w:numPr');
    for (const [tag, v] of [['w:ilvl', Math.min(8, Math.max(0, level))], ['w:numId', num]] as const) {
      const e = dom.createElementNS(W_NS, tag);
      e.setAttribute('w:val', String(v));
      numPr.appendChild(e);
    }
    insertInOrder(pPr, numPr, PPR_ORDER);
  }

  /** A section break sits in the last paragraph of its section: move it on to `to`. */
  private passSectPr(from: Element, to: Element): void {
    const sectPr = sectPrOf(from);
    if (!sectPr || sectPrOf(to)) return;
    insertInOrder(ensurePPr(this.dom, to), sectPr, PPR_ORDER);
    const left = childEl(from, 'w:pPr');
    if (left?.children.length === 0) left.remove();
  }

  /** Take out a block that is not in its container any more: it moved to another one, which places it, or
   * the user deleted it. */
  release(el: Element): void {
    if (this.alive.has(el)) el.remove(); else this.retire(el);
  }
  /**
   * Remove a paragraph or a table the user deleted, without removing what they could not see. The section
   * break of a paragraph goes to the paragraph before it. When there is none to take it, or when a field
   * that goes on elsewhere has a part in it, an empty paragraph stays. What the rest of the document needs
   * (one end of a comment or a bookmark, the target of a link) stays in its place.
   */
  private retire(el: Element): void {
    const sectPr = el.tagName === 'w:p' ? sectPrOf(el) : undefined;
    const before = el.previousElementSibling;
    const taker = isPlainP(before) && !sectPrOf(before) ? before : undefined;
    const homeless = sectPr !== undefined && !taker;
    if (el.tagName === 'w:p' && !isAnchorParagraphEl(el)) {
      if (homeless || this.inline.pending(el).some(mk => mk.field)) { this.inline.write(el, [], el, true); return; }
    } else this.takeOutAlive(el);
    const unwritten = (c: Element): boolean => !this.inline.written.has(c);
    const ends = neededEnds(el).filter(unwritten);
    const parts = brokenFieldParts(el).filter(unwritten);
    const put = (els: Node[]): void => els.forEach(n => el.parentNode?.insertBefore(n, el));
    if (homeless || parts.length > 0) {
      const p = this.dom.createElementNS(W_NS, 'w:p');
      const pPr = el.tagName === 'w:p' ? childEl(el, 'w:pPr') : undefined;
      if (pPr) p.appendChild(pPr.cloneNode(true)); // a copy of the paragraph may still be made
      for (const c of [...ends, ...parts].sort((a, b) => this.ix.order(a) - this.ix.order(b))) {
        const to = parts.includes(c) ? p.appendChild(this.dom.createElementNS(W_NS, 'w:r')) : p;
        to.appendChild(c.cloneNode(true));
      }
      put([p]);
    } else {
      if (taker) this.passSectPr(el, taker);
      put(ends.map(c => c.cloneNode(true)));
    }
    el.remove();
  }
  /** What moved out of a deleted table is not removed with it. */
  private takeOutAlive(el: Element): void {
    for (const c of Array.from(el.children)) if (this.alive.has(c)) c.remove(); else this.takeOutAlive(c);
  }

  /** The `w:tbl` for a table made in the editor. A copy takes the form of the cells it was copied from. */
  private newTable(b: DocTable): Element {
    const mk = (tag: string, attrs: Record<string, string> = {}): Element => {
      const e = this.dom.createElementNS(W_NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      return e;
    };
    // Its rows and cells are new, even when they still carry the identity of what they were copied from.
    const homes = new Map<DocCell, Home | undefined>();
    const rows = b.rows.map(r => ({ cells: r.cells.map(c => {
      const cell = { ...c, src: undefined };
      homes.set(cell, [c.src, ...c.blocks.map(x => x.src)].map(id => this.homes.get(id ?? '')).find(Boolean));
      return cell;
    }) }));
    const like = this.ix.elOf(Array.from(homes.values()).find(Boolean)?.table, 'w:tbl');
    const cols = Math.max(1, ...rowCoverage(rows));

    let tblPr = childEl(like, 'w:tblPr')?.cloneNode(true) as Element | undefined;
    for (const tag of ['w:tblpPr', 'w:tblOverlap', 'w:tblPrChange']) childEl(tblPr, tag)?.remove(); // the place of the other
    if (!tblPr) {
      tblPr = mk('w:tblPr');
      tblPr.appendChild(mk('w:tblW', { 'w:w': '5000', 'w:type': 'pct' })); // all the width, as on the screen
      const borders = tblPr.appendChild(mk('w:tblBorders'));
      for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) {
        borders.appendChild(mk(`w:${side}`, { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'auto' }));
      }
    }
    let grid = childEl(like, 'w:tblGrid')?.cloneNode(true) as Element | undefined;
    childEl(grid, 'w:tblGridChange')?.remove();
    if (grid?.children.length !== cols) {
      grid = mk('w:tblGrid');
      for (let i = 0; i < cols; i++) grid.appendChild(mk('w:gridCol', { 'w:w': String(Math.floor(TEXT_WIDTH_TWIPS / cols)) }));
    }
    const tbl = mk('w:tbl');
    tbl.append(tblPr, grid);
    this.restructure(tbl, rows, homes);
    return tbl;
  }

  /** Write a table. Same rows, cells and spans → only the cells whose content changed. */
  private table(tbl: Element, table: DocTable): void {
    const base = table.src ? this.baseTables.get(table.src) : undefined;
    if (!base) return;
    const { rows } = table;
    const shape = (rs: DocRow[]): string => JSON.stringify(rs.map(r =>
      [r.src, r.cells.map(c => [c.src, c.pad ? isBlankCell(c) : 0, spans(c)])]));
    if (shape(rows) !== shape(base.rows)) { this.restructure(tbl, rows); return; }
    for (const r of rows) for (const c of r.cells) this.cell(this.ix.elOf(c.src, 'w:tc'), c);
  }
  private cell(tc: Element | undefined, c: DocCell): void {
    const base = c.src ? this.baseCells.get(c.src) : undefined;
    if (tc && !(base && sameBlocks(c.blocks, base.blocks))) this.container(tc, c.blocks);
  }

  /**
   * Bring a table to a new set of rows, cells and spans IN PLACE: a row or cell that still exists keeps
   * its element (and its shading, borders, height); a new one copies the properties of its neighbour;
   * a column covered from above gets its `w:vMerge` placeholder. w:tblPr is never touched. `homes` (for a
   * table made in the editor) says which source cell a cell is a copy of: it takes that one's properties.
   */
  private restructure(tbl: Element, rows: DocRow[], homes?: Map<DocCell, Home | undefined>): void {
    const { dom } = this;
    const width = Math.max(0, ...rowCoverage(rows));
    const oldRows = childEls(tbl, 'w:tr');
    const oldCells = oldRows.flatMap(tr => childEls(tr, 'w:tc'));
    const placeholders = new Map(oldRows.map(tr => [tr, rowGridCells(tr).filter(c => c.vMerge === 'continue')]));
    const taken = new Set<Element>();
    const take = (el: Element | undefined): Element | undefined => { if (!el || taken.has(el)) return undefined; taken.add(el); return el; };
    /** A new row/cell shaped like `like`: its properties, none of its content. */
    const shaped = (tag: string, prTag: string, like: Element | undefined, without: string[]): Element => {
      const el = dom.createElementNS(W_NS, tag);
      const pr = childEl(like, prTag)?.cloneNode(true) as Element | undefined;
      for (const t of without) childEl(pr, t)?.remove();
      if (pr && pr.children.length > 0) el.appendChild(pr);
      return el;
    };
    const newCell = (like: Element | undefined): Element =>
      shaped('w:tc', 'w:tcPr', like, ['w:gridSpan', 'w:hMerge', 'w:vMerge', 'w:cellIns', 'w:cellDel', 'w:cellMerge', 'w:tcPrChange']);

    const down = new Array<number>(width).fill(0);   // rows still covered from above, per column
    const downSpan = new Array<number>(width).fill(1); // colspan of the covering cell, per column
    const written: Element[] = [];
    rows.forEach(row => {
      const above = written[written.length - 1] ?? oldRows[0];
      const copied = this.ix.elOf(row.cells.map(c => homes?.get(c)).find(Boolean)?.row, 'w:tr');
      const tr = take(this.ix.elOf(row.src, 'w:tr')) ?? shaped('w:tr', 'w:trPr', copied ?? above,
        ['w:gridBefore', 'w:gridAfter', 'w:wBefore', 'w:wAfter', 'w:ins', 'w:del', 'w:trPrChange', ...(copied ? [] : ['w:tblHeader'])]);
      const likeRow = above ? rowGridCells(above) : [];
      const out: Element[] = [];
      let skipBefore = 0;
      let skipAfter = 0;
      let col = 0;
      let next = 0;
      const put = (tc: Element, span: number, vMerge: 'restart' | 'continue' | null): void => {
        // Columns skipped in the middle of a row are real cells again.
        for (; skipAfter > 0; skipAfter--) { const gap = newCell(undefined); gap.appendChild(dom.createElementNS(W_NS, 'w:p')); out.push(gap); }
        setCellSpan(dom, tc, span, vMerge);
        out.push(tc);
        col += span;
      };
      while (col < width) {
        if (down[col] > 0) {
          const span = downSpan[col];
          const at = col;
          for (let k = col; k < col + span && k < width; k++) down[k] -= 1;
          let tc = take(placeholders.get(tr)?.find(c => c.col === at && c.span === span)?.tc);
          if (!tc) { tc = newCell(undefined); tc.appendChild(dom.createElementNS(W_NS, 'w:p')); }
          put(tc, span, 'continue');
          continue;
        }
        const cell = row.cells[next++];
        if (!cell) {
          const tc = newCell(undefined);
          tc.appendChild(dom.createElementNS(W_NS, 'w:p'));
          put(tc, 1, null);
          continue;
        }
        const span = Math.max(1, cell.colspan ?? 1);
        const deep = Math.max(1, cell.rowspan ?? 1);
        if (cell.pad && isBlankCell(cell)) {
          if (out.length === 0) skipBefore += span; else skipAfter += span;
          col += span;
          continue;
        }
        const at = col;
        const own = take(this.ix.elOf(cell.src, 'w:tc'));
        const tc = own
          ?? newCell(this.ix.elOf(homes?.get(cell)?.cell, 'w:tc')
            ?? likeRow.find(c => c.col === at && c.vMerge !== 'continue')?.tc ?? out[out.length - 1]);
        // An unused restart (a merge of one row) in the source is left alone.
        put(tc, span, deep > 1 ? 'restart' : cellVMerge(tc) === 'restart' && spans(this.baseCells.get(cell.src ?? '') ?? cell) === spans(cell) ? 'restart' : null);
        // Two cells split from one carry its identity: the second is new, and empty until it is written.
        if (own) this.cell(tc, cell);
        else this.container(tc, cell.blocks);
        if (deep > 1) for (let k = at; k < at + span && k < width; k++) { down[k] = deep - 1; downSpan[k] = span; }
      }
      if (out.length === 0) { // only skipped columns are left, and a row must have a cell
        skipBefore = 0;
        const tc = newCell(undefined);
        tc.appendChild(dom.createElementNS(W_NS, 'w:p'));
        put(tc, Math.max(1, width), null);
      }
      for (const old of childEls(tr, 'w:tc')) old.remove();
      for (const tc of out) tr.appendChild(tc); // after w:trPr
      setRowGridSkip(dom, tr, 'w:gridBefore', skipBefore);
      setRowGridSkip(dom, tr, 'w:gridAfter', skipAfter);
      written.push(tr);
    });
    placeInOrder(tbl, written, oldRows[0] ?? null);
    for (const tr of oldRows) if (!written.includes(tr)) tr.remove();
    const now = written.flatMap(tr => childEls(tr, 'w:tc'));
    this.keepLooseParts(oldCells.filter(tc => !now.includes(tc)), now);
    syncTableGrid(tbl, width);
  }
  /** What the rest of the document needs of the cells taken out of a table (see `retire`) goes, in its place, into the
   * nearest cell that stays: before the text of a later one, else after the text of an earlier one. */
  private keepLooseParts(gone: Element[], now: Element[]): void {
    if (gone.length === 0) return;
    const all = this.dom.createElementNS(W_NS, 'w:tbl'); // together: what lies in two of them is not loose
    for (const tc of gone) { this.takeOutAlive(tc); all.appendChild(tc); }
    const parts = brokenFieldParts(all);
    const loose = [...neededEnds(all), ...parts].filter(e => !this.inline.written.has(e));
    if (loose.length === 0) return;
    const old = now.filter(tc => this.ix.order(tc) >= 0);
    const kept = old.length > 0 ? old : now;
    const starts = new Map<Element, Node | null>(); // the text of a paragraph, before which several go in their order
    for (const e of loose.sort((a, b) => this.ix.order(a) - this.ix.order(b))) {
      const later = kept.find(tc => this.ix.order(tc) > this.ix.order(e));
      const ps = childEls(later ?? kept[kept.length - 1], 'w:p');
      const p = later ? ps[0] : ps[ps.length - 1];
      if (!p) continue;
      const el = parts.includes(e) ? this.dom.createElementNS(W_NS, 'w:r') : e.cloneNode(true) as Element;
      if (parts.includes(e)) el.appendChild(e.cloneNode(true));
      if (!starts.has(p)) starts.set(p, childEl(p, 'w:pPr')?.nextSibling ?? (childEl(p, 'w:pPr') ? null : p.firstChild));
      p.insertBefore(el, later ? starts.get(p) ?? null : null);
    }
  }
}

/** Top-level w:p that contain a w:drawing, in document order (C2 image-edit anchors). */
function drawingAnchorParas(container: Element): Element[] {
  return Array.from(container.children).filter(
    (e): e is Element => e.tagName === 'w:p' && e.getElementsByTagName('w:drawing').length > 0,
  );
}

/** Bring the drawing's wp:extent and (when present) the inner pic a:ext to the size of `image`, in place.
 * Nothing is written when it has that size already. */
function resizeDrawing(drawingPara: Element, image: { widthPt: number; heightPt: number }): void {
  const drawing = drawingPara.getElementsByTagName('w:drawing')[0];
  const ext = drawing?.getElementsByTagName('wp:extent')[0];
  const [cx, cy] = [toEmu(image.widthPt), toEmu(image.heightPt)];
  if (!drawing || cx <= 0 || cy <= 0 || (cx === Number(ext?.getAttribute('cx')) && cy === Number(ext?.getAttribute('cy')))) return;
  if (ext) { ext.setAttribute('cx', String(cx)); ext.setAttribute('cy', String(cy)); }
  const aExt = drawing.getElementsByTagName('a:ext')[0];
  if (aExt) { aExt.setAttribute('cx', String(cx)); aExt.setAttribute('cy', String(cy)); }
}

/** Points → EMU. */
const toEmu = (pt: number): number => Math.round(pt * 12700);

/** Decode a base64 string (no data: prefix) to raw bytes. */
function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Next free wp:docPr id (1 + max existing across the body's drawings). */
function nextDocPrId(body: Element): number {
  let max = 0;
  const docPrs = body.getElementsByTagName('wp:docPr');
  for (let i = 0; i < docPrs.length; i++) max = Math.max(max, Number(docPrs[i].getAttribute('id')) || 0);
  return max + 1;
}

/**
 * Build a minimal spec-valid inline-image paragraph:
 * `w:p > w:r > w:drawing > wp:inline > (wp:extent)(wp:docPr) a:graphic > a:graphicData >
 * pic:pic > (pic:nvPicPr)(pic:blipFill > a:blip r:embed)(pic:spPr > a:xfrm > a:ext + a:prstGeom)`.
 * cx/cy are EMU; `rId` is the image relationship id; `docPrId` must be unique in the document.
 */
export function buildDrawingParagraph(dom: Document, rId: string, cx: number, cy: number, docPrId: number): Element {
  const mk = (ns: string, qname: string, attrs?: Record<string, string>): Element => {
    const e = dom.createElementNS(ns, qname);
    if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const cxs = String(cx);
  const cys = String(cy);
  const name = `Picture ${docPrId}`;

  const p = mk(W_NS, 'w:p');
  const r = mk(W_NS, 'w:r');
  const drawing = mk(W_NS, 'w:drawing');
  const inline = mk(WP_NS, 'wp:inline', { distT: '0', distB: '0', distL: '0', distR: '0' });
  inline.appendChild(mk(WP_NS, 'wp:extent', { cx: cxs, cy: cys }));
  inline.appendChild(mk(WP_NS, 'wp:docPr', { id: String(docPrId), name }));

  const graphic = mk(DML_NS, 'a:graphic');
  const graphicData = mk(DML_NS, 'a:graphicData', { uri: `${DML_NS}/picture` });
  const pic = mk(PIC_NS, 'pic:pic');

  const nvPicPr = mk(PIC_NS, 'pic:nvPicPr');
  nvPicPr.appendChild(mk(PIC_NS, 'pic:cNvPr', { id: String(docPrId), name }));
  nvPicPr.appendChild(mk(PIC_NS, 'pic:cNvPicPr'));
  pic.appendChild(nvPicPr);

  const blipFill = mk(PIC_NS, 'pic:blipFill');
  const blip = mk(DML_NS, 'a:blip');
  blip.setAttributeNS(REL_R_NS, 'r:embed', rId);
  blipFill.appendChild(blip);
  const stretch = mk(DML_NS, 'a:stretch');
  stretch.appendChild(mk(DML_NS, 'a:fillRect'));
  blipFill.appendChild(stretch);
  pic.appendChild(blipFill);

  const spPr = mk(PIC_NS, 'pic:spPr');
  const xfrm = mk(DML_NS, 'a:xfrm');
  xfrm.appendChild(mk(DML_NS, 'a:off', { x: '0', y: '0' }));
  xfrm.appendChild(mk(DML_NS, 'a:ext', { cx: cxs, cy: cys }));
  spPr.appendChild(xfrm);
  const prstGeom = mk(DML_NS, 'a:prstGeom', { prst: 'rect' });
  prstGeom.appendChild(mk(DML_NS, 'a:avLst'));
  spPr.appendChild(prstGeom);
  pic.appendChild(spPr);

  graphicData.appendChild(pic);
  graphic.appendChild(graphicData);
  inline.appendChild(graphic);
  drawing.appendChild(inline);
  r.appendChild(drawing);
  p.appendChild(r);
  return p;
}

/** True for a top-level image-anchor element (a w:p containing a w:drawing). */
function isImageAnchorEl(el: Element): boolean {
  return el.tagName === 'w:p' && el.getElementsByTagName('w:drawing').length > 0;
}

/**
 * Save pre-pass (AFTER reconcileImageAnchors, BEFORE the block pass): move every picture of the body to its
 * MODEL position. Walk model blocks with a cursor over the body's NON-image-anchor block children (text +
 * tables + hyperlink anchors — the fixed reference points) and re-parent the picture before the cursor's
 * ref. Only image elements move, and only one that is not right after the block before it: moving one that
 * is in its place would carry it past a bookmark standing between the two blocks. A picture without `anchorId` is new here: the block pass writes it.
 * SAFETY GUARD: if the model image anchorIds aren't a dup-free subset of the map keys → skip entirely
 * (verbatim, never corrupt).
 */
function placeImageAnchors(anchorEl: Map<number, Element>, body: Element, blocks: DocBlock[]): Map<DocBlock, Element> {
  const placed = new Map<DocBlock, Element>();
  const existingIds = blocks
    .filter((b): b is DocImageBlock => isDocImageBlock(b) && typeof b.anchorId === 'number')
    .map(b => b.anchorId as number);
  const uniq = new Set(existingIds);
  if (uniq.size !== existingIds.length || existingIds.some(i => !anchorEl.has(i))) return placed; // guard → verbatim

  const refs = containerBlockEls(body).filter(el => !isImageAnchorEl(el));
  let r = 0;
  let last: Element | null = null;
  for (const b of blocks) {
    if (isDocImageBlock(b) && b.image) {
      const el = b.anchorId === undefined ? undefined : anchorEl.get(b.anchorId);
      if (!el) continue;
      if (blockBeside(el, 'previousElementSibling') !== last) {
        body.insertBefore(el, r < refs.length ? refs[r] : childEl(body, 'w:sectPr') ?? null); // w:sectPr stays last
      }
      placed.set(b, el);
      last = el;
    } else if (r < refs.length) {
      last = refs[r];
      r += 1;                                           // text / table / hyperlink-anchor block → advance
    }
  }
  return placed;
}

/** anchorId → its original DOM w:p, built ONCE pre-mutation (DOM is parse order, so D[i] has anchorId i).
 * Shared by reconcileImageAnchors (delete/resize) and placeImageAnchors (move) so both key on identity,
 * not position — element references survive both DOM deletion and reordering. */
function buildAnchorElMap(body: Element): Map<number, Element> {
  const map = new Map<number, Element>();
  drawingAnchorParas(body).forEach((el, i) => map.set(i, el));
  return map;
}

/**
 * C2 image edit (save pre-pass, BEFORE reconcileContainer): delete top-level drawing anchors whose
 * anchorId no longer survives in the model, and resize the rest in place. Keyed by the shared `anchorEl`
 * identity map (NOT position) so it composes with a MOVE (B slice 2) that reorders elements — behavior is
 * identical to the prior positional version (anchorEl.get(i) === the old D[i]). SAFETY GUARD: if the
 * surviving anchorIds aren't a duplicate-free subset of {0..m-1}, leave every image verbatim (never
 * corrupt). The surviving set is identity-only (any block with a numeric anchorId) — this INCLUDES an
 * unsupported-format image that round-tripped as a docx_link fallback, so it is preserved not deleted.
 */
function reconcileImageAnchors(anchorEl: Map<number, Element>, blocks: DocBlock[], remove: (p: Element) => void): void {
  const m = anchorEl.size;
  if (m === 0) return;
  const drawBlocks = blocks.filter((b): b is DocImageBlock => isDocImageBlock(b) && typeof b.anchorId === 'number');
  const ids = drawBlocks.map(b => b.anchorId as number);
  const S = new Set(ids);
  if (S.size !== ids.length || ids.some(i => i < 0 || i >= m)) return; // guard → verbatim
  for (let i = 0; i < m; i++) {
    const el = anchorEl.get(i);
    if (!el) continue;
    if (!S.has(i)) { remove(el); continue; }         // user-deleted (no surviving anchor for id i)
    const blk = drawBlocks.find(b => b.anchorId === i);
    if (blk?.image) resizeDrawing(el, blk.image);    // unextracted image → preserve verbatim, no resize
  }
}

/**
 * Write a full block model back into the ORIGINAL document XML IN PLACE. Generalizes
 * applyParagraphRuns: top-level paragraphs AND tables (cells rewritten, structure verbatim).
 * `opts.editImages` (editor save only) runs the image pre-passes, which share a once-built `anchorEl`
 * identity map: reconcileImageAnchors (delete/resize) → placeImageAnchors (move existing by anchorId) → the
 * block pass, which writes new pictures via opts.mintImage. Legacy callers (applyParagraphRuns,
 * paragraphs-only) omit editImages → images preserved verbatim (byte-identical).
 */
export function applyBlocks(
  documentXml: string,
  blocks: DocBlock[],
  ids?: DocApplyIds,
  opts?: {
    editImages?: boolean;
    mintImage?: MintImage;
    /** The model as it was before the user touched it. The editor passes its own unedited read-back, so
     * whatever its document structure cannot hold is not mistaken for an edit. Default: a fresh parse. */
    baseline?: DocBlock[];
  },
): string {
  const dom = new DOMParser().parseFromString(documentXml, 'application/xml');
  if (dom.getElementsByTagName('parsererror').length > 0) return documentXml;
  const body = dom.getElementsByTagName('w:body')[0];
  if (!body) return documentXml;
  const serialize = (): string => new XMLSerializer().serializeToString(dom);
  const untouched = serialize();
  const ix = new SourceIndex(dom, documentXml);
  const parsed = parseContainerBlocks(body, { ix }, true);
  // A picture the editor cannot show is known by its `src` alone: its number may have been lost on the
  // clipboard, or stand twice after a copy.
  const numbers = new Map(parsed.filter(isDocImageBlock).map(b => [b.src, b.anchorId]));
  const model = matchByPosition(blocks, parsed, !opts?.baseline).map(b => {
    if (!isDocImageBlock(b) || b.image || !b.src) return b;
    const anchorId = numbers.get(b.src);
    numbers.delete(b.src);
    return { ...b, anchorId };
  });
  const save = new SavePass(dom, ix, ids, body, model, opts?.baseline ?? parsed, !opts?.baseline);
  if (opts?.editImages) {
    const anchorEl = buildAnchorElMap(body);
    reconcileImageAnchors(anchorEl, model, p => save.release(p));
    save.placed = placeImageAnchors(anchorEl, body, model);
    save.mintImage = opts.mintImage;
  }
  save.body(body, model);
  const saved = serialize();
  // Nothing changed → the original string, not a re-serialization of it.
  return saved === untouched ? documentXml : saved.replace(XML_PROLOG, () => XML_PROLOG.exec(documentXml)?.[0] ?? '');
}
/** Everything before the root element. A serializer may drop or rewrite the XML declaration. */
const XML_PROLOG = /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*/;

/**
 * Write a full per-run model back into the ORIGINAL document XML IN PLACE — the
 * formatting-preserving successor to applyParagraphTexts. Delegates to applyBlocks;
 * a table-free doc has zero w:tbl → single segment with anchor=null → byte-identical
 * update/append-at-end/remove behavior to the original implementation.
 */
export function applyParagraphRuns(documentXml: string, paragraphs: DocParagraph[], ids?: DocApplyIds): string {
  return applyBlocks(documentXml, paragraphs, ids);
}
