import { PDFElement, type ElementJSON } from './annotationElement';
import { baseDirection } from '../utils/bidi';
import { t } from '../utils/i18n';
import { LIST_GUTTER_EM, listMarker, type ListType } from '../utils/listMarkers';

export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type TextDirection = 'auto' | 'rtl' | 'ltr';

/** Resolve a text element's effective direction: 'auto' → first-strong of its content. */
export function resolveDirection(direction: TextDirection, text: string): 'rtl' | 'ltr' {
  if (direction !== 'auto') return direction;
  // No letter yet (a new box, a date, a phone number): nothing in the text decides, so the interface's language does.
  // `baseDirection` answers rtl for those, which put the caret of every new box on the right and drew "+33 6" as "6 33+".
  if (!/\p{L}/u.test(text)) return document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
  return baseDirection(text);
}

export interface TextOptions {
  width?: number;
  height?: number;
  fontSize?: number;
  color?: string;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  align?: TextAlign;
  multiline?: boolean;
  backgroundColor?: string;
  lineHeight?: number;
  opacity?: number;
  strokeWidth?: number;
  charSpacing?: number;
  horizontalScale?: number;
  baselineShift?: 'super' | 'sub';
  direction?: TextDirection;
  list?: ListType;
  linkUrl?: string;
}

export class TextElement extends PDFElement {
  text = '';
  fontSize: number;
  color: string;
  fontFamily: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  align: TextAlign;
  multiline: boolean;
  backgroundColor?: string;
  lineHeight?: number;
  opacity?: number;
  strokeWidth?: number;
  charSpacing?: number;
  horizontalScale?: number;
  baselineShift?: 'super' | 'sub';
  direction: TextDirection;
  list?: ListType;
  linkUrl?: string;

  constructor(x: number, y: number, pageId: string, options: TextOptions = {}) {
    super('text', x, y, options.width ?? 200, options.height ?? 30, pageId);
    this.fontSize = options.fontSize ?? 14;
    this.color = options.color ?? '#000000';
    this.fontFamily = options.fontFamily ?? 'Arial';
    this.bold = options.bold ?? false;
    this.italic = options.italic ?? false;
    this.underline = options.underline ?? false;
    this.strikethrough = options.strikethrough ?? false;
    this.align = options.align ?? 'left';
    this.multiline = options.multiline ?? true;
    this.backgroundColor = options.backgroundColor;
    this.lineHeight = options.lineHeight;
    this.opacity = options.opacity;
    this.strokeWidth = options.strokeWidth;
    this.charSpacing = options.charSpacing;
    this.horizontalScale = options.horizontalScale;
    this.baselineShift = options.baselineShift;
    this.direction = options.direction ?? 'auto';
    this.list = options.list;
    this.linkUrl = options.linkUrl;
  }

  render(_container: HTMLElement, canvasOffset: { left: number; top: number }, scale = 1): HTMLDivElement {
    const div = document.createElement('div');
    div.className = 'pdf-element text-element';
    div.dataset.id = String(this.id);
    this.applyStyles(div, canvasOffset, scale);

    const input = this.multiline
      ? document.createElement('textarea')
      : document.createElement('input');
    if (!this.multiline) (input as HTMLInputElement).type = 'text';
    input.value = this.text;
    input.setAttribute('aria-label', t('element.aria.type.text'));
    this._applyInputFormatting(input, scale);

    // List markers: a copy of the box over the input (left, or right for RTL text — where the export draws them), kept
    // out of `this.text` (no fragile prefix-and-strip that could eat user content). The input is padded to make room.
    const gutter = this.list ? this._buildListGutter(scale) : null;
    if (gutter) {
      this._padForMarkers(input);
      input.addEventListener('scroll', () => { gutter.scrollTop = input.scrollTop; });
    }
    // `this.text` is NOT written here: the layer's input handler owns that write, because it must read the text as it
    // was before the edit to record the undo step (UndoRedoController.handleTextInput).
    if (gutter) input.addEventListener('input', () => this._fillListGutter(gutter, input.value));

    div.appendChild(input);
    if (gutter) div.appendChild(gutter);

    // Link affordance (Feature 3): mark the box as a hyperlink with a 🔗 badge + tooltip.
    // The text is not auto-restyled — the user controls colour/underline via the toolbar.
    if (this.linkUrl) {
      div.classList.add('text-element--linked');
      div.title = this.linkUrl;
      const badge = document.createElement('span');
      badge.className = 'text-link-badge';
      badge.textContent = '🔗';
      badge.style.pointerEvents = 'none';
      div.appendChild(badge);
    }
    div.appendChild(this.createRotationHandle());
    div.appendChild(this.createControls());
    div.appendChild(this.createResizeHandle());
    return div;
  }

  /** Room for the markers at the box's start edge, on the page's scale: the box's own width scaling is taken out. */
  private _padForMarkers(el: HTMLElement): void {
    const pad = this.list ? LIST_GUTTER_EM[this.list] * 100 / (this.horizontalScale ?? 100) + 'em' : '';
    if (el.dir === 'rtl') el.style.paddingRight = pad;
    else el.style.paddingLeft = pad;
  }

  /** Create the list-marker gutter element, formatted as the input is, then fill it. */
  private _buildListGutter(scale: number): HTMLDivElement {
    const gutter = document.createElement('div');
    gutter.className = 'text-list-gutter';
    // The direction shows an ordered marker as the export (UAX#9) and a dir=rtl browser do — `1.` reads `.1`, the dot
    // towards the text.
    this._applyInputFormatting(gutter, scale);
    this._fillListGutter(gutter, this.text);
    return gutter;
  }

  /** (Re)build the lines of the gutter for `text`: each one's marker, and the line itself to wrap as the input does. */
  private _fillListGutter(gutter: HTMLDivElement, text: string): void {
    const kind = this.list;
    if (!kind) { gutter.textContent = ''; return; }
    let ord = 0;
    gutter.replaceChildren(...text.split('\n').map((line) => {
      const row = document.createElement('div');
      row.dir = gutter.dir;
      this._padForMarkers(row);
      if (!line) {
        row.append(document.createElement('br')); // keeps the height of a line
        return row;
      }
      const marker = document.createElement('span');
      marker.textContent = listMarker(kind, ++ord).trimEnd();
      // 0.3em keeps the marker off the glyphs.
      marker.style.width = `calc(${gutter.dir === 'rtl' ? row.style.paddingRight : row.style.paddingLeft} - 0.3em)`;
      const copy = document.createElement('i');
      copy.textContent = line;
      row.append(marker, copy);
      return row;
    }));
  }

  _applyInputFormatting(input: HTMLElement, scale = 1): void {
    input.style.fontSize = (this.fontSize * scale) + 'px';
    input.style.color = this.color;
    input.style.fontFamily = this.fontFamily;
    input.style.fontWeight = this.bold ? 'bold' : 'normal';
    input.style.fontStyle = this.italic ? 'italic' : 'normal';
    const deco = [this.underline ? 'underline' : '', this.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ');
    input.style.textDecoration = deco || 'none';
    input.style.textAlign = this.align;
    input.dir = resolveDirection(this.direction, this.text);
    input.style.lineHeight = this.lineHeight !== undefined ? String(this.lineHeight) : '';
    // Slice 2 previews — outline uses the element's own fill color (palette-chosen)
    const strokeW = this.strokeWidth ?? 0;
    if (strokeW > 0) {
      input.style.setProperty('-webkit-text-stroke', `${strokeW * scale}px ${this.color}`);
    } else {
      input.style.removeProperty('-webkit-text-stroke');
    }
    const charSp = this.charSpacing ?? 0;
    input.style.letterSpacing = charSp !== 0 ? `${charSp * scale}px` : '';
    const hScale = this.horizontalScale ?? 100;
    // Laid out at the width that scales to the box's, so the rows break and align in the box as the export's do.
    input.style.width = hScale !== 100 ? `${10000 / hScale}%` : '';
    input.style.transformOrigin = hScale !== 100 ? 'left' : '';
    input.style.transform = hScale !== 100 ? `scaleX(${hScale / 100})` : '';
    if (this.baselineShift) {
      input.style.fontSize = (this.fontSize * 0.65 * scale) + 'px';
      input.style.verticalAlign = this.baselineShift === 'super' ? 'super' : 'sub';
    }
  }

  applyStyles(div: HTMLDivElement, canvasOffset: { left: number; top: number }, scale = 1): void {
    div.style.left = (canvasOffset.left + this.x * scale) + 'px';
    div.style.top = (canvasOffset.top + this.y * scale) + 'px';
    div.style.width = (this.width * scale) + 'px';
    div.style.height = (this.height * scale) + 'px';
    div.style.zIndex = '16';
    if (this.opacity !== undefined) div.style.opacity = String(this.opacity);
    if (this.backgroundColor) {
      const hex = this.backgroundColor.replace(/^#/, '');
      const ch = (s: string) => { const v = parseInt(s, 16); return Number.isNaN(v) ? 0 : v; };
      const r = ch(hex.substring(0, 2)), g = ch(hex.substring(2, 4)), b = ch(hex.substring(4, 6));
      div.style.background = `rgba(${r},${g},${b},1)`;
    }
  }

  override toJSON(): ElementJSON {
    return { ...super.toJSON(), text: this.text, fontSize: this.fontSize, color: this.color,
      fontFamily: this.fontFamily, bold: this.bold, italic: this.italic,
      underline: this.underline, strikethrough: this.strikethrough, align: this.align,
      multiline: this.multiline,
      ...(this.backgroundColor !== undefined ? { backgroundColor: this.backgroundColor } : {}),
      ...(this.lineHeight !== undefined ? { lineHeight: this.lineHeight } : {}),
      ...(this.opacity !== undefined ? { opacity: this.opacity } : {}),
      ...(this.strokeWidth !== undefined ? { strokeWidth: this.strokeWidth } : {}),
      ...(this.charSpacing !== undefined ? { charSpacing: this.charSpacing } : {}),
      ...(this.horizontalScale !== undefined ? { horizontalScale: this.horizontalScale } : {}),
      ...(this.baselineShift !== undefined ? { baselineShift: this.baselineShift } : {}),
      ...(this.direction !== 'auto' ? { direction: this.direction } : {}),
      ...(this.list ? { list: this.list } : {}),
      ...(this.linkUrl ? { linkUrl: this.linkUrl } : {}) };
  }
}
