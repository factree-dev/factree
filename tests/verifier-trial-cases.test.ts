import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { readCases, type TrialCase } from '../src/server/verify/trial/cases.ts';
import { makeTrialRepo, removeTrialRepo } from '../src/server/verify/trial/repo.ts';
import { tempRepo } from './helpers.ts';

const SPEC = `---
title: Case
---
# Case

## Requirements

### Requirement: R1 Reading
The tool SHALL read.

#### Scenario: S1 Reads
- **WHEN** run
- **THEN** it reads

#### Scenario: S2 Exit code
- **WHEN** run
- **THEN** it exits 0
`;

const PATCH = `--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # test
+planted
`;

const BAD_PATCH = `--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-a line README.md does not have
+changed
`;

let repo: { root: string; cleanup: () => void };
let folder: string;
let commit: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function writeCase(root: string, name: string, files: { json?: unknown; spec?: string; patch?: string }): void {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  if (files.json !== undefined) writeFileSync(path.join(dir, 'case.json'), typeof files.json === 'string' ? files.json : JSON.stringify(files.json));
  if (files.spec !== undefined) writeFileSync(path.join(dir, 'spec.md'), files.spec);
  if (files.patch !== undefined) writeFileSync(path.join(dir, 'mutation.patch'), files.patch);
}

before(() => {
  repo = tempRepo();
  // A file the commit tracks although its own .gitignore names it.
  writeFileSync(path.join(repo.root, '.gitignore'), 'kept.log\n');
  writeFileSync(path.join(repo.root, 'kept.log'), 'tracked\n');
  git(repo.root, 'add', '.gitignore');
  git(repo.root, 'add', '-f', 'kept.log');
  git(repo.root, 'commit', '-q', '-m', 'second');
  commit = git(repo.root, 'rev-parse', 'HEAD');
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-trial-folder-')));
});

after(() => {
  repo.cleanup();
  rmSync(folder, { recursive: true, force: true });
});

test('cases are read in name order, as mutants or controls [verifier-trial#R4]', async () => {
  const root = path.join(folder, 'good');
  writeCase(root, 'b', { json: { commit, breaks: [] }, spec: SPEC });
  writeCase(root, 'a', { json: { commit, breaks: ['R1.S2'] }, spec: SPEC, patch: PATCH });
  writeCase(root, 'c', { json: { commit, breaks: [] }, spec: SPEC, patch: PATCH });
  mkdirSync(path.join(root, 'results', 'a'), { recursive: true });
  writeFileSync(path.join(root, 'results.json'), '{}');

  const cases = (await readCases(root, repo.root)) as TrialCase[];

  assert.deepEqual(
    cases.map((one) => [one.name, one.kind, one.patch]),
    [
      ['a', 'mutant', path.join(root, 'a', 'mutation.patch')],
      ['b', 'control', null],
      ['c', 'mutant', path.join(root, 'c', 'mutation.patch')],
    ],
  );
  assert.deepEqual(cases[0], { name: 'a', dir: path.join(root, 'a'), kind: 'mutant', commit, breaks: ['R1.S2'], specText: SPEC, patch: path.join(root, 'a', 'mutation.patch') });
});

test('a folder with nothing in it, or none at all, has no cases [verifier-trial#R4]', async () => {
  const root = path.join(folder, 'empty');
  mkdirSync(root);
  assert.deepEqual(await readCases(root, repo.root), []);
  assert.deepEqual(await readCases(path.join(folder, 'nowhere'), repo.root), []);
});

test('a case that cannot be run is skipped with its reason [verifier-trial#R4.S2]', async () => {
  const root = path.join(folder, 'bad');
  const unknown = '0'.repeat(40);
  writeCase(root, '1-empty', {});
  writeCase(root, '2-broken', { json: '{ nope', spec: SPEC });
  writeCase(root, '3-shape', { json: { commit }, spec: SPEC });
  writeCase(root, '4-no-spec', { json: { commit, breaks: [] } });
  writeCase(root, '5-no-scenarios', { json: { commit, breaks: [] }, spec: '# Nothing\n' });
  writeCase(root, '6-no-such-scenario', { json: { commit: unknown, breaks: ['R9.S9'] }, spec: SPEC });
  writeCase(root, '7-no-patch', { json: { commit: unknown, breaks: ['R1.S1'] }, spec: SPEC });
  writeCase(root, '8-no-commit', { json: { commit: unknown, breaks: [] }, spec: SPEC });

  assert.deepEqual(await readCases(root, repo.root), [
    { name: '1-empty', skipped: 'case.json is missing or not valid JSON' },
    { name: '2-broken', skipped: 'case.json is missing or not valid JSON' },
    { name: '3-shape', skipped: 'case.json is missing or not valid JSON' },
    { name: '4-no-spec', skipped: 'spec.md is missing or has no scenarios' },
    { name: '5-no-scenarios', skipped: 'spec.md is missing or has no scenarios' },
    { name: '6-no-such-scenario', skipped: 'breaks names R9.S9, which spec.md does not have' },
    { name: '7-no-patch', skipped: 'a mutant needs a mutation.patch' },
    { name: '8-no-commit', skipped: `unknown commit ${unknown}` },
  ]);
});

test('the trial repo is one commit of the patched files, with no remote and none of the answers [verifier-trial#R1.S2, R2.S2]', async () => {
  const root = path.join(folder, 'repo');
  writeCase(root, 'a', { json: { commit, breaks: ['R1.S2'] }, spec: SPEC, patch: PATCH });
  const [trialCase] = (await readCases(root, repo.root)) as TrialCase[];
  const status = git(repo.root, 'status', '--porcelain');

  const made = await makeTrialRepo(repo.root, trialCase!);
  assert.ok('dir' in made);
  try {
    assert.equal(made.dir, realpathSync(made.dir));
    assert.ok(path.basename(made.dir).startsWith('factree-trial-a-'));
    assert.match(git(made.dir, 'log', '--oneline'), /^\w+ build$/);
    assert.equal(git(made.dir, 'remote'), '');
    assert.equal(git(made.dir, 'status', '--porcelain'), '');
    assert.equal(readFileSync(path.join(made.dir, 'README.md'), 'utf8'), '# test\nplanted\n');
    assert.deepEqual(git(made.dir, 'ls-files').split('\n'), ['.gitignore', 'README.md', 'kept.log']);
    assert.deepEqual(readdirSync(made.dir).sort(), ['.git', '.gitignore', 'README.md', 'kept.log']);
    assert.equal(existsSync(`${made.dir}.tar`), false);
    assert.equal(git(repo.root, 'status', '--porcelain'), status);
  } finally {
    await removeTrialRepo(made.dir);
  }
  assert.equal(existsSync(made.dir), false);
});

test('a patch that does not apply skips the case and leaves no folder [verifier-trial#R4.S1]', async () => {
  const root = path.join(folder, 'unapplied');
  writeCase(root, 'unapplied-case', { json: { commit, breaks: ['R1.S1'] }, spec: SPEC, patch: BAD_PATCH });
  const [trialCase] = (await readCases(root, repo.root)) as TrialCase[];

  assert.deepEqual(await makeTrialRepo(repo.root, trialCase!), { skipped: `mutation.patch does not apply to ${commit}` });
  assert.deepEqual(
    readdirSync(tmpdir()).filter((name) => name.startsWith('factree-trial-unapplied-case-')),
    [],
  );
});
