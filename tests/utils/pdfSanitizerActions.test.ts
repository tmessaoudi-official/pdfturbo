/**
 * Sanitize removes an action wherever it sits, not only under the keys its walks know, and nothing it keeps points at
 * a remote address. Each payload is a PDFString: a script under any other type never runs, so it would prove nothing.
 */
import { describe, it, expect } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, type PDFContext, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';
import { sanitizePdf } from '../../src/utils/pdfSanitizer';

const N = (s: string) => PDFName.of(s);
const S = (s: string) => PDFString.of(s);
const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');

async function sanitized(build: (ctx: PDFContext, page: PDFPage, doc: PDFDocument) => void, payloads: string[]) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([200, 200]);
  build(doc.context, page, doc);
  const src = await doc.save({ useObjectStreams: false });
  for (const p of payloads) expect(latin(src), 'the fixture carries it').toContain(p);
  const { bytes, report } = await sanitizePdf(src);
  const re = await PDFDocument.load(bytes, { updateMetadata: false });
  return { text: latin(bytes), report, page: re.getPages()[0].node, ctx: re.context };
}
const js = (ctx: PDFContext, code: string, next?: PDFObject) => ctx.obj({ S: 'JavaScript', JS: S(code), ...(next ? { Next: next } : {}) });
const screen = (ctx: PDFContext, extra: Record<string, unknown>) =>
  ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Screen', Rect: [0, 0, 9, 9], ...extra } as never)]);

describe('an action in a position no walk names', () => {
  it('a page navigation node: the script and the program launch go, the node and its timing stay', async () => {
    const { text, report, page } = await sanitized((ctx, p) => p.node.set(N('PresSteps'), ctx.obj({
      Type: 'NavNode', Dur: 7,
      NA: js(ctx, 'NAV-JS'), PA: { S: 'Launch', F: S('NAV-LAUNCH.exe') },
      Next: ctx.register(ctx.obj({ Type: 'NavNode', NA: ctx.register(js(ctx, 'NAV2-JS')) })),
    })), ['NAV-JS', 'NAV-LAUNCH', 'NAV2-JS']);
    expect(text).not.toMatch(/NAV-JS|NAV-LAUNCH|NAV2-JS/);
    expect(report.annotActions).toBe(true);
    expect(report.externalActions).toBe(true);
    const steps = page.lookup(N('PresSteps'), PDFDict);
    expect(steps.get(N('Dur'))?.toString()).toBe('7');
    expect(steps.lookup(N('Next'), PDFDict).get(N('Type'))).toBe(N('NavNode'));
  });

  it('a link annotation\'s /PA, with the hyperlink chained behind the script kept', async () => {
    const { text, page } = await sanitized((ctx, p) => p.node.set(N('Annots'), ctx.obj([ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9],
      PA: js(ctx, 'PA-JS', ctx.obj({ S: 'URI', URI: S('https://keep.example/') })),
    })])), ['PA-JS']);
    expect(text).not.toContain('PA-JS');
    const pa = page.lookup(N('Annots'), PDFArray).lookup(0, PDFDict).lookup(N('PA'), PDFDict);
    expect(pa.get(N('S'))).toBe(N('URI'));
    expect(text).toContain('https://keep.example/');
  });

  it('inside an array and behind a kept action, under a key nobody defined', async () => {
    const { text, page } = await sanitized((ctx, p) => p.node.set(N('Odd'), ctx.obj({
      List: ctx.register(ctx.obj([S('label'), ctx.register(js(ctx, 'LIST-JS')), 3])),
      Kept: { S: 'GoTo', D: S('here'), Next: [js(ctx, 'NEXT-JS'), { S: 'Named', N: 'NextPage' }] },
    })), ['LIST-JS', 'NEXT-JS']);
    expect(text).not.toMatch(/LIST-JS|NEXT-JS/);
    const odd = page.lookup(N('Odd'), PDFDict);
    const list = odd.lookup(N('List'), PDFArray);
    expect(list.size()).toBe(3); // what the other entries mean by their place in the array still holds
    expect(list.get(2).toString()).toBe('3');
    expect(odd.lookup(N('Kept'), PDFDict).lookup(N('Next'), PDFDict).get(N('S'))).toBe(N('Named'));
  });

  it('a thread action that names another file goes; one inside the document stays', async () => {
    const { text, report } = await sanitized((ctx, p) => p.node.set(N('Annots'), ctx.obj([
      ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], A: { S: 'Thread', F: S('THREAD-OTHER.pdf'), D: 0 } }),
      ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [9, 0, 18, 9], A: { S: 'Thread', D: S('THREAD-HERE') } }),
    ])), ['THREAD-OTHER', 'THREAD-HERE']);
    expect(text).not.toContain('THREAD-OTHER');
    expect(text).toContain('THREAD-HERE');
    expect(report.externalActions).toBe(true);
  });

  it('a structure element whose custom tag is called Launch is not an action', async () => {
    const { page, report } = await sanitized((ctx, p) => {
      const parent = ctx.register(ctx.obj({ Type: 'StructElem', S: 'Document' }));
      const elem = ctx.register(ctx.obj({ S: 'Launch', P: parent, K: [], Alt: S('ELEM-ALT') }));
      p.node.set(N('Probe'), ctx.obj({ Elem: elem, Typed: { Type: 'StructElem', S: 'JavaScript', T: S('ELEM-T') } }));
    }, ['ELEM-ALT', 'ELEM-T']);
    const probe = page.lookup(N('Probe'), PDFDict);
    expect(probe.has(N('Elem')) && probe.has(N('Typed'))).toBe(true);
    expect(report.annotActions || report.externalActions).toBe(false);
  });

  it('a script dressed as a structure element under an action key is still a script', async () => {
    const { text } = await sanitized((ctx, p) => p.node.set(N('PresSteps'), ctx.obj({
      Type: 'NavNode', NA: { Type: 'StructElem', P: p.ref, K: [], S: 'JavaScript', JS: S('DRESSED-JS') },
    })), ['DRESSED-JS']);
    expect(text).not.toContain('DRESSED-JS');
  });

  it('a loop of actions terminates', async () => {
    const { text } = await sanitized((ctx, p) => {
      const ref = ctx.nextRef();
      const a = js(ctx, 'LOOP-JS');
      a.set(N('Next'), ctx.obj([ref, ref]));
      ctx.assign(ref, a);
      p.node.set(N('Odd'), ref);
    }, ['LOOP-JS']);
    expect(text).not.toContain('LOOP-JS');
  });
});

describe('what stays does not point at a remote address', () => {
  const clip = (ctx: PDFContext, D: unknown) => screen(ctx, {
    A: { S: 'Rendition', OP: 0, R: { S: 'MR', C: { Type: 'MediaClip', S: 'MCD', CT: S('audio/mpeg'), D } } },
  });
  it.each([
    ['a URL file specification', { Type: 'Filespec', FS: 'URL', F: S('http://REMOTE-CLIP.example/a.mp3') }],
    ['an https name', { Type: 'Filespec', F: S('https://REMOTE-CLIP.example/a.mp3'), UF: S('https://REMOTE-CLIP.example/a.mp3') }],
    ['a network share', { Type: 'Filespec', UF: S('\\\\\\\\REMOTE-CLIP\\\\share\\\\a.mp3') }],
    ['a file specification dressed as an action', { Type: 'Filespec', S: 'X', F: S('http://REMOTE-CLIP.example/a.mp3') }],
    ['a name with one slash after the scheme', { Type: 'Filespec', F: S('http:/REMOTE-CLIP.example/a.mp3') }],
    ['a bare string', S('https://REMOTE-CLIP.example/a.mp3')],
  ])('a media clip read from %s loses the address, and the media action stays', async (_what, D) => {
    const { text, report } = await sanitized((ctx, p) => p.node.set(N('Annots'), clip(ctx, D)), ['REMOTE-CLIP']);
    expect(text).not.toContain('REMOTE-CLIP');
    expect(text).toMatch(/\/S \/Rendition/);
    expect(report.externalReferences).toBe(true);
  });

  it('no other place in kept media holds one: a clip\'s base URL, a player\'s address, the variables of a Flash player', async () => {
    const { text, report } = await sanitized((ctx, p) => {
      const annots = screen(ctx, { A: { S: 'Rendition', OP: 0, R: {
        S: 'MR',
        C: { S: 'MCD', D: { Type: 'Filespec', F: S('LOCAL-CLIP.mp3') }, MH: { BU: S('http://REMOTE-BASE-MH.example/') }, BE: { BU: ctx.register(S('http://REMOTE-BASE-BE.example/')) } },
        P: { PL: { MU: [{ PID: { Type: 'SoftwareIdentifier', U: S('http://REMOTE-PLAYER.example/p') } }, { PID: { U: S('vnd.adobe:swname:ADBE_MCI') } }] } },
      } } });
      const rich = (vars: string) => ctx.obj({ Type: 'Annot', Subtype: 'RichMedia', Rect: [0, 0, 9, 9], RichMediaContent: { Configurations: [{ Instances: [{ Params: { FlashVars: S(vars) } }] }] } });
      for (const vars of ['src=http://REMOTE-VARS1.example/a', 'src=http%3A%2F%2FREMOTE-VARS2.example', 'a=1&src=//REMOTE-VARS3.example', 'source=LOCAL-ASSET.flv&autoPlay=true']) annots.push(rich(vars));
      p.node.set(N('Annots'), annots);
    }, ['REMOTE-BASE-MH', 'REMOTE-BASE-BE', 'REMOTE-PLAYER', 'REMOTE-VARS1', 'REMOTE-VARS2', 'REMOTE-VARS3']);
    expect(text).not.toContain('REMOTE-');
    for (const kept of ['LOCAL-CLIP.mp3', 'vnd.adobe:swname:ADBE_MCI', 'source=LOCAL-ASSET.flv&autoPlay=true']) expect(text).toContain(kept);
    expect(report.externalReferences).toBe(true);
  });

  it('a movie annotation and an image whose data is fetched from a URL', async () => {
    const { text, report } = await sanitized((ctx, p) => {
      p.node.set(N('Annots'), ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Movie', Rect: [0, 0, 9, 9], Movie: { F: S('http://REMOTE-MOVIE.example/m.avi') } })]));
      const image = ctx.stream('PIXELS', {
        Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, FFilter: 'DCTDecode',
        F: { Type: 'Filespec', FS: 'URL', F: S('http://REMOTE-IMAGE.example/i.jpg') },
      });
      p.node.set(N('Resources'), ctx.obj({ XObject: { Im0: ctx.register(image) } }));
    }, ['REMOTE-MOVIE', 'REMOTE-IMAGE']);
    expect(text).not.toMatch(/REMOTE-|FFilter/);
    expect(text).toContain('PIXELS');
    expect(report.externalReferences).toBe(true);
  });

  it('keeps a clip in the document, its own file and a local name, and an ordinary web link', async () => {
    const { text, report } = await sanitized((ctx, p) => {
      const file = ctx.register(ctx.stream('EMBEDDED-CLIP-BYTES', { Type: 'EmbeddedFile' }));
      const annots = clip(ctx, { Type: 'Filespec', F: S('LOCAL-CLIP.mp3'), EF: { F: file } });
      annots.push(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [9, 0, 18, 9], A: { S: 'URI', URI: S('https://WEB-LINK.example/') } }));
      annots.push(ctx.obj({
        Type: 'Annot', Subtype: 'RichMedia', Rect: [20, 0, 28, 9],
        RichMediaContent: { Assets: { Names: [S('a.mp4'), { Type: 'Filespec', F: S('ASSET.mp4'), EF: { F: ctx.register(ctx.stream('ASSET-BYTES', {})) } }] } },
      }));
      p.node.set(N('Annots'), annots);
    }, ['EMBEDDED-CLIP-BYTES', 'ASSET-BYTES']);
    for (const kept of ['LOCAL-CLIP.mp3', 'EMBEDDED-CLIP-BYTES', 'WEB-LINK', 'ASSET-BYTES', 'ASSET.mp4']) expect(text).toContain(kept);
    expect(report.externalReferences).toBe(false);
  });

  it('keeps the addresses no media action reads: the base of the web links, and the record of a captured web page', async () => {
    const { text, report } = await sanitized((ctx, _p, doc) => {
      doc.catalog.set(N('URI'), ctx.obj({ Base: S('https://LINK-BASE.example/') }));
      doc.catalog.set(N('SpiderInfo'), ctx.obj({ V: 1, C: [{ URL: S('https://CAPTURED.example/') }] }));
    }, ['LINK-BASE', 'CAPTURED']);
    for (const kept of ['LINK-BASE', 'CAPTURED']) expect(text).toContain(kept);
    expect(report.externalReferences).toBe(false);
  });

  it('keeps a comment\'s author, date and text: they are what the comment shows', async () => {
    const { text } = await sanitized((ctx, p) => p.node.set(N('Annots'), ctx.obj([
      ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 9, 9], T: S('NOTE-AUTHOR'), M: S('D:20260101'), Contents: S('NOTE-TEXT') }),
    ])), ['NOTE-AUTHOR']);
    for (const kept of ['NOTE-AUTHOR', 'D:20260101', 'NOTE-TEXT']) expect(text).toContain(kept);
  });
});
