// specs/multi-repo-workspace: starting above the repos, which repos belong, and one spec for all of them.

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { findWorkspace } from '../src/server/git/workspace.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { specFile } from '../src/shared/home.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { initRepo, tempWorkspace, waitFor } from './helpers.ts';

type Scope = { after: (fn: () => Promise<void> | void) => void };

const SPEC = `---
id: links
title: Links
owner: maya
sources:
  - conversation
retired: []
---
# Links

## Purpose
Export a team's links.

## Scope
**In:** export. **Out:** import.
**Anti-goals:** dropped rows.

## Requirements

### Requirement: R1 Export
The export service SHALL include one row per active link.

#### Scenario: S1 Two links
- **GIVEN** a team with 2 active links
- **WHEN** an admin exports the team
- **THEN** the report has 2 data rows

## Code
Not built yet.

## Decisions
None yet.

## Open questions
None yet.
`;

const CLI = path.resolve(import.meta.dirname, '../src/server/cli.ts');
const ARGS = ['--import', import.meta.resolve('tsx'), CLI];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const factree = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [...ARGS, ...args], { cwd, encoding: 'utf8', env: { ...process.env, FACTREE_RUNTIME: 'fake' } });

const endings = new WeakMap<Scope, (() => Promise<void> | void)[]>();

/** Do this when the test is over, the last one first: what runs in a folder ends before the folder goes. */
function atEnd(t: Scope, fn: () => Promise<void> | void): void {
  const fns = endings.get(t) ?? [];
  if (fns.length === 0) {
    t.after(async () => {
      for (const each of fns.reverse()) await each();
    });
  }
  fns.push(fn);
  endings.set(t, fns);
}

function workspace(t: Scope, names: string[]): string {
  const { root, cleanup } = tempWorkspace(names);
  atEnd(t, cleanup);
  return root;
}

function saveSpec(root: string): void {
  mkdirSync(path.dirname(path.join(root, specFile('links'))), { recursive: true });
  writeFileSync(path.join(root, specFile('links')), SPEC);
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** `factree --no-open` in this folder, once it says where it listens. `stop` ends it and waits until it has. */
async function started(t: Scope, cwd: string): Promise<{ output: string; url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [...ARGS, '--no-open', '--no-pr', '--port', String(await freePort())], { cwd, env: { ...process.env, FACTREE_RUNTIME: 'fake', FACTREE_FAKE_STEP_MS: '5' } });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async () => {
    child.kill('SIGINT');
    await exited;
  };
  atEnd(t, stop);
  let output = '';
  await new Promise<void>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('runtime fake')) resolve();
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    void exited.then(() => reject(new Error(`factree ended: ${output}`)));
  });
  return { output, url: /http:\/\/localhost:\d+/.exec(output)![0], stop };
}

const names = async (root: string) => (await (await findWorkspace(root))!.repos()).map((repo) => repo.name);

test('started above three repos, it serves them together and leaves each as it was [R1.S1]', async (t) => {
  const root = workspace(t, ['infra', 'backend', 'frontend']);
  const state = () => ['backend', 'frontend', 'infra'].map((name) => [readFileSync(path.join(root, name, '.git/info/exclude'), 'utf8'), git(path.join(root, name), 'status', '--porcelain', '-uall')]);
  const before = state();
  const { output, url } = await started(t, root);
  assert.ok(output.includes(`factree · ${path.basename(root)}\n  repos backend, frontend, infra\n`), output);
  assert.ok(existsSync(path.join(root, '.factree')));
  for (const name of ['backend', 'frontend', 'infra']) assert.ok(!existsSync(path.join(root, name, '.factree')), name);
  assert.deepEqual(state(), before);

  const meta = async () => (await (await fetch(`${url}/api/meta`)).json()) as { repo: string; repos: string[] | null };
  assert.deepEqual([(await meta()).repo, (await meta()).repos], [path.basename(root), ['backend', 'frontend', 'infra']]);
  initRepo(path.join(root, 'mobile'));
  assert.deepEqual((await meta()).repos, ['backend', 'frontend', 'infra', 'mobile']);
});

test('with no repo here or directly below, nothing starts and nothing is made [R1.S2]', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-none-')));
  atEnd(t, () => rmSync(root, { recursive: true, force: true }));
  initRepo(path.join(root, 'libs/shared'));
  for (const args of [['--no-open'], ['check']]) {
    const { status, stderr } = factree(root, ...args);
    assert.equal(status, 1);
    assert.match(stderr, /No git repository here or in a folder directly below\. Run factree from a repo, or from a folder that holds repos\./);
  }
  assert.ok(!existsSync(path.join(root, '.factree')));
});

test('started inside one of the repos, it serves that repo alone [R1.S3]', async (t) => {
  const root = workspace(t, ['backend', 'frontend']);
  saveSpec(root);
  const backend = path.join(root, 'backend');
  const app = await createApp({ repoRoot: backend, runtime: new FakeRuntime(), permissionMode: 'acceptEdits', webRoot: path.join(root, 'no-web'), pullRequests: false });
  atEnd(t, () => app.close());
  assert.ok(existsSync(path.join(backend, '.factree')));
  assert.deepEqual(projectSpecs(app.log.since(0)).specs, []);
  const { root: served, multi } = (await findWorkspace(path.join(backend, '.git/..')))!;
  assert.deepEqual([served, multi, await names(backend)], [backend, false, ['']]);
});

test('check and approve work from the root folder [R1.S4, R1.S5]', async (t) => {
  const root = workspace(t, ['backend', 'frontend']);
  saveSpec(root);
  const checked = factree(root, 'check', 'links');
  assert.match(checked.stdout, /^links: 1 requirements, 1 scenarios · ready to approve/);
  assert.equal(checked.status, 0);

  const running = await started(t, root);
  const approved = factree(root, 'approve', 'links');
  assert.match(approved.stdout, /^Approved links/);
  assert.equal(approved.status, 0);
  await running.stop();
});

test('only folders directly below with their own git directory belong [R2.S1]', async (t) => {
  const root = workspace(t, ['backend', 'frontend']);
  mkdirSync(path.join(root, 'docs'));
  writeFileSync(path.join(root, 'notes.md'), 'notes\n');
  initRepo(path.join(root, 'libs/shared'));
  symlinkSync(path.join(root, 'libs/shared'), path.join(root, 'shared'));
  initRepo(path.join(root, '.factree'));
  assert.deepEqual(await names(root), ['backend', 'frontend']);
  assert.deepEqual(await (await findWorkspace(root))!.leftOut(), []);
});

test('a repo with no commits and a second checkout are left out, and it says why [R2.S2, R2.S3]', async (t) => {
  const root = workspace(t, ['backend']);
  initRepo(path.join(root, 'mobile'), false);
  git(path.join(root, 'backend'), 'worktree', 'add', '-q', '-b', 'hotfix', path.join(root, 'backend-hotfix'));
  mkdirSync(path.join(root, 'docs'));
  execFileSync('git', ['init', '-q', '--separate-git-dir', path.join(root, 'docs', 'elsewhere'), path.join(root, 'moved')], { stdio: 'pipe' });
  const { output } = await started(t, root);
  assert.match(output, /\n {2}repos backend\n/);
  assert.match(output, /mobile left out: it has no commits yet\n/);
  assert.match(output, /backend-hotfix left out: it is a worktree of another repo\n/);
  assert.match(output, /moved left out: its git directory is elsewhere\n/);
  git(path.join(root, 'backend'), 'worktree', 'remove', path.join(root, 'backend-hotfix'));
});

test('a root whose only repos have no commits starts, and an agent there is refused with the reason', async (t) => {
  const root = workspace(t, []);
  initRepo(path.join(root, 'mobile'), false);
  const app = await createApp({ repoRoot: root, runtime: new FakeRuntime(), permissionMode: 'acceptEdits', webRoot: path.join(root, 'no-web'), pullRequests: false });
  atEnd(t, () => app.close());
  await assert.rejects(app.lanes.start('Write', { role: 'spec', inPlace: '.factree/specs' }), /No repo in this folder has a commit yet/);
});

test('a spec writer works in the root folder and can change no repo [R3.S1, R3.S2]', async (t) => {
  const root = workspace(t, ['backend', 'frontend']);
  const requests: SessionRequest[] = [];
  const fake = new FakeRuntime();
  const runtime: Runtime = { name: 'fake', run: (request) => (requests.push(request), fake.run(request)) };
  const app = await createApp({ repoRoot: root, runtime, permissionMode: 'acceptEdits', webRoot: path.join(root, 'no-web'), pullRequests: false });
  atEnd(t, () => app.close());
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const post = (url: string, body: unknown) => fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const { laneId } = (await (await post('/api/specs', { request: 'Link report' })).json()) as { laneId: string };
  const asked = await waitFor(app.log, (event) => event.type === 'question.asked');
  assert.ok(asked.type === 'question.asked');
  const writer = requests[0]!;
  assert.equal(writer.cwd, root);
  assert.equal((await writer.beforeEdit(path.join(root, 'backend/README.md'))).proceed, false);
  assert.equal((await writer.beforeEdit(path.join(root, specFile('link-report')))).proceed, true);
  if (writer.shell) for (const name of ['backend', 'frontend']) assert.ok(writer.shell.protected.includes(path.join(root, name)), name);

  await post(`/api/lanes/${laneId}/questions/${asked.data.questionId}`, { answer: 'retry once' });
  await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'lane.finished');
  await waitFor(app.log, (event) => event.type === 'spec.loaded');
  // The planner follows by itself, in the same folder.
  await waitFor(app.log, (event) => event.type === 'spec.planned');
  assert.equal(requests[1]!.cwd, root);
  assert.ok(existsSync(path.join(root, specFile('link-report'))));
  assert.equal(projectSpecs(app.log.since(0)).specs[0]?.id, 'link-report');
  for (const name of ['backend', 'frontend']) {
    assert.equal(git(path.join(root, name), 'status', '--porcelain', '-uall'), '');
    assert.equal(readFileSync(path.join(root, name, 'README.md'), 'utf8'), '# test\n');
  }
});
