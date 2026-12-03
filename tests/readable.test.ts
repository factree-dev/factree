import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readsWithin } from '../src/server/runtime/readable.ts';

test('reads and searches inside a readable folder need no asking; whatever leads out of it does [multi-repo-workspace#R5.S1]', async (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-readable-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = path.join(base, 'lane');
  const cwd = path.join(folder, 'frontend');
  for (const dir of [cwd, path.join(folder, 'backend/app'), path.join(base, 'lane-2')]) mkdirSync(dir, { recursive: true });
  for (const file of ['lane/backend/api.txt', 'lane-2/x', 'secret']) writeFileSync(path.join(base, file), '');
  symlinkSync(path.join(base, 'secret'), path.join(folder, 'backend/link'));
  symlinkSync(base, path.join(folder, 'backend/out'));
  const reads = (tool: string, input: Record<string, unknown>) => readsWithin(tool, input, cwd, [folder]);

  for (const [tool, input] of [
    ['Read', { file_path: '../backend/api.txt' }],
    ['Read', { file_path: path.join(folder, 'backend/api.txt') }],
    ['Grep', { pattern: '../../secret', path: '../backend' }],
    ['Grep', { pattern: 'x' }],
    ['Glob', { pattern: '../backend/**/*.txt' }],
    ['Glob', { pattern: '*.txt', path: folder }],
    ['Glob', { pattern: `${folder}/backend/*` }],
  ] as const) assert.equal(await reads(tool, input), true, `${tool} ${JSON.stringify(input)}`);

  for (const [tool, input] of [
    ['Read', { file_path: path.join(base, 'secret') }],
    ['Read', { file_path: '../backend/link' }],
    ['Read', { file_path: '../backend/out/secret' }],
    ['Read', { file_path: path.join(base, 'lane-2/x') }],
    ['Read', { file_path: '../backend/missing' }],
    ['Read', { file_path: '~/x' }],
    ['Read', {}],
    ['Grep', { pattern: 'x', path: base }],
    ['Glob', { pattern: '../../*' }],
    ['Glob', { pattern: '/*' }],
    ['Glob', { pattern: '*/../../../*' }],
    ['Glob', { pattern: '{../../secret,x}' }],
    ['Glob', { pattern: '../backend/out/*' }],
    ['Write', { file_path: '../backend/api.txt' }],
    ['Edit', { file_path: '../backend/api.txt' }],
    ['Bash', { command: 'cat ../backend/api.txt' }],
  ] as const) assert.equal(await reads(tool, input), false, `${tool} ${JSON.stringify(input)}`);
});
