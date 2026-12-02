import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { describeTool } from '../src/server/runtime/describe-tool.ts';
import { readsSessionTemp } from '../src/server/runtime/session-temp.ts';

test('a read in the temp folder needs no asking; links out, other folders and other tools do [agent-prompts#R1]', async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-temp-')));
  const temp = path.join(base, 'claude-1');
  mkdirSync(temp);
  mkdirSync(`${temp}0`);
  for (const file of [path.join(temp, 'shot.png'), path.join(base, 'secret'), path.join(`${temp}0`, 'x')]) writeFileSync(file, '');
  symlinkSync(path.join(base, 'secret'), path.join(temp, 'link'));
  const reads = (file: string, tool = 'Read') => readsSessionTemp(tool, { file_path: file }, [temp]);

  assert.equal(await reads(path.join(temp, 'shot.png')), true);
  assert.equal(await reads(path.join(temp, 'link')), false, 'a link that leads out');
  assert.equal(await reads(`${temp}/../secret`), false);
  assert.equal(await reads(path.join(`${temp}0`, 'x')), false, 'a sibling with the same prefix');
  assert.equal(await reads(path.join(temp, 'missing')), false);
  assert.equal(await reads(path.join(temp, 'shot.png'), 'Write'), false);
  rmSync(base, { recursive: true, force: true });
});

test('a network request names its host [agent-prompts#R4]', () => {
  assert.equal(describeTool('SandboxNetworkAccess', { host: 'registry.npmjs.org' }, '/w'), 'network access · registry.npmjs.org');
});
