// specs/npm-release R2: a release's tag must name package.json's version.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/release-version.sh');

/** Runs the script in a folder whose package.json is at `version`, as a repo root would be. */
function run(version: string, args: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-version-'));
  try {
    mkdirSync(path.join(dir, 'scripts'));
    copyFileSync(SCRIPT, path.join(dir, 'scripts/release-version.sh'));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'factree', version }));
    const r = spawnSync('bash', ['scripts/release-version.sh', ...args], { cwd: dir, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('R2.S1 a tag of v and the version passes', () => {
  assert.equal(run('0.22.0', ['v0.22.0']).code, 0);
});

test('R2.S2 a tag naming another version fails and says so', () => {
  const r = run('0.22.0', ['v0.23.0']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^tag v0\.23\.0 does not match package\.json version 0\.22\.0$/m);
});

test('R2.S3 a tag without the v fails', () => {
  const r = run('0.22.0', ['0.22.0']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^tag 0\.22\.0 does not match package\.json version 0\.22\.0$/m);
});

test('R2.S4 no tag prints the usage and fails', () => {
  const r = run('0.22.0', []);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /usage: release-version\.sh <tag>/);
});

test('the repo root passes with its own version', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const r = spawnSync('bash', ['scripts/release-version.sh', `v${version}`], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
