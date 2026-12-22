import type { DecodedSignature, SignatureInput, SignaturePoint } from './signatureStrokes';

export interface SignaturePadOptions {
  lineWidth?: number;
  color?: string;
  /** Draw a dot for a tap (a stroke with no movement). Only the phone pad sets it: a tap there is encoded and
   *  replayed as a dot, so it must be visible while drawing. The ✍ modal pad leaves it off and a tap draws nothing. */
  dotOnTap?: boolean;
}

/** A recorded stroke with the ink it is shown in. */
interface InkedStroke { points: SignaturePoint[]; color: string; width: number }

/**
 * The drawn-signature canvas. Besides painting, it records every stroke as the points it handed to moveTo/lineTo
 * (canvas drawing coordinates), so the phone pad can encode the signature (PTSIG, signatureStrokes.ts) and the PC can
 * replay a decoded one. A stroke belongs to ONE pointer: while it draws, other pointers (a second finger, a palm) are
 * ignored, so they can neither bend nor end it.
 */
export class SignaturePad {
  canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private isDrawing = false;
  lineWidth: number;
  color: string;
  private readonly _dotOnTap: boolean;
  private _strokes: InkedStroke[] = [];
  private _current: InkedStroke | null = null;
  private _pointerId: number | null = null;
  /** The drawing size in CSS px once `setSize` ran; until then the buffer size (the ✍ modal pad never calls it). */
  private _size: { width: number; height: number } | null = null;
  /** The imported image on show (row 11 PC half): repainted by `setSize` and `repaint`, forgotten by `_wipe`. */
  private _image: (CanvasImageSource & { width: number; height: number }) | null = null;
  private _inkFollows = false;
  /**
   * Runs when the pad stops showing a scan (`clear`, `drawImage`). The ✍ modal resets the pad's ink from its boxes
   * there: a replayed width comes from an untrusted QR and may be wider than any box value (7b, 3C round 3 #3).
   */
  onFollowEnd: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, options: SignaturePadOptions = {}) {
    this.canvas  = canvas;
    this.ctx     = canvas.getContext('2d') as CanvasRenderingContext2D;
    this.lineWidth = options.lineWidth ?? 2;
    this.color     = options.color     ?? '#000000';
    this._dotOnTap = options.dotOnTap ?? false;
    this._setupEvents();
  }

  private _setupEvents(): void {
    this.canvas.addEventListener('pointerdown',   (e) => this._startDrawing(e));
    this.canvas.addEventListener('pointermove',   (e) => this._draw(e));
    this.canvas.addEventListener('pointerup',     (e) => this._stopDrawing(e));
    this.canvas.addEventListener('pointercancel', (e) => this._stopDrawing(e));
    this.canvas.addEventListener('pointerleave',  (e) => this._stopDrawing(e));
    // Defensive: a canvas hidden mid-stroke (the modal closed) may release the capture with its pointerup landing
    // elsewhere, leaving the pad "drawing" for a pointer that is gone. The milestone panel's reviewer (round 1,
    // 2026-11-11) saw Chrome 157 still deliver that pointerup to the canvas; the listener is harmless and stays.
    this.canvas.addEventListener('lostpointercapture', (e) => this._stopDrawing(e));
  }

  /**
   * The pointer in drawing coordinates. The box on screen can differ from the drawing size (the canvas border; a phone
   * turned before the pad is re-fitted), so the offset is scaled. A canvas with no layout (jsdom) has nothing to scale by.
   */
  private _point(e: PointerEvent): SignaturePoint {
    const rect = this.canvas.getBoundingClientRect();
    const { clientWidth, clientHeight, clientLeft, clientTop } = this.canvas;
    const { width, height } = this._logical();
    return {
      x: (e.clientX - rect.left - clientLeft) * (clientWidth ? width / clientWidth : 1),
      y: (e.clientY - rect.top - clientTop) * (clientHeight ? height / clientHeight : 1),
    };
  }

  private _startDrawing(e: PointerEvent): void {
    if (this.isDrawing) return; // another pointer already owns the stroke
    if (e.pointerType === 'mouse' && e.buttons !== 1) return;
    this.isDrawing = true;
    this._pointerId = e.pointerId;
    this.canvas.setPointerCapture(e.pointerId);
    const { x, y } = this._point(e);
    if (this._dotOnTap) this._dot(x, y, this.lineWidth, this.color);
    this.ctx.beginPath();
    this.ctx.moveTo(x, y);
    this._current = { points: [{ x, y }], color: this.color, width: this.lineWidth };
    this._strokes.push(this._current);
    e.preventDefault();
  }

  private _draw(e: PointerEvent): void {
    if (!this.isDrawing || e.pointerId !== this._pointerId) return;
    const { x, y } = this._point(e);
    this.ctx.lineTo(x, y);
    this.ctx.strokeStyle = this.color;
    this.ctx.lineWidth   = this.lineWidth;
    this.ctx.lineCap     = 'round';
    this.ctx.lineJoin    = 'round';
    this.ctx.stroke();
    this._current?.points.push({ x, y });
    e.preventDefault();
  }

  private _stopDrawing(e: PointerEvent): void {
    if (e.pointerId !== this._pointerId) return;
    // A tap draws nothing on a pad without dotOnTap (the ✍ modal): keep it out of the record too, or a repaint would
    // turn it into a dot (7b, 3C round 2 #4).
    if (!this._dotOnTap && this._current?.points.length === 1) this._strokes = this._strokes.filter((s) => s !== this._current);
    this.isDrawing = false;
    this._pointerId = null;
    this._current = null;
  }

  private _dot(x: number, y: number, width: number, color: string): void {
    paintDot(this.ctx, x, y, width, color);
  }

  /** The drawing size in CSS px: what points are recorded in, encoded against and replayed into. */
  private _logical(): { width: number; height: number } {
    return this._size ?? { width: this.canvas.width, height: this.canvas.height };
  }

  /**
   * Size the pad to `cssWidth` x `cssHeight` CSS px on a `dpr` screen: the buffer gets device pixels (sharp on a
   * phone), the canvas box is fixed in px (recorded points are CSS px relative to it, so it must not stretch), and the
   * context is scaled so drawing stays in CSS px. A stroke in progress ends; strokes already drawn are rescaled into the
   * new size (contain, centred) and redrawn in their own ink, the width scaled with them — or, where the drawing has one
   * ink (`_oneInk`), in the pad's current one. A size under 1 px in either dimension is
   * refused (nothing changes): the strokes would be rescaled by 0, a collapse to one point that no later size can undo
   * (phone-signature-pad row 8 — a drawing box that measured 0 while entering full screen).
   */
  setSize(cssWidth: number, cssHeight: number, dpr: number = window.devicePixelRatio): void {
    if (!(cssWidth >= 1 && cssHeight >= 1)) return;
    const old = this._logical();
    const strokes = this._strokes;
    this.canvas.width = Math.round(cssWidth * dpr);
    this.canvas.height = Math.round(cssHeight * dpr);
    this.canvas.style.width = `${cssWidth}px`;
    this.canvas.style.height = `${cssHeight}px`;
    this._size = { width: cssWidth, height: cssHeight };
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // a width assignment reset it
    this.isDrawing = false;
    this._pointerId = null;
    this._current = null;
    const s = Math.min(cssWidth / old.width, cssHeight / old.height);
    const ox = (cssWidth - old.width * s) / 2;
    const oy = (cssHeight - old.height * s) / 2;
    this._strokes = strokes.map((st) => ({
      points: st.points.map((p) => ({ x: ox + p.x * s, y: oy + p.y * s })), color: st.color, width: st.width * s,
    }));
    if (this._oneInk()) this._reink();
    this._paintImage();
    this._paintStrokes();
  }

  /** The phone pad and a followed scan show one ink, the pad's: PTSIG carries one per signature. */
  private _oneInk(): boolean { return this._dotOnTap || this._inkFollows; }

  private _reink(): void {
    for (const st of this._strokes) { st.color = this.color; st.width = this.lineWidth; }
  }

  private _paintStrokes(): void {
    for (const st of this._strokes) paintStrokes(this.ctx, [st.points], st.color, st.width);
  }

  /**
   * Hand the size back to the buffer (row 11 PC half): the ✍ dialog sizes its canvas by assigning `width`/`height` on
   * every open, at dpr 1, and after a full-screen stay a kept `_size` would outlive the next open's assignment. Valid
   * after a dpr-1 `setSize` (buffer = logical size): the drawing and the transform are unchanged by it.
   */
  resetSize(): void {
    this._size = null;
    this.canvas.style.width = '';
    this.canvas.style.height = '';
  }

  /** The imported image, fitted to the logical size (contain, centred) — under the strokes. */
  private _paintImage(): void {
    if (!this._image) return;
    const { width: w, height: h } = this._logical();
    const box = fitContain(this._image.width, this._image.height, w, h);
    this.ctx.drawImage(this._image, box.x, box.y, box.w, box.h);
  }

  /** Wipe the canvas and the recorded strokes, end any stroke in progress, and stop following a scan. */
  clear(): void {
    this._wipe();
    this._endFollow();
  }

  private _wipePixels(): void {
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0); // the whole buffer, whatever the dpr scale
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.restore();
  }

  private _wipe(): void {
    this._wipePixels();
    this._image = null;
    this._strokes = [];
    this._current = null;
    this.isDrawing = false;
    this._pointerId = null;
  }

  private _endFollow(): void {
    if (!this._inkFollows) return;
    this._inkFollows = false;
    this.onFollowEnd?.();
  }

  /** True while the pad shows a replayed scan: an ink change then repaints it (one PTSIG ink per signature). */
  get inkFollows(): boolean { return this._inkFollows; }

  /**
   * Wipe the pixels and redraw every recorded stroke in the pad's CURRENT ink; the record is kept. The phone pad calls
   * it on every ink change (PTSIG sends one ink, so the screen must show one); the PC calls it while following a scan.
   */
  repaint(): void {
    this._wipePixels();
    this._reink();
    this._paintImage();
    this._paintStrokes();
  }

  getDataURL():               string  { return this.canvas.toDataURL(); }
  setLineWidth(w: number): void {
    this.lineWidth = w;
    if (this._inkFollows) this.repaint();
  }
  setColor(c: string): void {
    this.color = c;
    if (this._inkFollows) this.repaint();
  }

  /** The recorded strokes, copied. */
  getStrokes(): SignaturePoint[][] {
    return this._strokes.map((s) => s.points.map((p) => ({ x: p.x, y: p.y })));
  }

  /** The signature for `encodeSignatureFrames`, in the pad's CURRENT colour and width (PTSIG v1 carries one of each). */
  toSignatureInput(): SignatureInput {
    const { width, height } = this._logical();
    return { width, height, color: this.color, lineWidth: this.lineWidth, strokes: this.getStrokes() };
  }

  /**
   * Clear the pad and draw a decoded signature: its grid fitted inside the canvas (contain, centred), the line width
   * scaled with it, in the decoded colour; a one-point stroke is a dot. The drawn strokes become the recorded ones, and
   * the pad TAKES the replayed ink — the exact scaled width, not a rounded one — and follows it: an ink change then
   * repaints the scan (7b, ruling 2026-11-12 09:56 "boxes follow the scan") until `clear` or `drawImage`.
   */
  replay(sig: DecodedSignature): void {
    this._wipe(); // not clear(): a re-scan replaces a scan, following does not end in between
    const { width: w, height: h } = this._logical();
    const box = fitContain(sig.gridWidth, sig.gridHeight, w, h);
    const s = box.w / sig.gridWidth;
    this.color = sig.color;
    this.lineWidth = sig.lineWidth * s;
    this._strokes = sig.strokes.map((stroke) => ({
      points: stroke.map((p) => ({ x: box.x + p.x * s, y: box.y + p.y * s })), color: this.color, width: this.lineWidth,
    }));
    this._inkFollows = true;
    this._paintStrokes();
  }

  /**
   * Clear the pad and draw an imported signature image (phone-signature-pad step 5a) fitted inside the drawing size
   * (contain, centred). It has no strokes: Save takes the pixels (`getDataURL`), and the PC never encodes it.
   */
  drawImage(img: CanvasImageSource & { width: number; height: number }): void {
    this.clear();
    this._image = img; // kept: a size change (the ✍ dialog's full screen) wipes the buffer and repaints it (row 11)
    this._paintImage();
  }

  isEmpty(): boolean {
    const data = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
    for (let i = 3; i < data.length; i += 4) { if (data[i] > 0) return false; }
    return true;
  }
}

/** The largest `sw x sh` box that fits inside `dw x dh` with the same shape, centred. */
export function fitContain(sw: number, sh: number, dw: number, dh: number): { x: number; y: number; w: number; h: number } {
  const s = Math.min(dw / sw, dh / sh);
  const w = sw * s;
  const h = sh * s;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

function paintDot(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, width / 2, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

/** Draw strokes as the pad shows them: a round-capped polyline each, a one-point stroke as a dot of the line width. */
export function paintStrokes(ctx: CanvasRenderingContext2D, strokes: readonly SignaturePoint[][], color: string, width: number): void {
  for (const stroke of strokes) {
    if (stroke.length === 1) {
      paintDot(ctx, stroke[0].x, stroke[0].y, width, color);
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(stroke[0].x, stroke[0].y);
    for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y);
    ctx.strokeStyle = color;
    ctx.lineWidth   = width;
    ctx.lineCap     = 'round';
    ctx.lineJoin    = 'round';
    ctx.stroke();
  }
}
