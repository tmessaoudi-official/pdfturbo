/**
 * cleanWordHtml — pure sanitiser for HTML pasted from Word/Google Docs/web.
 * jsdom provides DOMParser, so the cleaner is fully unit-testable here.
 */
import { describe, it, expect } from 'vitest';
import { cleanWordHtml } from '../../src/docx/wordPaste';

/** 2 × 2 PNG. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP4z8AARAwQCgAf7gP9Y167WwAAAABJRU5ErkJggg==';
/** The headers of a JPEG of 40 × 20 stored pixels, with an EXIF orientation. */
const jpeg = (orientation: number): string => {
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  return `data:image/jpeg;base64,${btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 40, 3))}`;
};

describe('cleanWordHtml', () => {
  it('strips mso style declarations but keeps real formatting', () => {
    const dirty = '<p style="mso-margin-top-alt:auto;font-size:14pt"><b>Hi</b></p>';
    const out = cleanWordHtml(dirty);
    expect(out).not.toMatch(/mso-/);
    expect(out).toMatch(/font-size:\s*14pt/);
    expect(out).toMatch(/<b>Hi<\/b>/);
  });

  it('removes <o:p>, <xml>, <style>, <meta> and namespaced office tags', () => {
    const dirty = '<xml>junk</xml><style>.a{}</style><p>Keep<o:p></o:p></p>';
    const out = cleanWordHtml(dirty);
    expect(out).not.toMatch(/<o:p|<xml|<style|<meta/i);
    expect(out).toMatch(/Keep/);
  });

  it('unwraps downlevel-revealed list conditionals and removes hidden ones', () => {
    const dirty =
      '<![if !supportLists]><span>1.</span><![endif]>' +
      '<!--[if gte mso 9]><junk></junk><![endif]-->';
    const out = cleanWordHtml(dirty);
    expect(out).toMatch(/1\./); // revealed content survives
    expect(out).not.toMatch(/junk/); // hidden block removed
    expect(out).not.toMatch(/\[if|\[endif\]/i);
  });

  it('removes empty MsoNormal paragraphs', () => {
    const dirty = '<p class="MsoNormal">&nbsp;</p><p>Real</p>';
    const out = cleanWordHtml(dirty);
    expect(out).not.toMatch(/MsoNormal/);
    expect(out.match(/<p/g)?.length ?? 0).toBe(1);
    expect(out).toMatch(/Real/);
  });

  it('keeps headings, lists, links, underline, font-family', () => {
    const dirty =
      '<h2>T</h2><ul><li>a</li></ul>' +
      '<a href="https://x.test">L</a>' +
      "<u>u</u><span style=\"font-family:'Calibri',sans-serif\">f</span>";
    const out = cleanWordHtml(dirty);
    expect(out).toMatch(/<h2>T<\/h2>/);
    expect(out).toMatch(/<li>a<\/li>/);
    expect(out).toMatch(/href="https:\/\/x\.test"/);
    expect(out).toMatch(/<u>u<\/u>/);
    expect(out).toMatch(/font-family/);
  });

  it('drops file:// and src-less images, keeps data: images', () => {
    const dirty =
      '<img src="file:///C:/a.png">' + '<img>' + `<img src="${PNG}">`;
    const out = cleanWordHtml(dirty);
    expect(out).not.toMatch(/file:\/\//);
    expect(out).toMatch(/data:image\/png/);
    expect(out.match(/<img/g)?.length ?? 0).toBe(1);
  });

  it('is total: empty, plain-text, and malformed input never throw', () => {
    expect(cleanWordHtml('')).toBe('');
    expect(cleanWordHtml('just text')).toMatch(/just text/);
    expect(() => cleanWordHtml('<p><b>unclosed')).not.toThrow();
  });

  // ── QA-2026-06-23 P2 — image src allowlist ──
  it('keeps the pictures the save can write, marked as pictures of the editor, with their size in points', () => {
    const sizeOf = (html: string): string | undefined => /data-docx-size="([^"]*)"/.exec(cleanWordHtml(html))?.[1];
    expect(cleanWordHtml(`<p><img src="${PNG}"></p>`)).toContain(`src="${PNG}"`);
    expect(cleanWordHtml(`<p><img src="${PNG}"></p>`)).toMatch(/data-docx-image/);
    expect(sizeOf(`<img src="${PNG}">`)).toBe('1.5 1.5');
    expect(sizeOf(`<img src="${jpeg(1)}">`)).toBe('30 15');
    expect(sizeOf(`<img src="${jpeg(6)}">`)).toBe('15 30'); // a phone photo, shown upright
    expect(sizeOf(`<img src="${PNG}" width="200" height="100">`)).toBe('150 75'); // the size the page showed it at
    expect(sizeOf(`<img src="${PNG}" width="100%" height="10">`)).toBe('1.5 1.5');
    expect(sizeOf(`<img src="${PNG}" width="2000" height="1000">`)).toBe('468 234'); // the text width of a page
    expect(sizeOf(`<img src="${PNG}" data-docx-image="1" data-docx-size="700 20">`)).toBe('700 20'); // one of ours
    expect(sizeOf(`<img src="${PNG}" data-docx-image="1" data-docx-size="0 0">`)).toBe('1.5 1.5');
  });
  it.each([
    ['a remote picture, which is never fetched', 'https://cdn.example.com/a.png'],
    ['a protocol-relative one', '//cdn.example.com/a.png'],
    ['a file of the computer', 'file:///C:/a.png'],
    ['a kind the save cannot write', 'data:image/gif;base64,R0lGODlhAQABAAAAACw='],
    ['what only calls itself a PNG', 'data:image/png;base64,AAAA'],
    ['a PNG without a header', 'data:image/png;base64,iVBORw0K'],
    ['what is no base64', 'data:image/png;base64,%%%'],
  ])('leaves out %s and says so, under any mark', (_what, src) => {
    for (const mark of ['', 'data-docx-image="1"']) {
      let leftOut = 0;
      expect(cleanWordHtml(`<p>a<img ${mark} src="${src}">b</p>`, { pictureLeftOut: () => { leftOut += 1; } })).toBe('<p>ab</p>');
      expect(leftOut).toBe(1);
    }
  });
  it('drops data:image/svg+xml (script vector) and non-image data: URLs', () => {
    expect(cleanWordHtml('<p><img src="data:image/svg+xml,<svg onload=alert(1)>"></p>')).not.toMatch(/<img/);
    expect(cleanWordHtml('<p><img src="data:text/html,plain"></p>')).not.toMatch(/<img/);
  });
  it('drops oversized data: image payloads', () => {
    const huge = 'data:image/png;base64,' + 'A'.repeat(5_000_001);
    expect(cleanWordHtml(`<p><img src="${huge}"></p>`)).not.toMatch(/<img/);
  });
  it('keeps a picture of the document itself whatever its size', () => {
    const head = PNG.slice(0, PNG.length - 4); // whole groups of 4 characters
    const own = `<p><img data-docx-image="1" data-docx-size="10 10" src="${head}${'A'.repeat(5_000_000)}"></p>`;
    expect(cleanWordHtml(own)).toMatch(/<img/);
  });

  // ── QA-2026-06-23 P3 (#15) — anchor href scheme allowlist ──
  it('keeps http(s)/mailto anchor hrefs', () => {
    expect(cleanWordHtml('<a href="https://x.test">L</a>')).toMatch(/href="https:\/\/x\.test"/);
    expect(cleanWordHtml('<a href="mailto:a@b.test">M</a>')).toMatch(/href="mailto:a@b\.test"/);
  });
  it('drops javascript:/data: anchor hrefs but keeps the link text', () => {
    const js = cleanWordHtml('<a href="javascript:alert(1)">Click</a>');
    expect(js).not.toMatch(/href=/);
    expect(js).toMatch(/Click/);
    expect(cleanWordHtml('<a href="data:text/html,x">D</a>')).not.toMatch(/href=/);
  });
});
