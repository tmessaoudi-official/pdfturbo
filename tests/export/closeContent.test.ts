/**
 * What a page's content leaves open, and closing it (`closeContent.ts`). Where the overlays then land is pinned with
 * pixels: `tests/browser/redaction-malformed-content.browser.test.ts`, § "an overlay on a page with no redaction".
 */
import { describe, it, expect } from 'vitest';
import { PDFArray, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { closePageContent, contentClosers } from '../../src/export/closeContent';

describe('contentClosers', () => {
  const CLOSED: Record<string, string> = {
    'nothing': '',
    'a balanced page': 'q 1 0 0 1 5 5 cm /Fm0 Do Q\nBT /F1 12 Tf (Hi) Tj ET',
    'q and Q inside strings, names, comments and arrays': '(q \\( q) Tj /q gs /Q gs % q Q (\n[(Q) 5 (\\))] TJ <71 51> Tj',
    'nested parentheses': '(a (b (c)) d) Tj',
    'a dictionary': '/Span << /ActualText (x) /K [1 << /A 1 >>] >> BDC EMC',
    'an inline image whose data reads like operators': 'q BI /W 1 /H 1 ID q q ( [ << EIx EI Q',
    'a stray closing bracket': 'q ] > ) } Q',
  };
  for (const [name, content] of Object.entries(CLOSED)) {
    it(`leaves alone ${name}`, () => { expect(contentClosers(content)).toBeNull(); });
  }

  const OPEN: Record<string, [content: string, before: string, after: string]> = {
    'two q': ['q q Q q 1 0 0 1 5 5 cm', '', 'Q Q'],
    'two Q too many': ['Q Q 1 0 0 1 5 5 cm', 'q q', ''],
    'a Q too many, then a q never closed': ['Q q', 'q', 'Q'],
    'a layer and a text object': ['/OC /MC0 BDC BT', '', 'ET EMC'],
    'a string': ['q (a (b', '', ')) Q'],
    'a string ending on a backslash': ['(a\\', '', ')'],
    'a hex string': ['<4865', '', '>'],
    'an array holding a string': ['[(a) 2 (b', '', ') ]'],
    'a dictionary cut after a key': ['/Span << /A [1 /B', '', ']  null >>'],
    'an inline image': ['q BI /W 1 ID abc', '', 'EI Q'],
  };
  for (const [name, [content, before, after]] of Object.entries(OPEN)) {
    it(`closes ${name}`, () => {
      const got = contentClosers(content);
      const words = (s = '') => s.split(/\s+/).filter(Boolean).join(' ');
      expect({ before: words(got?.before), after: words(got?.after) }).toEqual({ before: words(before), after: words(after) });
      // Whatever it wrote, nothing is left open then.
      expect(contentClosers(`${got?.before}\n${content}\n${got?.after}`)).toBeNull();
    });
  }

  it('does not close a string after an inline image: where its data ended is a guess', () => {
    expect(contentClosers('BI /W 1 ID a EI (')).toBeNull();
  });
});

describe('closePageContent', () => {
  it('puts streams around the content of the page, and leaves a closed page untouched', async () => {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const add = (content: string) => {
      const page = doc.addPage([100, 100]);
      const ref = context.register(context.stream(content));
      page.node.set(PDFName.of('Contents'), ref);
      return { page, ref };
    };
    const open = add('Q q 2 0 0 2 0 0 cm'), closed = add('q Q'), empty = doc.addPage([100, 100]);
    for (const page of [open.page, closed.page, empty]) closePageContent(page);
    const list = open.page.node.get(PDFName.of('Contents')) as PDFArray;
    expect(list.size()).toBe(3);
    expect(list.get(1)).toBe(open.ref);
    expect(closed.page.node.get(PDFName.of('Contents'))).toBe(closed.ref);
    expect(empty.node.get(PDFName.of('Contents'))).toBeUndefined();

    closePageContent(open.page);
    expect(open.page.node.get(PDFName.of('Contents'))).toBe(list); // once is enough
  });
});
