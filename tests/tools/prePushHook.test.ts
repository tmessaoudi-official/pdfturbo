import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// The gate needs the Node that package.json's `engines` names. A shell can put an older one first (a cloud session's
// default is v22): the suite then hangs test by test instead of failing, and a push never ends (2026-12-22).
const HOOK = join(process.cwd(), '.githooks', 'pre-push');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function exe(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** Runs the real hook with fake `node`s and an `npm` that records which one it would run on. */
function run(first: string, other: string | null): { status: number | null; err: string; ran: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'pre-push-'));
  roots.push(root);
  const a = join(root, 'a'), b = join(root, 'b'), log = join(root, 'log');
  mkdirSync(a); mkdirSync(b); writeFileSync(log, '');
  exe(join(a, 'node'), `echo ${first}`);
  if (other) exe(join(b, 'node'), `echo ${other}`);
  exe(join(a, 'npm'), `echo "$* on $(node --version)" >> "${log}"`);
  const r = spawnSync('bash', [HOOK], {
    encoding: 'utf8',
    env: { PATH: `${a}:/usr/bin:/bin`, PDFTURBO_NODE_DIR: b },
  });
  return { status: r.status, err: r.stderr, ran: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
}

describe('.githooks/pre-push', () => {
  it('runs the three steps on the shell\'s own Node when it is new enough', () => {
    const r = run('v26.15.1', 'v27.0.0');
    expect(r.status).toBe(0);
    expect(r.ran).toEqual(['run type-check on v26.15.1', 'run lint on v26.15.1', 'run test on v26.15.1']);
  });

  it('an older Node first in PATH: the installed one that fits is used instead', () => {
    const r = run('v22.24.0', 'v26.15.1');
    expect(r.status).toBe(0);
    expect(r.ran).toEqual(['run type-check on v26.15.1', 'run lint on v26.15.1', 'run test on v26.15.1']);
  });

  it.each([['none installed', null], ['the other one is old too', 'v24.1.0']])('no Node that fits (%s): refuses, says why, runs nothing', (_n, other) => {
    const r = run('v22.24.0', other);
    expect(r.status).toBe(1);
    expect(r.err).toContain('needs Node 26');
    expect(r.err).toContain('v22.24.0');
    expect(r.ran).toEqual([]);
  });
});
