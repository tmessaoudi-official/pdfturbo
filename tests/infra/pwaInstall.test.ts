/**
 * The app can be installed (mobile-editor-layout step 3). Until 2026-12-21 the manifest named `icon.svg`, a file at the
 * repository ROOT that no build step copies, so every deployed icon was a 404 and Chrome offered no install. A dev or
 * preview server hides it: both answer a missing path with index.html and status 200. So this reads the real files:
 * every icon the manifest names must exist under public/ and BE a PNG of the size it claims.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const cfg = readFileSync(resolve(ROOT, 'vite.config.ts'), 'utf8');
const html = new DOMParser().parseFromString(readFileSync(resolve(ROOT, 'index.html'), 'utf8'), 'text/html');

interface Icon { src: string; sizes: string; type: string; purpose: string }

function manifestIcons(): Icon[] {
  const block = /icons:\s*\[([\s\S]*?)\]/.exec(cfg)?.[1] ?? '';
  return [...block.matchAll(/\{([^}]*)\}/g)].map(([, body]) => {
    const field = (k: string): string => new RegExp(`${k}:\\s*'([^']*)'`).exec(body)?.[1] ?? '';
    return { src: field('src'), sizes: field('sizes'), type: field('type'), purpose: field('purpose') || 'any' };
  });
}

/** Width and height from the PNG header; throws on anything that is not a PNG. */
function pngSize(rel: string): string {
  const file = resolve(ROOT, 'public', rel.replace(/^\.?\//, ''));
  if (!existsSync(file)) throw new Error(`${rel} is not under public/, so the build never ships it`);
  const b = readFileSync(file);
  if (b.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error(`${rel} is not a PNG`);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

describe('the app is installable', () => {
  const icons = manifestIcons();

  it('ships every icon the manifest names, at the size it claims', () => {
    expect(icons.length).toBeGreaterThanOrEqual(3);
    for (const i of icons) {
      expect(i.type).toBe('image/png');
      expect(pngSize(i.src), i.src).toBe(i.sizes);
    }
  });

  it('offers the two sizes Chrome asks for, unmasked', () => {
    const any = icons.filter(i => i.purpose === 'any').map(i => i.sizes);
    expect(any).toContain('192x192');
    expect(any).toContain('512x512');
  });

  it('keeps the maskable icon apart: one file for both roles is either cropped or shrunk', () => {
    const maskable = icons.filter(i => i.purpose === 'maskable');
    expect(maskable.map(i => i.sizes)).toContain('512x512');
    expect(icons.some(i => i.purpose.includes(' '))).toBe(false);
    expect(icons.filter(i => i.purpose === 'any').map(i => i.src)).not.toContain(maskable[0].src);
  });

  it('gives iPhones a real home-screen icon (they ignore SVG and the manifest)', () => {
    const href = html.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? '';
    expect(pngSize(href)).toBe('180x180');
  });

  it('has a fixed identity, so a later start_url change is not a second app', () => {
    expect(/\bid:\s*'([^']*)'/.exec(cfg)?.[1]).toBe('/pdfturbo/');
  });
});
