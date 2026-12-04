// specs/npm-release: the release's tag must name package.json's version (R2).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const version: string = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;

function run(...args: string[]) {
  const r = spawnSync('bash', ['scripts/release-version.sh', ...args], { cwd: root, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('npm-release#R2.S1 a tag of v and the version passes', () => {
  assert.equal(run(`v${version}`).code, 0);
});

test('npm-release#R2.S2 a tag naming another version fails and says so', () => {
  const r = run('v999.0.0');
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`^tag v999\\.0\\.0 does not match package\\.json version ${version.replace(/\./g, '\\.')}$`, 'm'));
});

test('npm-release#R2.S3 a tag without the v fails', () => {
  const r = run(version);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes(`tag ${version} does not match package.json version ${version}`));
});

test('npm-release#R2.S4 no tag prints the usage', () => {
  const r = run();
  assert.equal(r.code, 2);
  assert.match(r.out, /^usage: release-version\.sh <tag>/);
});
