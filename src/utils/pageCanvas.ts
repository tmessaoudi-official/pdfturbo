import { isPhoneUi } from './compactViewport';

/**
 * The page canvas on a high-density screen (mobile-editor-layout step 5).
 *
 * `canvas.width` is a number of PIXELS; everything the editor places on the page (elements, form fields, the text layer,
 * pointer positions) is in CSS pixels. The two were the same number until the canvas got one pixel per SCREEN pixel, so
 * code that wants the page's size on screen reads `cssSize()`, and code that reads or paints pixels multiplies by
 * `canvasRatio()`. At a density of 1 the ratio is 1 and both are what `canvas.width` always was.
 */

/** iOS Safari draws nothing on a canvas above 4096 x 4096 pixels. */
export const MAX_PAGE_PIXELS = 16_777_216;
/** A phone keeps three canvases of this size (page, ink, watermark) in little memory; pdf.js's own viewer uses the same cap there. */
export const MAX_PAGE_PIXELS_PHONE = 5_242_880;

/** Canvas pixels per CSS pixel for a page of this size: the screen's density, less when the canvas would get too big, never under 1. */
export function pixelRatio(cssWidth: number, cssHeight: number, dpr = window.devicePixelRatio, cap = isPhoneUi() ? MAX_PAGE_PIXELS_PHONE : MAX_PAGE_PIXELS): number {
  if (!(dpr > 1) || !(cssWidth > 0) || !(cssHeight > 0)) return 1;
  return Math.max(1, Math.min(dpr, Math.sqrt(cap / (cssWidth * cssHeight))));
}

/** Give a canvas its size on screen and the pixels the screen can show for it. Returns the ratio to paint with. */
export function sizePageCanvas(canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number): number {
  // Whole CSS pixels, as assigning `canvas.width` always truncated: the layout does not depend on the density.
  const w = Math.floor(cssWidth);
  const h = Math.floor(cssHeight);
  const ratio = pixelRatio(w, h);
  canvas.width = Math.floor(w * ratio);
  canvas.height = Math.floor(h * ratio);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  return ratio;
}

/** Size a layer drawn over the page canvas exactly like it, and set its context to paint in CSS pixels. */
export function matchPageCanvas(layer: HTMLCanvasElement, page: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const { width, height } = cssSize(page);
  if (layer.width !== page.width || layer.height !== page.height) {
    layer.width = page.width;
    layer.height = page.height;
  }
  layer.style.width = `${width}px`;
  layer.style.height = `${height}px`;
  const ctx = layer.getContext('2d');
  const ratio = canvasRatio(page);
  ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
  return ctx;
}

/** The page's size on screen, in CSS pixels. A canvas nobody has sized yet is its own size. */
export function cssSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  return {
    width: parseFloat(canvas.style.width) || canvas.width,
    height: parseFloat(canvas.style.height) || canvas.height,
  };
}

/** Canvas pixels per CSS pixel of a sized canvas. */
export function canvasRatio(canvas: HTMLCanvasElement): number {
  const { width } = cssSize(canvas);
  return width > 0 ? canvas.width / width : 1;
}
