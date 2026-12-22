/**
 * A tightly leaded list in an untagged PDF, exported for real (real Chrome: pdf-lib file → pdf.js → `_extractFlowDoc` →
 * Markdown, text, Word). The items sit an ordinary line apart, so until 2026-12-22 all of them became one paragraph:
 * "1. First 2. Second 3. Third". The prose under the list wraps on "2024." and on "- 5", which are no items.
 *
 * `arabic-allcases.pdf` is the real-producer case: Chrome draws "1." as two items, and the list reads right to left.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import { unzipSync, strFromU8 } from 'fflate';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import { withPdfjsAssets } from '../../src/utils/pdfjsParams';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { flowDocToDocxBase64, flowDocToMarkdown, flowDocToText } from '../../src/utils/flowDocWriters';
import type { IErrorReporter } from '../../src/core/errorReporter';
import type { FlowDoc } from '../../src/utils/flowDoc';
import arabicUrl from '../fixtures/corpus-public/arabic-allcases.pdf?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const failLoud = {
  info() {},
  silent(_e?: unknown, msg?: string) { throw new Error(`export reported: ${msg}`); },
  warn(key: string) { throw new Error(`export warned: ${key}`); },
  error(key: string, err?: unknown) { throw new Error(`export errored: ${key} ${String(err)}`); },
} as unknown as IErrorReporter;

async function flowOf(bytes: Uint8Array): Promise<FlowDoc> {
  const doc = await pdfjsLib.getDocument(withPdfjsAssets({ data: bytes.slice(0) })).promise;
  try {
    const svc = new ExportService({
      documentModel: { pages: [{ id: 'p1', sourcePdfId: 's1', sourcePageNum: 1, rotation: 0 }], sourcePdfs: new Map([['s1', { doc, bytes }]]) },
      elements: [], reportError: failLoud,
    } as unknown as IExportContext) as unknown as { _extractFlowDoc(): Promise<FlowDoc> };
    return await svc._extractFlowDoc();
  } finally {
    await doc.loadingTask.destroy();
  }
}

const LIST = ['1. First', '2. Second', '3. Third'];
const BULLETS = ['• Milk', '• Eggs', '• Bread'];
const PROSE = [
  'The committee met in the spring and agreed that the whole work would be finished in the year',
  '2024. The next review then recorded that the temperature in the cold store had fallen below to',
  '- 5 degrees, and that nobody had been told.',
];

describe('a tightly leaded list exports as one item per line', () => {
  let flow: FlowDoc;
  beforeAll(async () => {
    const { PDFDocument, StandardFonts } = await import('@cantoo/pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    let y = 720;
    for (const block of [LIST, BULLETS, PROSE]) {
      for (const line of block) { page.drawText(line, { x: 72, y, size: 11, font }); y -= 13.2; }
      y -= 20;
    }
    flow = await flowOf(await doc.save());
  });
  const printed = (s: string) => s.split('\n').map(l => l.trim()).filter(Boolean);

  it('Markdown', () => {
    expect(printed(flowDocToMarkdown(flow))).toEqual([...LIST, '- Milk', '- Eggs', '- Bread', PROSE.join(' ')]);
  });

  it('plain text', () => {
    expect(printed(flowDocToText(flow))).toEqual([...LIST, ...BULLETS, PROSE.join(' ')]);
  });

  it('Word: six list paragraphs, and the prose is one paragraph outside the list', async () => {
    const xml = strFromU8(unzipSync(Uint8Array.from(atob(await flowDocToDocxBase64(flow)), c => c.charCodeAt(0)))['word/document.xml']);
    const paras = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).map(p => ({
      text: [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('').trim(), list: p.includes('<w:numPr>'),
    })).filter(p => p.text);
    expect(paras).toEqual([
      ...['First', 'Second', 'Third', 'Milk', 'Eggs', 'Bread'].map(text => ({ text, list: true })),
      { text: PROSE.join(' '), list: false },
    ]);
  });
});

it('a Chrome-printed Arabic list: three items, not two', async () => {
  const flow = await flowOf(new Uint8Array(await (await fetch(arabicUrl)).arrayBuffer()));
  expect(flow.pages[0].paragraphs.filter(p => p.listType === 'ordered').map(p => p.listMarker)).toEqual(['1.', '2.', '3.']);
});
