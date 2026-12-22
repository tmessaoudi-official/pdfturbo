/**
 * docxProseMirror — bridge the docx model (docModel.ts) to a ProseMirror editor
 * built on docxSchema (paragraphs, headings, lists; strong/em/underline/font/size).
 *
 * The model is FLAT (one paragraph per OOXML `w:p`, list membership carried as
 * `list:{ordered,level}`), matching OOXML where each list item is a paragraph with
 * `w:numPr`. The PM doc is NESTED (bullet_list/ordered_list/list_item). The two
 * mappers convert between flat↔nested. Saving routes through opcEdit so untouched
 * OOXML (tables, styles) passes through verbatim; heading/list ids are resolved from
 * the package (opcParts) only when the model actually uses them.
 */
import { type Node as PMNode, type Slice } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { createDocxImageView } from './docxImageView';
import { moveImage } from './docxImageMove';
// ProseMirror's own stylesheet (sets `white-space: pre-wrap` etc.) — silences the
// "expects the CSS white-space property to be set" console warning and fixes wrapping.
import 'prosemirror-view/style/prosemirror.css';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import { history, undo, redo } from 'prosemirror-history';
import { splitListItem, liftListItem, sinkListItem } from 'prosemirror-schema-list';
import { tableEditing } from 'prosemirror-tables';

import { docxSchema } from './docxSchema';
import { buildDocxToolbar } from './docxToolbar';
import { findReplacePlugin } from './findReplacePlugin';
import { buildFindReplaceBar, type FindReplaceBar } from './findReplaceBar';
import { cleanWordHtml } from './wordPaste';
import { pasteCells } from './docxTablePaste';
import { resetPastedImageAnchors, firstImageFile, insertImageBlob } from './docxImagePaste';
import { type DocModel, type DocParagraph, type DocRun, type DocBlock, type DocTable, type DocCell, type DocRow, type DocImageBlock, isDocTable, isDocImageBlock, parseDocModel, applyBlocks, type DocApplyIds } from './docModel';
import { openOpc, getDocumentXml, setDocumentXml, packOpc, type OpcPackage } from './opcEdit';
import { extractDocImages, type DocImage } from './docxImages';
import { ensureHeadingStyles, ensureListNumbering, buildNumberingMap, buildHyperlinkMap, ensureHyperlinkRel, ensureImagePart } from './opcParts';
import { gcOrphanMediaParts } from './opcGc';
import { sanitizeLinkUrl } from '../utils/linkUrl';

const m = docxSchema.marks;
const n = docxSchema.nodes;

/** One model run → a ProseMirror text node carrying the corresponding marks. */
function inlineOf(run: DocRun): PMNode {
  const marks = [];
  if (run.bold) marks.push(m.strong.create());
  if (run.italic) marks.push(m.em.create());
  if (run.underline) marks.push(m.underline.create());
  if (run.fontFamily) marks.push(m.fontFamily.create({ family: run.fontFamily }));
  if (run.fontSize) marks.push(m.fontSize.create({ size: run.fontSize }));
  if (run.color) marks.push(m.color.create({ value: run.color }));
  if (run.linkUrl) marks.push(m.link.create({ href: run.linkUrl }));
  // An atom carries the formatting of its surroundings: text typed next to it takes its marks.
  const source = run.atom ? run.fmtSrc : run.src;
  if (source) marks.push(m.srcRun.create({ id: source }));
  if (run.atom) return n.docx_atom.create({ kind: run.atom, text: run.text, src: run.src ?? null }, null, marks);
  return docxSchema.text(run.text, marks);
}
function inlineFor(para: DocParagraph): PMNode[] {
  return para.runs.filter(r => r.text || r.atom).map(inlineOf);
}
/** A non-list model paragraph → a `heading` or `paragraph` node. */
function blockFor(para: DocParagraph): PMNode {
  const inline = inlineFor(para);
  if (para.heading) return n.heading.create({ level: para.heading, src: para.src ?? null }, inline);
  return n.paragraph.create({ src: para.src ?? null }, inline);
}
function listParagraph(para: DocParagraph): PMNode {
  return n.paragraph.create({ src: para.src ?? null }, inlineFor(para));
}

/** Build a (possibly nested) list node for items[pos] at `level`, consuming items of
 * the same ordered-ness at this level and recursing for deeper ones. Returns the list
 * node and the index of the first unconsumed item. */
function buildLevel(items: DocParagraph[], pos: number, level: number): { node: PMNode; next: number } {
  const ordered = items[pos].list?.ordered ?? false;
  const listItems: PMNode[] = [];
  let i = pos;
  while (i < items.length) {
    const lst = items[i].list;
    if (!lst || lst.level < level) break; // belongs to a shallower list → caller handles
    if (lst.level === level && lst.ordered !== ordered) break; // sibling list of other kind
    if (lst.level > level) break; // safety: deeper without a same-level parent here
    const children: PMNode[] = [listParagraph(items[i])];
    i += 1;
    // Absorb the deeper runs that follow as nested lists inside this item — a level may be skipped
    // (0 then 2), so each starts at its own level, not at level + 1.
    while (i < items.length && (items[i].list?.level ?? -1) > level) {
      const sub = buildLevel(items, i, items[i].list?.level ?? level + 1);
      children.push(sub.node);
      i = sub.next;
    }
    listItems.push(n.list_item.create(null, children));
  }
  const listType = ordered ? n.ordered_list : n.bullet_list;
  return { node: listType.create(null, listItems), next: i };
}

/** A maximal run of consecutive list paragraphs → one or more sibling list nodes. */
function buildListRun(items: DocParagraph[]): PMNode[] {
  const nodes: PMNode[] = [];
  let pos = 0;
  while (pos < items.length) {
    const r = buildLevel(items, pos, items[pos].list?.level ?? 0);
    nodes.push(r.node);
    pos = r.next === pos ? pos + 1 : r.next; // guard against non-advance
  }
  return nodes;
}

/** An opaque image/hyperlink anchor block → a read-only atom node (image or link). */
function imageBlockToNode(b: DocImageBlock): PMNode {
  if (b.image) {
    return n.docx_image.create({
      dataB64: b.image.dataB64,
      mime: b.image.mime,
      widthPt: b.image.widthPt,
      heightPt: b.image.heightPt,
      anchorId: b.anchorId ?? -1,
      src: b.anchorId === undefined ? b.src ?? null : null, // a picture in a cell; one of the body has its number
    });
  }
  return n.docx_link.create({ text: b.linkText ?? '', anchorId: b.anchorId ?? -1, src: b.src ?? null });
}

/** Emit a list of DocBlocks (paragraphs + tables + image anchors) into PM block nodes. Shared by body+cells. */
function blocksToNodes(blocks: DocBlock[]): PMNode[] {
  const out: PMNode[] = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (isDocTable(b)) { out.push(tableToNode(b)); i += 1; continue; }
    if (isDocImageBlock(b)) { out.push(imageBlockToNode(b)); i += 1; continue; }
    if (!b.list) { out.push(blockFor(b)); i += 1; continue; }
    // gather a maximal run of list paragraphs (existing buildListRun logic)
    const runItems: DocParagraph[] = [];
    while (i < blocks.length && !isDocTable(blocks[i]) && !isDocImageBlock(blocks[i]) && (blocks[i] as DocParagraph).list) {
      runItems.push(blocks[i] as DocParagraph); i += 1;
    }
    out.push(...buildListRun(runItems));
  }
  return out;
}
function tableToNode(table: DocTable): PMNode {
  const rows = table.rows.map(r =>
    n.table_row.create({ src: r.src ?? null }, r.cells.map(cellToNode)),
  );
  return n.table.create({ src: table.src ?? null }, rows);
}
function cellToNode(cell: DocCell): PMNode {
  const content = blocksToNodes(cell.blocks);
  const attrs: { colspan?: number; rowspan?: number; src: string | null; pad: boolean } = { src: cell.src ?? null, pad: cell.pad === true };
  if (cell.colspan && cell.colspan > 1) attrs.colspan = cell.colspan;
  if (cell.rowspan && cell.rowspan > 1) attrs.rowspan = cell.rowspan;
  // cellContent is block+ → guarantee at least one paragraph.
  return n.table_cell.create(attrs, content.length ? content : [n.paragraph.create()]);
}

/** DocModel → a ProseMirror document (flat paragraphs → nested headings/lists). */
export function docModelToDoc(model: DocModel): PMNode {
  const blocks = blocksToNodes(model.blocks);
  return n.doc.create(null, blocks.length ? blocks : [n.paragraph.create()]);
}

function runsOf(node: PMNode): DocRun[] {
  const runs: DocRun[] = [];
  node.forEach(inline => {
    const atom = inline.type.name === 'docx_atom';
    if (atom || (inline.isText && inline.text)) {
      const has = (name: string): boolean => inline.marks.some(mk => mk.type.name === name);
      const attr = (name: string, key: string): unknown => inline.marks.find(mk => mk.type.name === name)?.attrs[key];
      const family = attr('fontFamily', 'family');
      const size = attr('fontSize', 'size');
      const color = attr('color', 'value');
      const href = attr('link', 'href');
      runs.push({
        text: atom ? inline.attrs.text as string : inline.text ?? '',
        bold: has('strong') || undefined,
        italic: has('em') || undefined,
        underline: has('underline') || undefined,
        fontFamily: typeof family === 'string' ? family : undefined,
        fontSize: typeof size === 'number' ? size : undefined,
        color: typeof color === 'string' ? color : undefined,
        linkUrl: typeof href === 'string' ? href : undefined,
        ...(atom ? { atom: inline.attrs.kind as string, src: srcOf(inline), fmtSrc: attr('srcRun', 'id') as string | undefined }
          : { src: attr('srcRun', 'id') as string | undefined }),
      });
    } else if (inline.type.name === 'hard_break') {
      runs.push({ text: '\n', atom: 'br' }); // a pasted <br>
    }
  });
  return runs;
}
/** The source identity a node carries, if any. */
function srcOf(node: PMNode): string | undefined {
  return typeof node.attrs.src === 'string' ? node.attrs.src : undefined;
}
function clampHeading(level: unknown): 1 | 2 | 3 {
  const l = Number(level);
  return (l <= 1 ? 1 : l >= 3 ? 3 : 2) as 1 | 2 | 3;
}

/** Walk a PM block, appending flat model paragraphs; lists recurse with a depth. */
function emitBlock(node: PMNode, depth: number, out: DocBlock[]): void {
  const name = node.type.name;
  if (name === 'paragraph') {
    out.push({ runs: runsOf(node), src: srcOf(node) });
  } else if (name === 'heading') {
    out.push({ runs: runsOf(node), heading: clampHeading(node.attrs.level), src: srcOf(node) });
  } else if (name === 'bullet_list' || name === 'ordered_list') {
    const ordered = name === 'ordered_list';
    node.forEach(item => {
      // item is a list_item: first paragraph = this list entry, deeper nodes recurse.
      let first = true;
      item.forEach(child => {
        if (child.type.name === 'paragraph' && first) {
          out.push({ runs: runsOf(child), list: { ordered, level: depth }, src: srcOf(child) });
          first = false;
        } else {
          emitBlockTo(child, depth + 1, out); // a deeper list, or a table or picture put into the item
        }
      });
    });
  }
}

function cellOf(cellNode: PMNode): DocCell {
  const blocks: DocBlock[] = [];
  cellNode.forEach(child => emitBlockTo(child, 0, blocks));
  const cell: DocCell = { blocks: blocks.length ? blocks : [{ runs: [] }], src: srcOf(cellNode) };
  if (cellNode.attrs.pad === true) cell.pad = true;
  const colspan = Number(cellNode.attrs.colspan);
  const rowspan = Number(cellNode.attrs.rowspan);
  if (colspan > 1) cell.colspan = colspan;
  if (rowspan > 1) cell.rowspan = rowspan;
  return cell;
}
/** Like emitBlock but writes into a DocBlock[] and recognizes table + image/link atom nodes. */
function emitBlockTo(node: PMNode, depth: number, out: DocBlock[]): void {
  const name = node.type.name;
  if (name === 'docx_image') {
    const aid = Number(node.attrs.anchorId);
    out.push({
      kind: 'image',
      image: {
        dataB64: node.attrs.dataB64 as string,
        mime: node.attrs.mime as 'image/png' | 'image/jpeg',
        widthPt: Number(node.attrs.widthPt),
        heightPt: Number(node.attrs.heightPt),
      },
      ...(aid >= 0 ? { anchorId: aid } : {}),
      ...(srcOf(node) ? { src: srcOf(node) } : {}),
    });
    return;
  }
  if (name === 'docx_link') {
    const aid = Number(node.attrs.anchorId);
    out.push({ kind: 'image', linkText: node.attrs.text as string, src: srcOf(node), ...(aid >= 0 ? { anchorId: aid } : {}) });
    return;
  }
  if (name === 'table') {
    const rows: DocRow[] = [];
    node.forEach(rowNode => {
      const cells: DocCell[] = [];
      rowNode.forEach(cellNode => cells.push(cellOf(cellNode)));
      rows.push({ cells, src: srcOf(rowNode) });
    });
    out.push({ kind: 'table', rows, src: srcOf(node) });
    return;
  }
  emitBlock(node, depth, out);
}

/** A ProseMirror document → DocModel (inverse of docModelToDoc; nested → flat). */
export function docToDocModel(doc: PMNode): DocModel {
  const blocks: DocBlock[] = [];
  doc.forEach(block => emitBlockTo(block, 0, blocks));
  const paragraphs = blocks.filter((b): b is DocParagraph => !isDocTable(b) && !isDocImageBlock(b));
  return { blocks, paragraphs };
}

/** Tells the user something: a locale key and how serious it is. */
export type DocxNotify = (key: string, kind: 'info' | 'warn' | 'error') => void;

export interface DocxEditorHandle {
  /** Serialize the current editor content back into .docx bytes (in-place save). */
  save(): Uint8Array;
  /** True when the document changed since it was opened or last saved. */
  isDirty?(): boolean;
  /** The current editable model — used by PDF export. */
  getModel(): DocModel;
  /** Inline images extracted from the OPC (read-only, for PDF export — NOT in the editable model). */
  getImages(): DocImage[];
  /** The underlying ProseMirror view (for wiring toolbars). */
  view: EditorView;
  /** The rich-text toolbar element (the controller mounts it above the editor). */
  toolbarDom?: HTMLElement;
  /** The find/replace bar element (the controller mounts it below the toolbar). */
  findReplaceBar?: HTMLElement;
  /** Tear down the editor view. */
  destroy(): void;
}

/** Collect every external `linkUrl` used across a block tree (incl. table cells). */
function collectLinkUrls(blocks: DocBlock[], out: Set<string>): void {
  for (const b of blocks) {
    if (isDocTable(b)) { for (const r of b.rows) for (const c of r.cells) collectLinkUrls(c.blocks, out); }
    else if (!isDocImageBlock(b)) { for (const run of b.runs) if (run.linkUrl) out.add(run.linkUrl); }
  }
}

/** `<source run> <address>` of every linked piece of text in a block tree. */
function linkedRuns(blocks: DocBlock[], out = new Set<string>()): Set<string> {
  for (const b of blocks) {
    if (isDocTable(b)) for (const r of b.rows) for (const c of r.cells) linkedRuns(c.blocks, out);
    else if (!isDocImageBlock(b)) for (const run of b.runs) {
      const src = run.atom ? run.fmtSrc : run.src;
      if (src && run.linkUrl) out.add(`${src} ${run.linkUrl}`);
    }
  }
  return out;
}

/** Give the image blocks of a tree, those in table cells included, their pictures. */
function mergeImages(blocks: DocBlock[], images: Map<string | undefined, DocImage>): void {
  for (const b of blocks) {
    if (isDocTable(b)) for (const r of b.rows) for (const c of r.cells) mergeImages(c.blocks, images);
    else if (isDocImageBlock(b)) {
      const img = images.get(b.src);
      if (img) b.image = { dataB64: img.dataB64, mime: img.mime, widthPt: img.widthPt, heightPt: img.heightPt };
    }
  }
}

/**
 * Open a .docx, render its top-level paragraphs into an editable ProseMirror view
 * mounted in `container`, and return a handle whose save() writes edits back in
 * place (whatever was not edited is not rewritten; heading/list ids resolved only when used).
 */
export function mountDocxEditor(container: HTMLElement, bytes: Uint8Array, notify: DocxNotify = () => {}): DocxEditorHandle {
  const opc = openOpc(bytes);
  const originalXml = getDocumentXml(opc);
  const linkMap = buildHyperlinkMap(opc);
  const knownLinks = new Map(Array.from(linkMap, ([rId, url]) => [url, rId]));
  const model = parseDocModel(originalXml, buildNumberingMap(opc), linkMap);
  // Inline images are extracted once from the OPC and exposed read-only for the PDF export. They
  // are ALSO merged (by the identity of their paragraph) into the image-anchor blocks so the editor can render
  // them inline read-only — the source w:p is still preserved verbatim by the reconciler's anchor
  // skip, so the image bytes here are display-only and never re-serialized through the run model.
  const images = extractDocImages(opc.files);
  mergeImages(model.blocks, new Map(images.map(img => [img.src, img])));

  const openedDoc = docModelToDoc(model);
  let savedDoc = openedDoc;
  // What the editor says about the document before anyone touches it. The save compares with THIS, not
  // with a parse of the file, so what the editor's structure cannot hold is not taken for an edit.
  const baseline = docToDocModel(openedDoc).blocks;
  const ownLinks = linkedRuns(baseline);

  // Forward-declared so the Mod-f/Mod-h keymap (built at state creation, before the
  // view+bar exist) can open the bar once it's wired up.
  let barRef: FindReplaceBar | null = null;

  const state = EditorState.create({
    doc: openedDoc,
    plugins: [
      // Editor-wide undo (C2): records every transaction so resize/delete AND typing are undoable.
      // First in the list so it wraps all later keymaps' transactions. Composes with findReplacePlugin's
      // single-transaction replace-all (one undo step) and tableEditing.
      history(),
      keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Mod-Shift-z': redo }),
      // Move the selected image one top-level block up/down (B slice 2); no-op when no image is selected.
      keymap({ 'Alt-ArrowUp': moveImage(-1), 'Alt-ArrowDown': moveImage(1) }),
      tableEditing(),
      findReplacePlugin(),
      // Mod-f / Mod-h open the in-app find/replace bar. This intentionally overrides the
      // browser's native Find — but ONLY while the editor view holds DOM focus, because a
      // prosemirror-keymap handler is dispatched solely on editor-focused keydown. Outside
      // the editor (or with it closed) the browser's Ctrl+F works normally. This matches the
      // in-app-editor norm (Google Docs / VS Code / Notion all capture Ctrl+F when focused).
      keymap({
        'Mod-f': () => {
          barRef?.open(false);
          return true;
        },
        'Mod-h': () => {
          barRef?.open(true);
          return true;
        },
      }),
      keymap({
        Enter: splitListItem(n.list_item),
        Tab: sinkListItem(n.list_item),
        'Shift-Tab': liftListItem(n.list_item),
      }),
      keymap(baseKeymap),
    ],
  });
  // Ctrl/Cmd+Shift+V arms a one-shot plain-text paste (read+cleared by handlePaste).
  let _plainPasteArmed = false;
  const _onKeydown = (e: KeyboardEvent): void => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'v' || e.key === 'V')) {
      _plainPasteArmed = true;
    }
  };

  // Pictures of the HTML being pasted or dropped that were not taken over.
  let picturesLeftOut = 0;
  /** Say so when there were any. True when nothing else came with them: then the document stays as it is. */
  const onlyLeftOut = (slice: Slice): boolean => {
    if (picturesLeftOut === 0) return false;
    picturesLeftOut = 0;
    notify('docxEditor.pastePicturesSkipped', 'warn');
    return slice.size === 0;
  };

  const view = new EditorView(container, {
    state,
    attributes: { tabindex: '0' }, // reached and scrolled with the keyboard, which axe asks of a scrolling area
    nodeViews: { docx_image: (node, v, getPos) => createDocxImageView(node, v, getPos) },
    transformPastedHTML: (html: string): string => {
      picturesLeftOut = 0;
      return cleanWordHtml(html, {
        ownLink: (run, href) => ownLinks.has(`${run} ${href}`),
        pictureLeftOut: () => { picturesLeftOut += 1; },
      });
    },
    // Reset every pasted docx_image's anchorId → -1 so the save mints fresh media instead of
    // tripping the dup-free anchor guard (which would bail the save to verbatim). Covers both the
    // intra-editor slice path AND the HTML-parse path (transformPasted runs on the final slice).
    transformPasted: (slice) => resetPastedImageAnchors(slice),
    handlePaste: (v, event, slice): boolean => {
      if (_plainPasteArmed) {
        _plainPasteArmed = false;
        const text = event.clipboardData?.getData('text/plain') ?? '';
        // Drop SOURCE formatting; inserted text inherits the destination context
        // (true "paste and match style"). insertText is jsdom-safe; pasteText is not.
        v.dispatch(v.state.tr.insertText(text));
        return true;
      }
      // External image blob (OS "copy image" / screenshot) → insert as a new docx_image.
      const file = firstImageFile(event.clipboardData);
      if (file === null) return onlyLeftOut(slice) || pasteCells(v.state, slice, v.dispatch); // anything else: PM's own paste
      picturesLeftOut = 0; // the <img> that came with it is this file
      void insertImageBlob(v, file);
      return true;
    },
    handleDrop: (_v, _event, slice): boolean => onlyLeftOut(slice),
  });
  view.dom.addEventListener('keydown', _onKeydown);
  const toolbar = buildDocxToolbar(view);
  const bar = buildFindReplaceBar(view);
  barRef = bar;
  // Centralise the post-transaction sync so BOTH the toolbar and the find/replace bar
  // refresh (the toolbar set its own dispatchTransaction; this supersedes it). setProps
  // merges, so transformPastedHTML / handlePaste are preserved.
  view.setProps({
    dispatchTransaction(tr): void {
      view.updateState(view.state.apply(tr));
      toolbar.update();
      bar.update();
    },
  });

  return {
    view,
    toolbarDom: toolbar.dom,
    findReplaceBar: bar.dom,
    save(): Uint8Array {
      const edited = docToDocModel(view.state.doc);
      // Every save starts from the package as it was opened: what one save adds (an image, a style) or
      // collects (a deleted picture's bytes) must not decide what the next one finds after an undo.
      const pkg: OpcPackage = { files: { ...opc.files } };
      // A link target the document already has keeps its relationship, whatever its scheme (tel:, file:,
      // a relative path). Only a NEW target is sanitized; an unsafe one is written as plain text.
      const rawUrls = new Set<string>();
      collectLinkUrls(edited.blocks, rawUrls);
      const links = new Map<string, string>();
      for (const raw of rawUrls) {
        const known = knownLinks.get(raw);
        const safe = known ? null : sanitizeLinkUrl(raw);
        if (known) links.set(raw, known);
        else if (safe) links.set(raw, ensureHyperlinkRel(pkg, safe));
      }
      // Styles and numbering are looked up (and injected when missing) only if a paragraph needs one.
      let headings: DocApplyIds['heading'] | undefined;
      let lists: ReturnType<typeof ensureListNumbering> | undefined;
      const ids: DocApplyIds = {
        get heading() { return (headings ??= ensureHeadingStyles(pkg)); },
        get bulletNumId() { return (lists ??= ensureListNumbering(pkg)).bulletNumId; },
        get orderedNumId() { return (lists ??= ensureListNumbering(pkg)).orderedNumId; },
        links,
      };
      const xml = applyBlocks(originalXml, edited.blocks, ids, {
        editImages: true,
        mintImage: (img, mime) => ensureImagePart(pkg, img, mime).rId,
        baseline,
      });
      if (xml !== originalXml) setDocumentXml(pkg, xml);
      // WS4-D — the delete pre-pass above removes an image's anchor paragraph, which strips its
      // `r:embed` from document.xml but leaves the relationship and `word/media/imageN.*` behind:
      // the picture is gone from Word and still in the file, recoverable by renaming to `.zip`.
      // Runs LAST, once every part this save is going to rewrite has been written, because it
      // decides what is reachable by reading those parts. It is a no-op on a package with no
      // orphan, so a save that deletes nothing stays byte-identical.
      gcOrphanMediaParts(pkg);
      savedDoc = view.state.doc;
      return packOpc(pkg);
    },
    isDirty(): boolean {
      return !view.state.doc.eq(savedDoc);
    },
    getModel(): DocModel {
      return docToDocModel(view.state.doc);
    },
    getImages(): DocImage[] {
      return images;
    },
    destroy(): void {
      view.dom.removeEventListener('keydown', _onKeydown);
      bar.destroy();
      toolbar.destroy();
      view.destroy();
    },
  };
}
