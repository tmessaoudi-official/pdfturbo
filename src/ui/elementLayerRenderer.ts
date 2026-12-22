import type { PDFElement, ElementType } from '../elements/annotationElement';
import type { DocumentModel } from '../core/documentModel';
import type { InkLayer } from '../infra/inkLayer';
import type { AppDOMRefs } from '../contracts/appDomRefs';
import type { ToolMode } from '../types/tools';
import type { CodeElement } from '../elements/codeElement';
import type { TextElement } from '../elements/textElement';
import type { CommentElement } from '../elements/commentElement';
import { t } from '../utils/i18n';
import { matchPageCanvas } from '../utils/pageCanvas';

// Maps each annotation element type to the ARIA role that best conveys its
// nature to assistive tech. Images use 'img'; everything else is a 'group'
// (a focusable, labelled composite the user can act on).
const _ELEMENT_ROLE: Record<ElementType, string> = {
  text: 'group',
  signature: 'img',
  shape: 'img',
  image: 'img',
  highlight: 'group',
  comment: 'group',
  redaction: 'group',
  code: 'img',
};

export interface IElementLayerContext {
  readonly elements: PDFElement[];
  readonly documentModel: DocumentModel;
  readonly ui: AppDOMRefs;
  readonly inkLayer: InkLayer;
  readonly inkCanvas: HTMLCanvasElement;
  readonly zoomScale: number;
  readonly mode: ToolMode;
  readonly selectedElement: PDFElement | null;
  // Callbacks — keep business logic in the app, renderer just wires DOM
  handleElementPointerDown(e: PointerEvent, el: PDFElement, div: HTMLDivElement): void;
  handleElementClick(el: PDFElement): void;
  handleCodeElementEdit(el: CodeElement): void;
  handleTextInput(el: TextElement | CommentElement, input: HTMLInputElement | HTMLTextAreaElement): void;
}

export class ElementLayerRenderer {
  constructor(private readonly _ctx: IElementLayerContext) {}

  rebuildElementLayer(): void {
    // The focus stays on the item it was on: every arrow key redraws this layer.
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && active.matches('.pdf-element') ? active.dataset.elementId : undefined;
    this._ctx.ui.container.querySelectorAll('.pdf-element').forEach(el => el.remove());
    const currentPageId = this._ctx.documentModel.currentPage?.id;
    if (!currentPageId) return;
    this._ctx.elements
      .filter(el => el.pageId === currentPageId)
      .forEach(element => {
        this._ctx.ui.container.appendChild(this._renderOne(element));
      });
    if (focused) this.focusElement(Number(focused));
  }

  /** Put the keyboard focus on an item, not in its text. */
  focusElement(id: number): void {
    this._ctx.ui.container.querySelector<HTMLElement>(`.pdf-element[data-element-id="${id}"]`)?.focus({ preventScroll: true });
  }

  /**
   * Re-render ONLY one element's DOM node in place — used during an active
   * drag/resize/rotate so we don't tear down and rebuild the entire element
   * layer on every pointermove (the O(n) DOM churn that lagged on mobile AND
   * released the dragged node's pointer capture, see InteractionHandler). The
   * fresh node is inserted at the SAME position as the old one (so stacking
   * order is stable mid-gesture) and the old node is removed. Returns the new
   * node, or null when the element currently has no node on this page.
   */
  rerenderElement(element: PDFElement): HTMLDivElement | null {
    const old = this._ctx.ui.container.querySelector(
      `.pdf-element[data-element-id="${element.id}"]`,
    ) as HTMLElement | null;
    if (!old) return null;
    const fresh = this._renderOne(element);
    old.replaceWith(fresh);
    return fresh;
  }

  /** Build the fully-wired DOM node for one element (shared by rebuild + rerender). */
  private _renderOne(element: PDFElement): HTMLDivElement {
    const canvasOffset = {
      left: this._ctx.ui.canvas.offsetLeft,
      top:  this._ctx.ui.canvas.offsetTop,
    };
    const interactable = this._ctx.mode === 'select';
    const div = element.render(this._ctx.ui.container, canvasOffset, this._ctx.zoomScale);
    div.dataset.elementId = String(element.id);
    this._applyA11y(div, element);
    div.style.pointerEvents = interactable ? 'auto' : 'none';
    if (element.rotation) {
      div.style.transform = `rotate(${element.rotation}deg)`;
      div.style.transformOrigin = 'center center';
    }
    if (this._ctx.selectedElement?.id === element.id) div.classList.add('selected');
    div.addEventListener('click', e => { e.stopPropagation(); this._ctx.handleElementClick(element); });
    div.addEventListener('pointerdown', e => { this._ctx.handleElementPointerDown(e, element, div); });
    if (element.type === 'code') {
      div.addEventListener('code-element-edit', e => {
        const id = (e as CustomEvent<{ id: number }>).detail.id;
        const el = this._ctx.elements.find(x => x.id === id) as CodeElement | undefined;
        if (el) this._ctx.handleCodeElementEdit(el);
      });
    }
    if (element.type === 'text' || element.type === 'comment') {
      const input = div.querySelector('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
      if (input) {
        const isSelected = this._ctx.selectedElement?.id === element.id;
        if (!isSelected) (input as HTMLElement).style.pointerEvents = 'none';
        input.addEventListener('input', () => {
          this._ctx.handleTextInput(element as TextElement | CommentElement, input);
        });
      }
    }
    return div;
  }

  /**
   * Expose a placed annotation element to assistive tech (WCAG 2.1.1, 4.1.2):
   * a role appropriate to its type, keyboard focusability, and a translated
   * accessible name. The label text content (if any) is passed as a plain
   * string via setAttribute, never injected as HTML, so it is read as typed.
   */
  private _applyA11y(div: HTMLDivElement, element: PDFElement): void {
    div.setAttribute('role', _ELEMENT_ROLE[element.type] ?? 'group');
    div.setAttribute('tabindex', '0');
    const content = this._a11yContent(element);
    const label = content
      ? t('element.aria.labelWithContent', { type: t(`element.aria.type.${element.type}`), content })
      : t('element.aria.label', { type: t(`element.aria.type.${element.type}`) });
    div.setAttribute('aria-label', label);
  }

  /** Best-effort short text content for the accessible name (plain string). */
  private _a11yContent(element: PDFElement): string {
    const raw = (element as unknown as { text?: unknown }).text;
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return trimmed.length > 60 ? trimmed.slice(0, 60) + '…' : trimmed;
  }

  renderInkLayer(): void {
    const canvas = this._ctx.ui.canvas;
    const ic = this._ctx.inkCanvas;
    ic.style.left   = canvas.offsetLeft + 'px';
    ic.style.top    = canvas.offsetTop  + 'px';
    matchPageCanvas(ic, canvas);
    const pageId = this._ctx.documentModel.currentPage?.id ?? '';
    this._ctx.inkLayer.renderToCanvas(pageId, ic, this._ctx.zoomScale);
  }

  renderInkLayerWithLive(points: Array<{ x: number; y: number }>, type: 'ink' | 'erase'): void {
    this.renderInkLayer();
    if (points.length < 2) return;
    const ctx = this._ctx.inkCanvas.getContext('2d');
    if (!ctx) return;
    const sw = parseInt(this._ctx.ui.shapeWidth.value, 10) || 3;
    ctx.save();
    ctx.beginPath();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = (type === 'erase' ? Math.max(12, sw * 4) : sw) * this._ctx.zoomScale;
    if (type === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = this._ctx.ui.colorInput.value;
    }
    ctx.moveTo(points[0].x * this._ctx.zoomScale, points[0].y * this._ctx.zoomScale);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x * this._ctx.zoomScale, points[i].y * this._ctx.zoomScale);
    }
    ctx.stroke();
    ctx.restore();
  }
}
