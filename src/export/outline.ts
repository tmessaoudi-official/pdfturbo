/**
 * The bookmarks and page labels of the source PDFs, for the pages an export keeps (export-11, ruled 2026-12-22).
 *
 * A PDF names both in its catalog, which `copyPages` never copies, so every download lost them. They are REBUILT here from
 * what they say — a title, a place on a page, a web address — and no source object is ever copied: a bookmark's
 * dictionary reaches its siblings, their pages and the structure tree, which is how a removed page came back once (SEC-1).
 */
import type { PDFDict, PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';
import { sanitizeLinkUrl, toPdfUri } from '../utils/linkUrl';

type Lib = typeof import('@cantoo/pdf-lib');

/** One page of the export: where it came from (absent for a blank page) and its object in the export. */
export interface OutputPage { source?: PDFDocument; index: number; ref: PDFRef; /** Drawn anew as a picture: a place on the old page means nothing on it. */ redrawn?: boolean }

interface Item { title: string; closed: boolean; flags?: number; color?: number[]; page?: number; /** It names a place, and which page that is on cannot be read. */ lost: boolean; view: PDFObject[]; url?: string; kids: Item[] }

/** More than any real document holds; a damaged file can chain them without end. */
const MAX_ITEMS = 50_000, MAX_DEPTH = 64;

/** Reads one source's catalog. Every lookup is by type: a source can hold anything under any key. */
class Reader {
  private readonly _pages: Map<PDFRef, number>;
  private _names?: Map<string, PDFObject>;
  constructor(private readonly _lib: Lib, private readonly _doc: PDFDocument) {
    this._pages = new Map(_doc.getPages().map((p, i) => [p.ref, i]));
  }

  private _look(o: PDFObject | undefined): PDFObject | undefined { return o && this._doc.context.lookup(o); }
  private _dict(o: PDFObject | undefined): PDFDict | undefined {
    const v = this._look(o);
    return v instanceof this._lib.PDFDict ? v : undefined;
  }
  private _get(d: PDFDict, key: string): PDFObject | undefined { return this._look(d.get(this._lib.PDFName.of(key))); }
  private _num(o: PDFObject | undefined): number | undefined {
    const v = this._look(o);
    return v instanceof this._lib.PDFNumber ? v.asNumber() : undefined;
  }
  private _text(o: PDFObject | undefined): string | undefined {
    const v = this._look(o);
    return v instanceof this._lib.PDFString || v instanceof this._lib.PDFHexString ? v.decodeText() : undefined;
  }
  private _list(o: PDFObject | undefined): PDFObject[] {
    const v = this._look(o);
    return v instanceof this._lib.PDFArray ? v.asArray() : [];
  }

  /** The pairs of a name or number tree: `[key, value, key, value, …]` of every leaf, in order. */
  private _leaves(root: PDFDict | undefined, key: 'Names' | 'Nums'): PDFObject[] {
    const out: PDFObject[] = [], seen = new Set<PDFDict>();
    const walk = (node: PDFDict | undefined, depth = 0): void => {
      if (!node || seen.has(node) || depth > MAX_DEPTH) return;
      seen.add(node);
      for (const o of this._list(this._get(node, key))) out.push(o);
      for (const kid of this._list(this._get(node, 'Kids'))) walk(this._dict(kid), depth + 1);
    };
    walk(root);
    return out;
  }

  /** The destination a name stands for: in the catalog's `/Dests`, or in its `/Names` tree for a string. */
  private _named(o: PDFObject): PDFObject | undefined {
    const { PDFName, PDFString, PDFHexString } = this._lib;
    const cat = this._doc.catalog;
    if (o instanceof PDFName) {
      const dests = this._get(cat, 'Dests');
      return dests instanceof this._lib.PDFDict ? this._look(dests.get(o)) : undefined;
    }
    if (!(o instanceof PDFString || o instanceof PDFHexString)) return undefined;
    const id = (s: { asBytes(): Uint8Array }): string => Array.from(s.asBytes(), b => String.fromCharCode(b)).join('');
    if (!this._names) {
      this._names = new Map();
      const names = this._dict(this._get(cat, 'Names'));
      const pairs = names ? this._leaves(this._dict(this._get(names, 'Dests')), 'Names') : [];
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const k = this._look(pairs[i]);
        if (k instanceof PDFString || k instanceof PDFHexString) this._names.set(id(k), pairs[i + 1]);
      }
    }
    return this._look(this._names.get(id(o)));
  }

  /** The page a destination names and how it is shown there; only numbers, names and null are taken from the source. */
  private _place(dest: PDFObject | undefined): { page?: number; view: PDFObject[] } {
    let at = this._look(dest);
    if (at && !(at instanceof this._lib.PDFArray)) at = this._named(at);
    if (at instanceof this._lib.PDFDict) at = this._get(at, 'D');
    if (!(at instanceof this._lib.PDFArray) || !at.size()) return { view: [] };
    const [target, ...rest] = at.asArray();
    // Against the spec for a local page, but written: the page's number instead of its object.
    const page = target instanceof this._lib.PDFRef ? this._pages.get(target) : this._num(target);
    const view = rest.map((o): PDFObject => {
      const v = this._look(o);
      return v instanceof this._lib.PDFNumber || v instanceof this._lib.PDFName ? v : this._lib.PDFNull;
    });
    return { page: page !== undefined && page >= 0 && page < this._pages.size ? page : undefined, view };
  }

  bookmarks(): Item[] {
    const seen = new Set<PDFDict>();
    const level = (first: PDFObject | undefined, depth: number): Item[] => {
      const items: Item[] = [];
      for (let d = this._dict(first); d && !seen.has(d) && seen.size < MAX_ITEMS; d = this._dict(this._get(d, 'Next'))) {
        seen.add(d);
        const action = this._dict(this._get(d, 'A'));
        const kind = action && this._get(action, 'S');
        const isKind = (name: string): boolean => kind === this._lib.PDFName.of(name);
        const color = this._list(this._get(d, 'C')).map(o => this._num(o) ?? 0);
        const dest = this._get(d, 'Dest') ?? (action && isKind('GoTo') ? this._get(action, 'D') : undefined);
        const place = this._place(dest);
        items.push({
          title: this._text(this._get(d, 'Title')) ?? '',
          closed: (this._num(this._get(d, 'Count')) ?? 0) < 0,
          flags: this._num(this._get(d, 'F')),
          color: color.length === 3 ? color : undefined,
          ...place,
          lost: dest !== undefined && place.page === undefined,
          url: action && isKind('URI') ? sanitizeLinkUrl(this._text(this._get(action, 'URI')) ?? '') ?? undefined : undefined,
          kids: depth < MAX_DEPTH ? level(this._get(d, 'First'), depth + 1) : [],
        });
      }
      return items;
    };
    const root = this._dict(this._get(this._doc.catalog, 'Outlines'));
    return root ? level(this._get(root, 'First'), 0) : [];
  }

  /** Each page's label, or undefined when the document has none. */
  labels(): Label[] | undefined {
    const tree = this._dict(this._get(this._doc.catalog, 'PageLabels'));
    const pairs = this._leaves(tree, 'Nums');
    const starts: Array<[number, Label]> = [];
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const at = this._num(pairs[i]), d = this._dict(pairs[i + 1]);
      if (at === undefined || !d) continue;
      const s = this._get(d, 'S');
      const style = s instanceof this._lib.PDFName ? s.asString().slice(1) : '';
      starts.push([at, { style: /^[DRrAa]$/.test(style) ? style : '', prefix: this._text(this._get(d, 'P')) ?? '', number: this._num(this._get(d, 'St')) ?? 1 }]);
    }
    if (!starts.length) return undefined;
    starts.sort((a, b) => a[0] - b[0]);
    return Array.from({ length: this._pages.size }, (_, i) => {
      const from = starts.findLast(([at]) => at <= i);
      return from ? { ...from[1], number: from[1].number + i - from[0] } : { style: 'D', prefix: '', number: i + 1 };
    });
  }
}

interface Label { style: string; prefix: string; number: number }

/** True when a source has bookmarks or page labels, so leaving them out is worth a word. */
export async function hasOutline(sources: Iterable<PDFDocument>): Promise<boolean> {
  const lib = await import('@cantoo/pdf-lib');
  return [...sources].some(doc => {
    const r = new Reader(lib, doc);
    return r.bookmarks().length > 0 || r.labels() !== undefined;
  });
}

/**
 * Write the bookmarks and page labels of `pages`' sources into `dest`. A bookmark to a page left out goes, title and all
 * (one whose page cannot be read too, when any was left out), and what is under it moves up; one that leads to no page stays while something under it does, or when its document is
 * exported whole. Sources follow each other in the order of their first page. Nothing is written when there is nothing.
 */
export async function carryOutline(dest: PDFDocument, pages: OutputPage[]): Promise<void> {
  const lib = await import('@cantoo/pdf-lib');
  const readers = new Map<PDFDocument, { reader: Reader; at: Map<number, OutputPage> }>();
  for (const p of pages) {
    if (!p.source) continue;
    let r = readers.get(p.source);
    if (!r) readers.set(p.source, r = { reader: new Reader(lib, p.source), at: new Map() });
    r.at.set(p.index, p); // a page exported twice is one object, listed twice
  }
  const items: Array<Kept> = [];
  for (const [source, { reader, at }] of readers) items.push(...keep(reader.bookmarks(), at, at.size === source.getPageCount()));
  if (items.length) dest.catalog.set(lib.PDFName.of('Outlines'), writeItems(lib, dest, items));
  writeLabels(lib, dest, pages, new Map([...readers].map(([s, { reader }]) => [s, reader.labels()])));
}

type Kept = Omit<Item, 'page' | 'lost' | 'kids'> & { target?: OutputPage; kids: Kept[] };

function keep(items: Item[], at: Map<number, OutputPage>, whole: boolean): Kept[] {
  return items.flatMap(({ page, lost, kids, ...item }) => {
    const below = keep(kids, at, whole);
    const target = page === undefined ? undefined : at.get(page);
    if ((page !== undefined && !target) || (lost && !whole)) return below;
    return target || below.length || whole ? [{ ...item, target, kids: below }] : [];
  });
}

/** Every dictionary holding a string is its own object: Lock PDF encrypts no string of one written inside another. */
function writeItems(lib: Lib, dest: PDFDocument, roots: Kept[]): PDFRef {
  const { PDFName, PDFHexString } = lib;
  const ctx = dest.context;
  /** Writes one level under `parent`; returns its ends and how many items show with their parents open. */
  const level = (items: Kept[], parent: PDFRef): { First: PDFRef; Last: PDFRef; shown: number } => {
    const refs = items.map(() => ctx.nextRef());
    let shown = items.length;
    items.forEach((item, i) => {
      const d = ctx.obj({ Title: PDFHexString.fromText(item.title), Parent: parent });
      if (i) d.set(PDFName.of('Prev'), refs[i - 1]);
      if (i + 1 < refs.length) d.set(PDFName.of('Next'), refs[i + 1]);
      if (item.target) {
        const view = item.target.redrawn ? [PDFName.of('XYZ'), lib.PDFNull, lib.PDFNull, lib.PDFNull] : item.view;
        d.set(PDFName.of('Dest'), ctx.obj([item.target.ref, ...(view.length ? view : [PDFName.of('Fit')])]));
      }
      if (!item.target && item.url) d.set(PDFName.of('A'), ctx.register(ctx.obj({ S: 'URI', URI: lib.PDFString.of(toPdfUri(item.url)) })));
      if (item.flags) d.set(PDFName.of('F'), ctx.obj(item.flags));
      if (item.color) d.set(PDFName.of('C'), ctx.obj(item.color));
      if (item.kids.length) {
        const kids = level(item.kids, refs[i]);
        d.set(PDFName.of('First'), kids.First);
        d.set(PDFName.of('Last'), kids.Last);
        d.set(PDFName.of('Count'), ctx.obj(item.closed ? -kids.shown : kids.shown));
        if (!item.closed) shown += kids.shown;
      }
      ctx.assign(refs[i], d);
    });
    return { First: refs[0], Last: refs[refs.length - 1], shown };
  };
  const root = ctx.nextRef();
  const { First, Last, shown } = level(roots, root);
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First, Last, Count: shown }));
  return root;
}

function writeLabels(lib: Lib, dest: PDFDocument, pages: OutputPage[], labels: Map<PDFDocument, Label[] | undefined>): void {
  if (![...labels.values()].some(Boolean)) return;
  const nums: Array<number | PDFRef> = [];
  let last: Label | undefined;
  pages.forEach((p, i) => {
    // A page of a document without labels, or a blank one: its place in the export, as a reader would show it.
    const l = (p.source && labels.get(p.source)?.[p.index]) ?? { style: 'D', prefix: '', number: i + 1 };
    if (!last || last.style !== l.style || last.prefix !== l.prefix || last.number + 1 !== l.number) {
      nums.push(i, dest.context.register(dest.context.obj({
        ...(l.style ? { S: l.style } : {}),
        ...(l.prefix ? { P: lib.PDFHexString.fromText(l.prefix) } : {}),
        ...(l.style && l.number !== 1 ? { St: l.number } : {}),
      })));
    }
    last = l;
  });
  dest.catalog.set(lib.PDFName.of('PageLabels'), dest.context.obj({ Nums: nums }));
}
