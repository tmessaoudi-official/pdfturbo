/**
 * docInline — the inline content of one `w:p`: how it is read into model runs, and how an EDITED
 * paragraph is written back without losing anything the editor cannot show.
 *
 * Every element of the source document has an identity (`SourceIndex`), and a model run carries the
 * identity of the `w:r` it came from. Reading splits a paragraph into three kinds of item:
 *
 *  - TEXT: the `w:t` content of a run — editable;
 *  - ATOM: something the reader sees but the editor cannot edit (tab, break, footnote mark, field,
 *    equation, tracked insertion, embedded object, …) — one opaque inline node the user can move past
 *    or delete, written back as a clone of its source elements;
 *  - MARKER: something invisible (bookmark, comment range, spelling mark, tracked deletion, one end of
 *    a field that spans paragraphs) — never shown, always written back, in its original order.
 *
 * Writing starts from the source elements, never from the model alone: a run keeps its own `w:rPr` and
 * only the properties the user changed are touched. Source elements are cloned, never moved, so any run
 * may be written into any paragraph (a join, a cut and paste) whatever the order.
 */
export const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export interface DocRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Run font family (w:rFonts@w:ascii). */
  fontFamily?: string;
  /** Run font size in POINTS (w:sz is half-points: written as pt*2). */
  fontSize?: number;
  /** Run color as a #rrggbb hex string (w:color@w:val, which stores RRGGBB without '#'). */
  color?: string;
  /** External hyperlink target. Maps to the PM `link` mark; consecutive runs sharing a new linkUrl are
   * wrapped in one `w:hyperlink` on save, an untouched link keeps its own element and relationship. */
  linkUrl?: string;
  /** Identity of the source element (`w:r` for text, the object's first element for an atom). */
  src?: string;
  /** Kind of an opaque inline object (`tab`, `br`, `footnoteReference`, `field`, …); `text` is then how it reads. */
  atom?: string;
  /** On an atom: the source run whose formatting (carried by this run's own fields) text typed next to it takes. */
  fmtSrc?: string;
}

/** Direct child of `el` with the given tag (not a deep descendant). */
export function childEl(el: Element | undefined, tag: string): Element | undefined {
  if (!el) return undefined;
  for (let i = 0; i < el.children.length; i++) if (el.children[i].tagName === tag) return el.children[i];
  return undefined;
}

// ── Source identity ─────────────────────────────────────────────────────────────────────────────

/** `order`: where the run's text starts — what stands before it IN the run (one end of a field) goes first. */
interface RunInfo { run: Element; link?: Element; para: Element; order: number }
interface AtomInfo { els: Element[]; run?: Element; link?: Element; para: Element }
/** An invisible item. `run` set → `els` is one child of that run; else inline-level elements. */
export interface Marker { order: number; els: Element[]; run?: Element; link?: Element; field: boolean }

/**
 * Identity of every element of one document.xml: `<document key>:<document-order index>`. The key is a
 * hash of the XML, so an id pasted in from ANOTHER document resolves to nothing instead of to an
 * unrelated element. The same XML always gives the same ids, which is how the parse at open and the
 * parse at save agree.
 */
export class SourceIndex {
  readonly runs = new Map<string, RunInfo>();
  readonly atoms = new Map<string, AtomInfo>();
  /** Per source paragraph, in document order. */
  readonly markers = new Map<Element, Marker[]>();
  /** Where the first thing one can see in a paragraph starts. */
  readonly starts = new Map<Element, number>();
  private readonly key: string;
  private readonly els: Element[];
  private readonly orders = new Map<Element, number>();

  constructor(dom: Document, xml: string) {
    let h = 0x811c9dc5;
    for (let i = 0; i < xml.length; i++) h = Math.imul(h ^ xml.charCodeAt(i), 0x01000193);
    this.key = `${(h >>> 0).toString(36)}-${xml.length.toString(36)}`;
    this.els = Array.from(dom.getElementsByTagName('*'));
    this.els.forEach((el, i) => this.orders.set(el, i));
  }
  idOf(el: Element): string { return `${this.key}:${this.order(el)}`; }
  order(el: Element): number { return this.orders.get(el) ?? -1; }
  /** The element behind an id, when it belongs to this document and has the expected tag. */
  elOf(id: string | undefined, tag: string): Element | undefined {
    if (!id || !id.startsWith(`${this.key}:`)) return undefined;
    const el = this.els[Number(id.slice(this.key.length + 1))];
    return el?.tagName === tag ? el : undefined;
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────

const OFF_VALS = new Set(['false', '0', 'none', 'off']);
/** A boolean toggle child (w:b/w:i/w:u): on unless explicitly w:val="false|0|none|off". */
function toggleOn(rPr: Element | undefined, tag: string): boolean {
  const el = childEl(rPr, tag);
  if (!el) return false;
  const v = el.getAttribute('w:val');
  return v === null || !OFF_VALS.has(v.toLowerCase());
}

/** The modelled formatting of a `w:r`. */
function runFormat(r: Element): Omit<DocRun, 'text'> {
  const rPr = childEl(r, 'w:rPr');
  const fonts = childEl(rPr, 'w:rFonts');
  const sz = childEl(rPr, 'w:sz');
  const szVal = sz ? Number(sz.getAttribute('w:val')) : NaN;
  const family = fonts?.getAttribute('w:ascii') ?? fonts?.getAttribute('w:hAnsi') ?? undefined;
  const colorVal = childEl(rPr, 'w:color')?.getAttribute('w:val') ?? '';
  return {
    bold: toggleOn(rPr, 'w:b') || undefined,
    italic: toggleOn(rPr, 'w:i') || undefined,
    underline: toggleOn(rPr, 'w:u') || undefined,
    fontFamily: family || undefined,
    fontSize: Number.isFinite(szVal) && szVal > 0 ? szVal / 2 : undefined,
    color: /^[0-9a-f]{6}$/i.test(colorVal) ? `#${colorVal.toLowerCase()}` : undefined,
  };
}

/** The `r:id` of a `w:hyperlink` (external relationship), or null for an internal-anchor link. */
export function hyperlinkRelId(hl: Element): string | null {
  return hl.getAttributeNS(REL_R_NS, 'id') ?? hl.getAttribute('r:id');
}

/** Run children that show nothing by themselves. */
const RUN_MARKERS = new Set([
  'w:fldChar', 'w:instrText', 'w:delInstrText', 'w:delText', 'w:lastRenderedPageBreak', 'w:commentReference',
  'w:annotationRef', 'w:footnoteRef', 'w:endnoteRef', 'w:separator', 'w:continuationSeparator',
]);
/** Run children that are part of a complex field: losing one of them breaks a field spanning paragraphs. */
const FIELD_PARTS = new Set(['w:fldChar', 'w:instrText', 'w:delInstrText']);
/** One end of a range (`w:bookmarkStart`, `w:commentRangeEnd`, `w:permStart`, `w:moveFromRangeEnd`, …). */
const isRangeEnd = (tag: string): boolean => /^w:\w+(Start|End)$/.test(tag);
/** Inline-level elements that show nothing: range ends, proofing marks, tracked deletions. */
export const isInlineMarker = (tag: string): boolean =>
  isRangeEnd(tag) || tag === 'w:proofErr' || tag === 'w:del' || tag === 'w:moveFrom';

/** Something that holds an id (a note mark, a tracked change, a content control, a picture) is ONE thing: it
 * cannot stand in the document twice. A tab, a field, an equation or a smart tag can. */
export const holdsId = (els: Element[]): boolean =>
  els.some(el => [el, ...Array.from(el.getElementsByTagName('*'))].some(e =>
    e.localName === 'id' || Array.from(e.attributes).some(a => a.localName === 'id')));
/** Marks that are raised by their own run: text next to them is formatted like the other text. */
const NOTE_MARKS = new Set(['footnoteReference', 'endnoteReference']);

/** How the text of an opaque element reads (`w:t` and equation `m:t`). */
export function readingText(els: Element[]): string {
  let out = '';
  for (const el of els) {
    for (const n of Array.from(el.getElementsByTagName('*'))) {
      if (n.tagName === 'w:t' || n.tagName === 'm:t') out += n.textContent ?? '';
      else if (n.tagName === 'w:tab' && n.parentElement?.tagName === 'w:r') out += '\t'; // not a tab STOP
    }
  }
  return out;
}
/** Kind + reading text of a run child that is not text. */
function runChildAtom(el: Element): { atom: string; text: string } {
  const kind = el.localName;
  if (kind === 'tab' || kind === 'ptab') return { atom: kind, text: '\t' };
  if (kind === 'cr') return { atom: kind, text: '\n' };
  if (kind === 'br') {
    const type = el.getAttribute('w:type');
    return type === 'page' ? { atom: 'pageBreak', text: '' }
      : type === 'column' ? { atom: 'columnBreak', text: '' } : { atom: 'br', text: '\n' };
  }
  if (kind === 'noBreakHyphen') return { atom: kind, text: '-' };
  return { atom: kind, text: readingText([el]) };
}

/**
 * Index of the sibling that closes the complex field opened in `kids[i]`, or -1 when that run opens
 * none, or opens one that does not close among these siblings (a field spanning paragraphs). The
 * separator of such a field stands in a run of its own and opens nothing.
 */
function fieldEnd(kids: Element[], i: number): number {
  if (kids[i].getElementsByTagName('w:fldChar')[0]?.getAttribute('w:fldCharType') !== 'begin') return -1;
  let depth = 0;
  for (let j = i; j < kids.length; j++) {
    const marks = kids[j].getElementsByTagName('w:fldChar');
    for (let k = 0; k < marks.length; k++) {
      const type = marks[k].getAttribute('w:fldCharType');
      if (type === 'begin') depth += 1;
      else if (type === 'end') depth -= 1;
      if (depth < 0) return -1;
    }
    if (depth === 0) return j;
  }
  return -1;
}

/**
 * Read a paragraph's inline content into model runs, in order, recording in `ix` where each run, atom
 * and marker came from. An external `w:hyperlink`'s runs are read once, tagged with the resolved URL.
 */
export function readInline(ix: SourceIndex, p: Element, linkMap?: Map<string, string>): DocRun[] {
  const out: DocRun[] = [];
  const markers: Marker[] = [];
  ix.markers.set(p, markers);
  /** Per atom: the run its neighbours are formatted like, when it is known at once, and its link. */
  const beside = new Map<DocRun, { run?: Element; link?: Element }>();
  const atom = (els: Element[], what: { atom: string; text: string }, where: { run?: Element; link?: Element }, linkUrl?: string): void => {
    const src = ix.idOf(els[0]);
    ix.atoms.set(src, { els, para: p, ...where });
    const run: DocRun = { ...what, src, linkUrl };
    beside.set(run, { run: NOTE_MARKS.has(what.atom) ? undefined : where.run, link: where.link });
    out.push(run);
  };
  const readRun = (r: Element, link?: Element, linkUrl?: string): void => {
    const src = ix.idOf(r);
    const fmt = runFormat(r);
    const firstText = childEl(r, 'w:t');
    ix.runs.set(src, { run: r, link, para: p, order: ix.order(firstText ?? r) });
    let text = '';
    const flush = (): void => { if (text) out.push({ text, ...fmt, linkUrl, src }); text = ''; };
    for (const c of Array.from(r.children)) {
      if (c.tagName === 'w:rPr') continue;
      if (c.tagName === 'w:t') text += c.textContent ?? '';
      else if (RUN_MARKERS.has(c.tagName)) {
        markers.push({ order: ix.order(c), els: [c], run: r, link, field: FIELD_PARTS.has(c.tagName) });
      } else { flush(); atom([c], runChildAtom(c), { run: r, link }, linkUrl); }
    }
    flush();
  };
  const walk = (parent: Element, link?: Element, linkUrl?: string): void => {
    const kids = Array.from(parent.children);
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i];
      if (el.tagName === 'w:pPr') continue;
      if (el.tagName === 'w:r') {
        const end = fieldEnd(kids, i);
        if (end < 0) { readRun(el, link, linkUrl); continue; }
        const els = kids.slice(i, end + 1);
        atom(els, { atom: 'field', text: readingText(els) }, { link }, linkUrl);
        i = end;
      } else if (el.tagName === 'w:hyperlink' && !link && hyperlinkRelId(el)) {
        walk(el, el, linkMap?.get(hyperlinkRelId(el) ?? '') || undefined);
      } else if (isInlineMarker(el.tagName)) {
        markers.push({ order: ix.order(el), els: [el], link, field: false });
      } else atom([el], { atom: el.localName, text: readingText([el]) }, { link }, linkUrl);
    }
  };
  walk(p);
  const first = out[0]?.src;
  if (first) ix.starts.set(p, ix.runs.get(first)?.order ?? ix.order(ix.atoms.get(first)?.els[0] ?? p));
  out.forEach((r, i) => {
    const by = beside.get(r);
    if (!by) return;
    let run = by.run;
    if (!run) { // like the text before it, else the text after it, else what it shows itself
      const text = (x: DocRun): Element | undefined => {
        const info = x.atom ? undefined : ix.runs.get(x.src ?? '');
        return info && info.link === by.link ? info.run : undefined;
      };
      run = out.slice(0, i).reverse().map(text).find(Boolean) ?? out.slice(i + 1).map(text).find(Boolean) ?? shownRun(ix.atoms.get(r.src ?? '')?.els ?? []);
      if (run && !ix.runs.has(ix.idOf(run))) ix.runs.set(ix.idOf(run), { run, link: by.link, para: p, order: ix.order(ix.atoms.get(r.src ?? '')?.els[0] ?? run) });
    }
    if (run) Object.assign(r, runFormat(run), { fmtSrc: ix.idOf(run) });
  });
  return out;
}
/** The run that holds the first text an opaque object shows. */
function shownRun(els: Element[]): Element | undefined {
  for (const el of els) {
    const t = el.getElementsByTagName('w:t')[0];
    if (t?.parentElement?.tagName === 'w:r') return t.parentElement;
  }
  return undefined;
}

// ── Comparing ───────────────────────────────────────────────────────────────────────────────────

const FORMAT_KEYS = ['bold', 'italic', 'underline', 'fontFamily', 'fontSize', 'color'] as const;
function runKey(r: DocRun, withSrc: boolean): string {
  return JSON.stringify([r.atom ? '' : FORMAT_KEYS.map(k => r[k] || 0), r.linkUrl ?? 0, r.atom ?? 0, withSrc ? r.src ?? 0 : 0]);
}
/** True when two run lists say the same thing (adjacent equal runs merged). Identities count only when
 * both sides carry them, so a hand-built model compares by content. */
export function sameRuns(a: DocRun[], b: DocRun[]): boolean {
  const withSrc = a.some(r => r.src) && b.some(r => r.src);
  const norm = (runs: DocRun[]): [string, string][] => {
    const out: [string, string][] = [];
    for (const r of runs) {
      if (!r.text && !r.atom) continue;
      const key = runKey(r, withSrc);
      const last = out[out.length - 1];
      if (last && last[0] === key && !r.atom) last[1] += r.text; else out.push([key, r.text]);
    }
    return out;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

// ── Writing ─────────────────────────────────────────────────────────────────────────────────────

/** Run-property (CT_RPr / EG_RPrBase) child order per ECMA-376 — keeps a changed `w:rPr` spec-valid.
 * Unknown tags sort after all known ones (stable). */
const RPR_ORDER = [
  'w:rStyle', 'w:rFonts', 'w:b', 'w:bCs', 'w:i', 'w:iCs', 'w:caps', 'w:smallCaps',
  'w:strike', 'w:dstrike', 'w:outline', 'w:shadow', 'w:emboss', 'w:imprint',
  'w:noProof', 'w:snapToGrid', 'w:vanish', 'w:webHidden', 'w:color', 'w:spacing',
  'w:w', 'w:kern', 'w:position', 'w:sz', 'w:szCs', 'w:highlight', 'w:u', 'w:effect',
  'w:bdr', 'w:shd', 'w:fitText', 'w:vertAlign', 'w:rtl', 'w:cs', 'w:em', 'w:lang',
  'w:eastAsianLayout', 'w:specVanish', 'w:oMath',
];
function sortRPrChildren(rPr: Element): void {
  const ord = (el: Element): number => { const i = RPR_ORDER.indexOf(el.tagName); return i < 0 ? RPR_ORDER.length : i; };
  Array.from(rPr.children)
    .map((el, idx) => ({ el, idx, ord: ord(el) }))
    .sort((a, b) => a.ord - b.ord || a.idx - b.idx)
    .forEach(({ el }) => rPr.appendChild(el)); // appendChild moves it to the end → final order
}

/**
 * Bring `rPr` from the formatting `base` to the formatting of `run`, touching ONLY what differs: a
 * double underline, a theme font or a theme colour the user did not change stays as it was written.
 */
function applyFormat(dom: Document, rPr: Element, run: DocRun, base: Partial<DocRun>): void {
  const drop = (...tags: string[]): void => { for (const c of Array.from(rPr.children)) if (tags.includes(c.tagName)) c.remove(); };
  const add = (tag: string, attrs: Record<string, string> = {}): void => {
    const e = dom.createElementNS(W_NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    rPr.appendChild(e);
  };
  const differs = (k: typeof FORMAT_KEYS[number]): boolean => (run[k] || undefined) !== (base[k] || undefined);
  if (differs('fontFamily')) {
    drop('w:rFonts');
    if (run.fontFamily) add('w:rFonts', { 'w:ascii': run.fontFamily, 'w:hAnsi': run.fontFamily, 'w:cs': run.fontFamily });
  }
  if (differs('bold')) { drop('w:b'); if (run.bold) add('w:b'); }
  if (differs('italic')) { drop('w:i'); if (run.italic) add('w:i'); }
  if (differs('underline')) { drop('w:u'); if (run.underline) add('w:u', { 'w:val': 'single' }); }
  if (differs('color')) {
    drop('w:color');
    const hex = /^#?([0-9a-f]{6})$/i.exec((run.color ?? '').trim());
    if (hex) add('w:color', { 'w:val': hex[1].toLowerCase() });
  }
  if (differs('fontSize')) {
    drop('w:sz', 'w:szCs');
    if (run.fontSize && run.fontSize > 0) {
      const hp = String(Math.round(run.fontSize * 2)); // points → half-points
      add('w:sz', { 'w:val': hp });
      add('w:szCs', { 'w:val': hp });
    }
  }
  if (FORMAT_KEYS.some(differs)) sortRPrChildren(rPr);
}

const clone = (el: Element): Element => el.cloneNode(true) as Element;

/** Everything one save needs to write inline content (see docModel's `applyBlocks`). */
export class InlineWriter {
  /** Markers of each source paragraph not written yet. A paragraph split in two shares one queue. */
  private readonly queues = new Map<Element, Marker[]>();
  /** Marker elements already written (a joined paragraph's markers go to the paragraph that took it in). */
  readonly written = new Set<Element>();
  constructor(
    private readonly dom: Document,
    private readonly ix: SourceIndex,
    /** Each source run/atom as the unedited model had it. */
    private readonly baseRuns: Map<string, DocRun>,
    /** New url → relationship id. */
    private readonly links: () => Map<string, string> | undefined,
    /** Source paragraphs that still exist in the edited model. */
    private readonly alive: Set<Element>,
    /** The one model occurrence that may write an atom which cannot be copied. */
    private readonly atomOwner: Map<string, DocRun>,
    /** Source paragraphs some text of which is still in the edited model, wherever it is. */
    private readonly textKept: Set<Element>,
  ) {
    this.order = Array.from(ix.markers.keys());
  }
  /** Every source paragraph, in document order. */
  private readonly order: Element[];

  /** The erased paragraphs right before `p`: a deletion that ends inside `p` began in or before them. One
   * whose text went elsewhere is not erased. */
  private erasedBefore(p: Element, joined: Set<Element>): Element[] {
    const out: Element[] = [];
    for (let k = this.order.indexOf(p) - 1; k >= 0; k--) {
      const q = this.order[k];
      if (this.alive.has(q) || q.parentNode !== p.parentNode || (this.textKept.has(q) && !joined.has(q))) break;
      out.unshift(q);
    }
    return out;
  }

  pending(p: Element): Marker[] {
    let q = this.queues.get(p);
    if (!q) { q = [...(this.ix.markers.get(p) ?? [])]; this.queues.set(p, q); }
    return q;
  }
  /** Take over what an erased paragraph must leave behind, in order: the parts of a field and the ends of
   * a range that go on in another paragraph. The rest of its markers go with it. */
  private takeLeft(p: Element): Marker[] {
    const loose = new Set(looseEnds(p));
    return this.pending(p).splice(0).filter(mk => mk.field || mk.els.some(el => loose.has(el)));
  }
  /** The paragraph stays as it is, so every marker it holds is already in place. */
  keepAsIs(p: Element): void { this.pending(p).length = 0; }

  /**
   * Replace the inline content of `p` by `runs`. `own` is the source paragraph whose markers belong here;
   * `last` tells that no later paragraph continues it, so its remaining markers are due now. `template`
   * is the run formatting given to a run without identity (hand-built models only).
   */
  write(p: Element, runs: DocRun[], own: Element | undefined, last: boolean, template?: Element): void {
    for (const c of Array.from(p.children)) if (c.tagName !== 'w:pPr') c.remove();
    const { dom, ix } = this;
    let linkKey = '';
    let linkEl: Element | null = null;
    let openRun = '';
    let runEl: Element | null = null;

    const putInline = (els: Element[], key: string, makeLink: () => Element): void => {
      if (key !== linkKey) {
        linkKey = key;
        linkEl = key ? makeLink() : null;
        if (linkEl) p.appendChild(linkEl);
      }
      for (const el of els) (linkEl ?? p).appendChild(el);
      openRun = '';
    };
    const putInRun = (child: Element, rKey: string, makeRun: () => Element, key: string, makeLink: () => Element): void => {
      if (key !== linkKey || rKey !== openRun || !runEl) {
        const r = makeRun();
        putInline([r], key, makeLink);
        runEl = r;
        openRun = rKey;
      }
      runEl.appendChild(child);
    };
    /** An empty copy of a source run: its attributes and its own formatting. */
    const shell = (r: Element): Element => {
      const s = r.cloneNode(false) as Element;
      const rPr = childEl(r, 'w:rPr');
      if (rPr) s.appendChild(clone(rPr));
      return s;
    };
    const srcKey = (r: Element): string => `r${ix.order(r)}`;
    const hrefKey = (h: Element): string => `h${ix.order(h)}`;
    const shallow = (h: Element) => (): Element => h.cloneNode(false) as Element;

    const flush = (from: Element, before: number): void => {
      const q = this.pending(from);
      while (q.length > 0 && q[0].order < before) putMarker(q.shift() as Marker);
    };
    const putMarker = (mk: Marker): void => {
      for (const el of mk.els) this.written.add(el);
      const inLink = mk.link !== undefined && hrefKey(mk.link) === linkKey;
      const link = inLink && mk.link ? shallow(mk.link) : (): Element => p;
      if (mk.run) { const r = mk.run; putInRun(clone(mk.els[0]), srcKey(r), () => shell(r), inLink ? linkKey : '', link); }
      else putInline(mk.els.map(clone), inLink ? linkKey : '', link);
    };

    /** Where a run belongs: its own source link while the user left the link alone, else a new link. */
    const linkOf = (run: DocRun, source: Element | undefined): [string, () => Element] => {
      const was = run.src ? this.baseRuns.get(run.src)?.linkUrl : undefined;
      if (source && (run.linkUrl || undefined) === was) return [hrefKey(source), shallow(source)];
      const rId = run.linkUrl ? this.links()?.get(run.linkUrl) : undefined;
      if (!rId) return ['', (): Element => p];
      return [`u${run.linkUrl ?? ''}`, (): Element => {
        const hl = dom.createElementNS(W_NS, 'w:hyperlink');
        hl.setAttributeNS(REL_R_NS, 'r:id', rId);
        return hl;
      }];
    };

    /** Put `child` (text, a tab, a break) into a run formatted as `run` says. */
    const put = (run: DocRun, child: Element): void => {
      const from = run.src ? ix.runs.get(run.src) : undefined;
      const [key, makeLink] = linkOf(run, from?.link);
      const unlinked = from?.link !== undefined && key === '';
      const base: Partial<DocRun> = (from && run.src ? this.baseRuns.get(run.src) : undefined) ?? {};
      const fmt = `${FORMAT_KEYS.map(k => String(run[k] || '')).join('|')}${unlinked ? '|unlinked' : ''}`;
      const untouched = from !== undefined && !unlinked && FORMAT_KEYS.every(k => (run[k] || undefined) === (base[k] || undefined));
      const makeRun = (): Element => {
        const r = from ? shell(from.run) : dom.createElementNS(W_NS, 'w:r');
        let rPr = childEl(r, 'w:rPr');
        if (!rPr) {
          rPr = !from && template ? clone(template) : dom.createElementNS(W_NS, 'w:rPr');
          r.insertBefore(rPr, r.firstChild);
        }
        applyFormat(dom, rPr, run, base);
        if (unlinked) childEl(rPr, 'w:rStyle')?.remove(); // the "Hyperlink" character style goes with the link
        if (rPr.children.length === 0) rPr.remove();
        return r;
      };
      putInRun(child, from ? (untouched ? srcKey(from.run) : `${srcKey(from.run)}|${fmt}`) : `new|${fmt}`, makeRun, key, makeLink);
    };

    const putText = (run: DocRun): void => {
      const t = dom.createElementNS(W_NS, 'w:t');
      t.setAttribute('xml:space', 'preserve');
      t.textContent = run.text;
      put(run, t);
    };

    const putAtom = (run: DocRun): void => {
      const info = run.src ? ix.atoms.get(run.src) : undefined;
      if (!info || (this.atomOwner.get(run.src ?? '') !== run && holdsId(info.els))) {
        // Made in the editor, pasted from another document, or a copy of what cannot be there twice: the
        // copy says what the editor shows, as plain text.
        for (const piece of run.text.split(/([\t\n])/)) {
          if (piece === '\t' || piece === '\n') put({ ...run, src: run.fmtSrc }, dom.createElementNS(W_NS, piece === '\t' ? 'w:tab' : 'w:br'));
          else if (piece) putText({ ...run, text: piece, src: run.fmtSrc });
        }
        return;
      }
      const [key, makeLink] = linkOf(run, info.link);
      if (info.run) { const r = info.run; putInRun(clone(info.els[0]), srcKey(r), () => shell(r), key, makeLink); }
      else putInline(info.els.map(clone), key, makeLink);
    };

    // Invisible items go back in front of the first item that followed them. Markers of a paragraph the
    // user joined into this one (it no longer exists in the model) come along with its text.
    const home = (run: DocRun): { para: Element; order: number } | undefined => {
      const a = run.src ? ix.atoms.get(run.src) : undefined;
      if (a) return { para: a.para, order: ix.order(a.els[0]) };
      const r = run.src ? ix.runs.get(run.src) : undefined;
      return r && { para: r.para, order: r.order };
    };
    const homes = runs.map(home);
    const lastOwn = homes.reduce((at, h, i) => (h?.para === own ? i : at), -1);
    const joined = new Set<Element>();
    // New text in place of the first words stays behind what stood before them (the start of a field).
    if (own && runs.length > 0) flush(own, ix.starts.get(own) ?? Infinity);
    runs.forEach((run, i) => {
      const h = homes[i];
      if (h && h.para === own) flush(h.para, h.order);
      else if (h && !this.alive.has(h.para)) {
        if (own && last && i > lastOwn) flush(own, Infinity);
        if (!joined.has(h.para)) {
          for (const q of this.erasedBefore(h.para, joined)) if (joined.has(q)) flush(q, Infinity); else this.takeLeft(q).forEach(putMarker);
          joined.add(h.para);
        }
        flush(h.para, h.order);
      }
      if (run.atom) putAtom(run); else if (run.text) putText(run);
    });
    if (own && last) flush(own, Infinity);
    for (const q of joined) flush(q, Infinity);
  }
}

/** The ends of ranges in `p` whose other end is elsewhere (a comment or bookmark over several paragraphs). */
export function looseEnds(p: Element): Element[] {
  return withoutPartner(Array.from(p.children).filter(c => isRangeEnd(c.tagName)));
}
function withoutPartner(ends: Element[]): Element[] {
  return ends.filter(c => {
    const other = c.tagName.endsWith('Start') ? c.tagName.replace(/Start$/, 'End') : c.tagName.replace(/End$/, 'Start');
    return !ends.some(o => o.tagName === other && o.getAttribute('w:id') === c.getAttribute('w:id'));
  });
}
/** The range ends, anywhere in `el`, that the rest of the document needs: one whose other end is elsewhere,
 * and both ends of a bookmark that a link or a field outside `el` points at. */
export function neededEnds(el: Element): Element[] {
  const ends = Array.from(el.getElementsByTagName('*')).filter(c => isRangeEnd(c.tagName));
  const loose = new Set(withoutPartner(ends));
  const outside = (tag: string): Element[] => Array.from(el.ownerDocument.getElementsByTagName(tag)).filter(x => !el.contains(x));
  const pointedAt = (name: string): boolean => {
    const names = (code: string | null): boolean => (code ?? '').split(/[\s"]+/).includes(name);
    return outside('w:hyperlink').some(x => x.getAttribute('w:anchor') === name)
      || outside('w:instrText').some(x => names(x.textContent)) || outside('w:fldSimple').some(x => names(x.getAttribute('w:instr')));
  };
  const targets = new Set(ends.filter(c => c.tagName === 'w:bookmarkStart' && pointedAt(c.getAttribute('w:name') ?? '')).map(c => c.getAttribute('w:id')));
  return ends.filter(c => loose.has(c) || (c.tagName.startsWith('w:bookmark') && targets.has(c.getAttribute('w:id'))));
}

/** The parts, in `el`, of complex fields that do not both begin and end in it. */
export function brokenFieldParts(el: Element): Element[] {
  const broken: Element[] = [];
  const open: Element[][] = [];
  for (const c of Array.from(el.getElementsByTagName('*')).filter(x => FIELD_PARTS.has(x.tagName))) {
    const type = c.getAttribute('w:fldCharType');
    if (type === 'begin') open.push([c]);
    else (open[open.length - 1] ?? broken).push(c);
    if (type === 'end') open.pop();
  }
  return [...broken, ...open.flat()];
}

/** Which occurrence of each atom may write it: the one still in its source paragraph, else the first.
 * Also notes in `kept` which source paragraphs the runs came from. */
export function ownAtoms(ix: SourceIndex, runs: DocRun[], para: Element | undefined, owners: Map<string, DocRun>, kept: Set<Element>): void {
  for (const r of runs) {
    const from = (ix.atoms.get(r.src ?? '') ?? ix.runs.get(r.src ?? ''))?.para;
    if (from) kept.add(from);
    if (!r.atom || !r.src) continue;
    if (!owners.has(r.src) || (para && ix.atoms.get(r.src)?.para === para)) owners.set(r.src, r);
  }
}
