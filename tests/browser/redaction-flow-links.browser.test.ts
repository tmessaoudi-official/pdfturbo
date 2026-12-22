/**
 * A link a redaction meets leaves no address in the Word and Markdown exports (real pdf.js).
 *
 * The text under a redaction is dropped, but the link annotations were not tested: when one link covers two
 * words and only the second is redacted, the first still carried the whole address — `[Email:](mailto:…)`.
 * An internal link (a jump to a page) is held to the same rule. A second link, clear of the redaction, is the
 * control. The CropBox has an asymmetric origin and the page is non-square, so a test in the wrong frame fails.
 */
import { describe, it, expect } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerShimUrl from '../../src/utils/pdf-worker-shim?worker&url';
import type { FlowDoc } from '../../src/utils/flowDoc';
import { flowDocToDocxBase64, flowDocToMarkdown } from '../../src/utils/flowDocWriters';
import { contentRectToDisplay } from '../../src/utils/geometry';
import { ExportService, type IExportContext } from '../../src/export/exportService';
import { RedactionElement } from '../../src/elements/redactionElement';
import type { PDFElement } from '../../src/elements/annotationElement';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerShimUrl as string;

const VIEW = { x: 30, y: 70, w: 500, h: 600 };
const ADDRESS = 'mailto:jane.roe@clinic.test';

async function build(): Promise<Uint8Array> {
  const { PDFDocument, PDFName, PDFString, StandardFonts } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]), p2 = doc.addPage([612, 792]);
  p1.setCropBox(VIEW.x, VIEW.y, VIEW.w, VIEW.h);
  // Two words under one web link, two under one internal link, then a web link on its own.
  const top = VIEW.y + VIEW.h;
  p1.drawText('Email:', { x: 80, y: top - 100, size: 12, font });
  p1.drawText('jane.roe@clinic.test', { x: 122, y: top - 100, size: 12, font });
  p1.drawText('Section', { x: 80, y: top - 160, size: 12, font });
  p1.drawText('Diagnosis', { x: 130, y: top - 160, size: 12, font });
  p1.drawText('Clinic site', { x: 80, y: top - 300, size: 12, font });
  p2.drawText('Diagnosis', { x: 72, y: 700, size: 12, font });
  const ctx = doc.context;
  const link = (rect: number[], target: Record<string, unknown>) =>
    ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...target } as never));
  p1.node.set(PDFName.of('Annots'), ctx.obj([
    link([78, top - 104, 330, top - 88], { A: { S: 'URI', URI: PDFString.of(ADDRESS) } }),
    link([78, top - 164, 330, top - 148], { Dest: [p2.ref, 'XYZ', null, 712, null] }),
    link([78, top - 304, 160, top - 288], { A: { S: 'URI', URI: PDFString.of('https://clinic.test/') } }),
  ] as never));
  return doc.save();
}

async function flow(redacted: boolean, rotation: number): Promise<FlowDoc> {
  const bytes = await build();
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  // Over the address and over the section name, never over the first word of either link.
  const boxes = [{ x: 90, y: 85, width: 200, height: 20 }, { x: 97, y: 145, width: 150, height: 20 }].map(r => {
    const d = contentRectToDisplay(r, VIEW.w, VIEW.h, rotation);
    return new RedactionElement(d.x, d.y, d.width, d.height, 'p1', '#000000') as unknown as PDFElement;
  });
  const fail = (k: unknown) => { throw new Error(`export reported ${String(k)}`); };
  const pages = [1, 2].map(n => ({ id: `p${n}`, sourcePdfId: 's1', sourcePageNum: n, rotation: n === 1 ? rotation : 0 }));
  const svc = new ExportService({
    documentModel: { pages, sourcePdfs: new Map([['s1', { doc, bytes }]]) },
    elements: redacted ? boxes : [],
    reportError: { info() {}, warn: fail, error: fail, silent: fail },
  } as unknown as IExportContext) as unknown as { _extractFlowDoc(): Promise<FlowDoc> };
  return svc._extractFlowDoc();
}

async function docxParts(doc: FlowDoc): Promise<string> {
  const { unzipSync, strFromU8 } = await import('fflate');
  const files = unzipSync(Uint8Array.from(atob(await flowDocToDocxBase64(doc)), c => c.charCodeAt(0)));
  return Object.values(files).map(f => strFromU8(f)).join('\n');
}

const jumps = (doc: FlowDoc) => doc.pages[0].paragraphs.flatMap(p => p.runs).filter(r => r.linkAnchor);

describe('a link met by a redaction is dropped from the Word and Markdown exports', () => {
  it('CONTROL: without a redaction both exports carry the address and the jump', async () => {
    const doc = await flow(false, 0);
    expect(flowDocToMarkdown(doc)).toContain(`(${ADDRESS})`);
    expect(await docxParts(doc)).toContain(ADDRESS);
    expect(jumps(doc).length).toBeGreaterThan(0);
  });

  for (const rotation of [0, 90, 180, 270]) {
    it(`page turned ${rotation}°: the first word stays, the address and the jump go, the clear link stays`, async () => {
      const doc = await flow(true, rotation);
      const md = flowDocToMarkdown(doc);
      expect(md).toContain('Email:');
      expect(md).toContain('Section');
      expect(md).not.toContain('jane.roe');
      expect(await docxParts(doc)).not.toContain('jane.roe');
      expect(jumps(doc)).toEqual([]);
      expect(md).toContain('(https://clinic.test/)');
    });
  }
});
