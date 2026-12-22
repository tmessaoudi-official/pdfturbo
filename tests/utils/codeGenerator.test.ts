/**
 * codeGenerator — bcid mapping and format lookup tests.
 * bwip-js is fully mocked (ESM namespace cannot be spied on).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CodeFormat } from '../../src/utils/codeGenerator';

// Must be called before any import that pulls in bwip-js — Vitest hoists vi.mock calls.
vi.mock('bwip-js/browser', () => ({
  toCanvas: vi.fn((canvas: HTMLCanvasElement) => {
    Object.defineProperty(canvas, 'width',  { configurable: true, writable: true, value: 600 });
    Object.defineProperty(canvas, 'height', { configurable: true, writable: true, value: 100 });
    return canvas;
  }),
}));

vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,STUB');

import * as bwipjs from 'bwip-js/browser';

beforeEach(() => { vi.mocked(bwipjs.toCanvas).mockClear(); });

// ── bcid lookup ───────────────────────────────────────────────────────────────

describe('generateCodeDataUrl — bcid lookup', () => {
  it('translates codabar format id to rationalizedCodabar encoder name', async () => {
    const { generateCodeDataUrl } = await import('../../src/utils/codeGenerator');
    await generateCodeDataUrl('codabar', 'A12345A');
    const calls = vi.mocked(bwipjs.toCanvas).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const opts = calls[0][1] as unknown as Record<string, unknown>;
    expect(opts['bcid']).toBe('rationalizedCodabar');
  });

  it('passes bcid unchanged when format id equals the bwip encoder name', async () => {
    const { generateCodeDataUrl } = await import('../../src/utils/codeGenerator');
    await generateCodeDataUrl('code128', 'ABC-123');
    const opts = vi.mocked(bwipjs.toCanvas).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(opts['bcid']).toBe('code128');
  });

});

// ── includetext default ───────────────────────────────────────────────────────

describe('generateCodeDataUrl — includetext default', () => {
  it('defaults to true for 1D formats', async () => {
    const { generateCodeDataUrl } = await import('../../src/utils/codeGenerator');
    await generateCodeDataUrl('code39', 'CODE39');
    const opts = vi.mocked(bwipjs.toCanvas).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(opts['includetext']).toBe(true);
  });

  it('defaults to false for 2D formats', async () => {
    const { generateCodeDataUrl } = await import('../../src/utils/codeGenerator');
    await generateCodeDataUrl('qrcode', 'https://example.com');
    const opts = vi.mocked(bwipjs.toCanvas).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(opts['includetext']).toBe(false);
  });

  it('BwipOptions.includetext=false overrides default for 1D', async () => {
    const { generateCodeDataUrl } = await import('../../src/utils/codeGenerator');
    await generateCodeDataUrl('code128', 'ABC', null, { includetext: false });
    const opts = vi.mocked(bwipjs.toCanvas).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(opts['includetext']).toBe(false);
  });
});

// ── getCodeFormat ─────────────────────────────────────────────────────────────

describe('getCodeFormat', () => {
  it('returns descriptor with correct bcid for codabar', async () => {
    const { getCodeFormat } = await import('../../src/utils/codeGenerator');
    const fmt = getCodeFormat('codabar');
    expect(fmt).not.toBeNull();
    expect((fmt as CodeFormat).bcid).toBe('rationalizedCodabar');
    expect((fmt as CodeFormat).label).toBe('Codabar');
    expect((fmt as CodeFormat).category).toBe('1d');
  });

  it('returns null for unknown format id', async () => {
    const { getCodeFormat } = await import('../../src/utils/codeGenerator');
    expect(getCodeFormat('nosuchformat')).toBeNull();
  });
});

// ── dataUriToBlobUrl ──────────────────────────────────────────────────────────

describe('dataUriToBlobUrl', () => {
  // What the function hands to the browser is the Blob, so the Blob is what these read: its type and its bytes. The
  // browser's own createObjectURL stays out of it (vitest's stand-in cannot read a Blob of jsdom 31.3, toolchain.md).
  let handed: Blob[] = [];
  beforeEach(() => {
    handed = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { handed.push(b as Blob); return `blob:test/${handed.length}`; });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['a PNG', 'data:image/png;base64,iVBORw0KGgo=', 'image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ['a JPEG', 'data:image/jpeg;base64,/9j/4AAQ', 'image/jpeg', [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]],
    ['no type: octet-stream', 'data:;base64,dGVzdA==', 'application/octet-stream', [0x74, 0x65, 0x73, 0x74]],
  ])('%s keeps its type and every byte', async (_name, uri, type, bytes) => {
    const { dataUriToBlobUrl } = await import('../../src/utils/codeGenerator');
    expect(dataUriToBlobUrl(uri)).toBe('blob:test/1');
    expect(handed).toHaveLength(1);
    expect(handed[0].type).toBe(type);
    expect([...new Uint8Array(await handed[0].arrayBuffer())]).toEqual(bytes);
  });
});
