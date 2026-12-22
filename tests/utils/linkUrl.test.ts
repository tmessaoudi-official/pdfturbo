import { describe, it, expect } from 'vitest';
import { sanitizeLinkUrl, toPdfUri } from '../../src/utils/linkUrl';

describe('sanitizeLinkUrl', () => {
  it('passes http and https URLs through', () => {
    expect(sanitizeLinkUrl('http://example.com')).toBe('http://example.com');
    expect(sanitizeLinkUrl('https://example.com/path?q=1')).toBe('https://example.com/path?q=1');
  });
  it('passes mailto links', () => {
    expect(sanitizeLinkUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
  });
  it('upgrades a bare domain to https', () => {
    expect(sanitizeLinkUrl('example.com')).toBe('https://example.com');
    expect(sanitizeLinkUrl('  github.com/x  ')).toBe('https://github.com/x');
  });
  it('rejects javascript: and other dangerous schemes', () => {
    expect(sanitizeLinkUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeLinkUrl('JavaScript:alert(1)')).toBeNull();
    expect(sanitizeLinkUrl('data:text/html,x')).toBeNull();
    expect(sanitizeLinkUrl('vbscript:x')).toBeNull();
    expect(sanitizeLinkUrl('file:///etc/passwd')).toBeNull();
  });
  it('rejects empty / whitespace / non-url text', () => {
    expect(sanitizeLinkUrl('')).toBeNull();
    expect(sanitizeLinkUrl('   ')).toBeNull();
    expect(sanitizeLinkUrl('just some words')).toBeNull();
  });
});

describe('toPdfUri — a URL as a PDF /URI string can hold it', () => {
  it('leaves an ordinary URL exactly as it is', () => {
    for (const u of ['https://en.wikipedia.org/wiki/Foo_(bar)?q=%20a#x', 'mailto:a@b.com?subject=Hi there', 'http://example.com']) {
      expect(toPdfUri(u)).toBe(u);
    }
  });
  it('percent-encodes parentheses that do not pair up', () => {
    expect(toPdfUri('https://x.example/a)b')).toBe('https://x.example/a%29b');
    expect(toPdfUri('https://x.example/a(b')).toBe('https://x.example/a%28b');
    expect(toPdfUri('https://x.example/)a(')).toBe('https://x.example/%29a%28');
  });
  it('writes a backslash as the browser reads it, and escapes it in a mail link', () => {
    expect(toPdfUri('https://x.example/a\\b')).toBe('https://x.example/a/b');
    expect(toPdfUri('mailto:a\\b@c.com')).toBe('mailto:a%5Cb@c.com');
  });
  it('encodes letters outside ASCII, the host as the network names it', () => {
    expect(toPdfUri('https://x.example/é日')).toBe('https://x.example/%C3%A9%E6%97%A5');
    expect(toPdfUri('https://bücher.example/')).toBe('https://xn--bcher-kva.example/');
    expect(toPdfUri('https://é)')).toMatch(/^[\x20-\x7e]+$/);
  });
});
