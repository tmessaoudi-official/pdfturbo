/**
 * A stroke that runs off the phone pad, in REAL Chrome (signing-9): what the PC replays must be what the phone showed.
 * Both canvases are real; the oracle is the phone pad's own pixels.
 */
import { afterEach, expect, it } from 'vitest';
import { SignaturePad } from '../../src/utils/signaturePad';
import { decodeSignatureFrames, encodeSignatureFrames } from '../../src/utils/signatureStrokes';

const W = 368, H = 148;
afterEach(() => { document.body.replaceChildren(); });

function pad(): { pad: SignaturePad; canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  canvas.setPointerCapture = () => {}; // synthetic pointers have no active id
  const p = new SignaturePad(canvas, { lineWidth: 4, dotOnTap: true });
  p.setSize(W, H, 1);
  return { pad: p, canvas };
}

function ink(canvas: HTMLCanvasElement): boolean[] {
  const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, W, H);
  return Array.from({ length: W * H }, (_, i) => data[i * 4 + 3] > 127);
}

it('a loop that leaves through the bottom comes back without a line along the edge', () => {
  const phone = pad();
  const r = phone.canvas.getBoundingClientRect();
  const fire = (type: string, [x, y]: number[]) => phone.canvas.dispatchEvent(new PointerEvent(type, {
    pointerId: 3, pointerType: 'touch', buttons: 1, clientX: r.left + x, clientY: r.top + y, bubbles: true }));
  const loop = [[50, 70], [80, 160], [180, 175], [300, 160], [330, 70]];
  fire('pointerdown', loop[0]);
  loop.slice(1).forEach((p) => fire('pointermove', p));
  fire('pointerup', loop[4]);

  const pc = pad();
  pc.pad.replay(decodeSignatureFrames(encodeSignatureFrames(phone.pad.toSignatureInput()).frames));
  const shown = ink(phone.canvas), replayed = ink(pc.canvas);
  const bottom = (px: boolean[]) => px.slice((H - 1) * W).filter(Boolean).length;
  expect(bottom(shown)).toBeLessThan(20); // two crossings, about 4 px each
  expect(bottom(replayed)).toBeLessThan(20);
  const near = (px: boolean[], i: number) => [-W - 1, -W, -W + 1, -1, 0, 1, W - 1, W, W + 1].some((d) => px[i + d]);
  expect(replayed.filter((v, i) => v && !near(shown, i)).length).toBe(0);
  expect(shown.filter((v, i) => v && !near(replayed, i)).length).toBeLessThan(12); // the cut ends are round
});
