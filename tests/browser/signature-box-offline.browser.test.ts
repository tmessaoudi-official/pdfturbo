/**
 * Signing with an Arabic name while the Arabic font cannot be fetched (offline before its first use): the font is not
 * precached. A file of its own, because the font's bytes are kept for the life of the page once fetched.
 */
import { afterEach, expect, it, vi } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { PDFDocument } from '@cantoo/pdf-lib';
import { PdfSigner } from '../../src/signing/pdfSigner';
import { generateSelfSignedP12 } from '../../src/signing/certGen';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;
afterEach(() => { vi.restoreAllMocks(); });

it('still signs, and the box shows the name', async () => {
  const { p12 } = await generateSelfSignedP12({ commonName: 'Tester' }, 'pw');
  const real = window.fetch.bind(window);
  let refused = 0;
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
    if (!String(input).includes('NotoNaskhArabic')) return real(input, init);
    refused++;
    return Promise.reject(new TypeError('Failed to fetch'));
  });
  const inkOfNameRow = async (name: string): Promise<{ dark: number; text: string }> => {
    const doc = await PDFDocument.create();
    doc.addPage([420, 420]);
    const { bytes } = await new PdfSigner().sign(await doc.save({ useObjectStreams: false }), {
      p12: p12.slice(), passphrase: 'pw', page: 0, rect: { x: 60, y: 60, width: 200, height: 80 }, name,
    });
    const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    await page.render({ canvas, canvasContext: ctx, viewport, annotationMode: pdfjsLib.AnnotationMode.DISABLE }).promise;
    // The first text row: 4 pt padding, 11 pt type.
    const { data } = ctx.getImageData(126, 566, 380, 34);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 420) dark++;
    const text = (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join('|');
    await pdf.loadingTask.destroy();
    return { dark, text };
  };
  const label = await inkOfNameRow('.');
  const named = await inkOfNameRow('محمد علي');
  expect(refused).toBeGreaterThan(0);
  expect(named.text).not.toContain('?');
  expect(named.dark).toBeGreaterThan(label.dark + 150);
}, 60_000);
