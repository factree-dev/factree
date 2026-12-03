// specs/multi-repo-workspace R7: one build across the repos of a workspace. A scripted runtime plays the planner,
// the task agents and the verifier; no model is called.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { isLive, projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { workOf } from '../src/shared/work.ts';
import { tempWorkspace } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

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
List a team's links.

## Scope
**In:** a list. **Out:** import.
**Anti-goals:** dropped rows.

## Requirements

### Requirement: R1 List
The service SHALL list the links of a team.

#### Scenario: S1 Two links
- **GIVEN** a team with 2 links
- **WHEN** the list is opened
- **THEN** it has 2 rows
`;

const DESIGN = '## Approach\nBuild it.\n\n## Patterns followed\n- New code sits beside `backend/README.md`.\n\n## Decisions\n- One task per file.\n';

interface Task {
  touches: string;
  dependsOn?: string;
}

/** T1 and T2 in backend, T3 in frontend, none waiting for another. */
const THREE: Record<string, Task> = { T1: { touches: 'backend/one.txt' }, T2: { touches: 'backend/two.txt' }, T3: { touches: 'frontend/three.txt' } };

interface Play {
  tasks: Record<string, Task>;
  /** What an agent does in its working copy, by task id or `fix`. Default: it writes `<id>.txt`. */
  does?: Record<string, (request: SessionRequest) => void | Promise<void>>;
  /** Agents that wait until they are let go. */
  held?: string[];
  /** What the verifier rules, run by run. Default: pass. */
  verdicts?: ('pass' | 'fail')[];
  maxLanes?: number;
}

async function world(t: { after: (fn: () => Promise<void>) => void }, play: Play) {
  const { root, cleanup } = tempWorkspace(['backend', 'frontend', 'infra']);
  mkdirSync(path.join(root, specFolder('links')), { recursive: true });
  writeFileSync(path.join(root, specFile('links')), SPEC);
  const sessions: { kind: string; request: SessionRequest }[] = [];
  const gates = new Map((play.held ?? []).map((id) => [id, Promise.withResolvers<void>()]));
  const runtime: Runtime = {
    name: 'scripted',
    async run(request) {
      const lent = (name: string) => request.tools?.find((tool) => tool.name === name);
      const kind = lent('check_plan') ? 'plan' : lent('report_scenario') ? 'verify' : (/^Build (T\d+) · /.exec(request.prompt)?.[1] ?? 'fix');
      sessions.push({ kind, request });
      if (kind === 'plan') {
        writeFileSync(path.join(root, specFile('links', 'design.md')), DESIGN);
        const blocks = Object.entries(play.tasks).map(([id, task]) => `## ${id} · Task ${id}\ncovers: R1.S1\ntouches: ${task.touches}\ndepends_on: ${task.dependsOn ?? ''}\n`);
        writeFileSync(path.join(root, specFile('links', 'tasks.md')), blocks.join('\n'));
        return { ok: true };
      }
      if (kind === 'verify') {
        await lent('report_scenario')!.handle({ scenario: 'R1.S1', status: play.verdicts?.shift() ?? 'pass', method: 'scripted', detail: '1 done' });
        return { ok: true };
      }
      await (play.does?.[kind] ?? (() => writeFileSync(path.join(request.cwd, `${kind}.txt`), `${kind}\n`)))(request);
      const gate = gates.get(kind);
      if (gate && !request.signal.aborted) {
        request.signal.addEventListener('abort', () => gate.resolve(), { once: true });
        await gate.promise;
      }
      return { ok: !request.signal.aborted };
    },
  };
  const app = await createApp({ repoRoot: root, runtime, permissionMode: 'acceptEdits', webRoot: path.join(root, 'no-web'), pullRequests: false, maxLanes: play.maxLanes });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await app.close();
    cleanup();
  });
  const post = async (url: string): Promise<number> =>
    (await fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status;
  const spec = () => projectSpecs(app.log.since(0)).specs[0]!;
  const lanes = () => projectLine(app.log.since(0)).lanes;
  const until = async (what: string, holds: () => boolean) => {
    for (let waited = 0; waited < 10_000; waited += 10) {
      if (holds()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for: ${what}`);
  };
  app.approvals.approve('links', 'Test');
  await post('/api/specs/links/build');
  return {
    root,
    app,
    post,
    spec,
    lanes,
    until,
    letGo: (id: string) => gates.get(id)!.resolve(),
    count: (kind: string) => sessions.filter((session) => session.kind === kind).length,
    request: (kind: string) => sessions.findLast((session) => session.kind === kind)!.request,
    status: () => Object.fromEntries((spec().build?.tasks ?? []).map((task) => [task.id, task.status])),
    reason: (id: string) => spec().build!.tasks.find((task) => task.id === id)!.reason,
    work: () => Object.fromEntries(workOf(lanes().find((lane) => lane.id === spec().build!.headLaneId)!).map((work) => [work.repo, work])),
    quiet: async () => {
      await until('nothing running', () => !lanes().some(isLive));
      await app.settled();
      await until('nothing running', () => !lanes().some(isLive));
    },
    files: (repo: string, branch: string) => git(path.join(root, repo), 'ls-tree', '-r', '--name-only', branch).split('\n'),
  };
}

test('two repos: a branch in each holds its tasks, and one verifier sees the whole, once the last has landed [R7.S1, R7.S2]', async (t) => {
  const w = await world(t, { tasks: THREE, held: ['T3'] });
  const started = git(path.join(w.root, 'backend'), 'rev-parse', 'HEAD');
  await w.until('backend is done', () => w.status().T1 === 'built' && w.status().T2 === 'built');
  await w.app.settled();
  assert.deepEqual([w.status().T3, w.count('verify')], ['building', 0]);

  w.letGo('T3');
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
  assert.equal(w.count('verify'), 1);

  const work = w.work();
  assert.deepEqual(Object.keys(work).sort(), ['backend', 'frontend']);
  assert.equal(work.backend!.base, started);
  assert.deepEqual(w.files('backend', work.backend!.branch), ['README.md', 'T1.txt', 'T2.txt']);
  assert.deepEqual(w.files('frontend', work.frontend!.branch), ['README.md', 'T3.txt']);
  assert.equal(git(path.join(w.root, 'infra'), 'log', '--all', '--oneline').split('\n').length, 1);
  assert.equal(git(path.join(w.root, 'infra'), 'branch', '--format=%(refname:short)'), 'main');

  const verifier = w.request('verify');
  for (const file of ['backend/T1.txt', 'backend/T2.txt', 'frontend/T3.txt', 'infra/README.md']) assert.ok(existsSync(path.join(verifier.cwd, file)), file);
  for (const lane of w.lanes().filter((each) => each.role === 'build')) assert.ok(verifier.offLimits!.includes(lane.worktree));
  for (const name of ['backend', 'frontend', 'infra']) assert.equal(git(path.join(w.root, name), 'status', '--porcelain', '-uall'), '');
});

test('a task that depends on another repo finds its work beside it, and is briefed from its own repo [R5.S1]', async (t) => {
  let seen = '';
  const w = await world(t, {
    tasks: { T1: { touches: 'backend/api.txt' }, T2: { touches: 'frontend/src/page.txt', dependsOn: 'T1' } },
    does: {
      T1: ({ cwd }) => writeFileSync(path.join(cwd, 'api.txt'), 'v1\n'),
      T2: ({ cwd }) => {
        seen = readFileSync(path.join(cwd, '../backend/api.txt'), 'utf8');
      },
    },
  });
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
  assert.equal(seen, 'v1\n');
  assert.ok(!existsSync(path.join(w.root, 'backend/api.txt')));
  const { prompt, cwd } = w.request('T2');
  assert.equal(path.basename(cwd), 'frontend');
  assert.match(prompt, /^touches: src\/page\.txt$/m);
  assert.match(prompt, /changes the repo frontend and no other/);
  assert.match(prompt, /^- T1 · Task T1 \(in backend, covers R1\.S1\)$/m);
});

test('the same file name in two repos holds nobody [R6.S3]', async (t) => {
  const edit = async ({ cwd, beforeEdit }: SessionRequest) => {
    assert.ok((await beforeEdit(path.join(cwd, 'README.md'))).proceed);
    writeFileSync(path.join(cwd, 'README.md'), 'changed\n');
  };
  const w = await world(t, { tasks: { T1: { touches: 'backend/README.md' }, T2: { touches: 'frontend/README.md' } }, does: { T1: edit, T2: edit }, held: ['T1', 'T2'], maxLanes: 2 });
  await w.until('both at work', () => w.count('T1') === 1 && w.count('T2') === 1);
  assert.equal(w.lanes().filter((lane) => lane.role === 'build' && isLive(lane)).length, 2);
  w.letGo('T1');
  w.letGo('T2');
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
  assert.ok(!w.app.log.since(0).some((event) => event.type === 'collision.detected'));
});

test('work that does not combine is blamed on the task of the same repo', async (t) => {
  const write = (text: string) => ({ cwd }: SessionRequest) => writeFileSync(path.join(cwd, 'same.txt'), text);
  const w = await world(t, { tasks: THREE, does: { T1: write('one\n'), T2: write('two\n'), T3: write('three\n') }, held: ['T1', 'T2', 'T3'] });
  await w.until('all at work', () => w.count('T1') + w.count('T2') + w.count('T3') === 3);
  for (const [id, status] of [['T1', 'built'], ['T3', 'built'], ['T2', 'failed']] as const) {
    w.letGo(id);
    await w.until(`${id} ${status}`, () => w.status()[id] === status);
  }
  await w.quiet();
  assert.equal(w.reason('T2'), 'does not combine with T1');
  assert.equal(w.count('verify'), 0);
  assert.equal(git(path.join(w.root, 'backend'), 'show', `${w.work().backend!.branch}:same.txt`), 'one');
});

test('a repo that is gone fails its tasks, and the others are built; back again, a retry goes on [R7.S3]', async (t) => {
  const w = await world(t, {
    tasks: { T1: { touches: 'backend/one.txt' }, T2: { touches: 'backend/two.txt', dependsOn: 'T1' }, T3: { touches: 'frontend/three.txt', dependsOn: 'T1' }, T4: { touches: 'frontend/three.txt', dependsOn: 'T1' } },
    held: ['T1'],
  });
  await w.until('T1 at work', () => w.count('T1') === 1);
  const away = `${w.root}-frontend`;
  t.after(async () => rmSync(away, { recursive: true, force: true }));
  renameSync(path.join(w.root, 'frontend'), away);
  w.letGo('T1');
  await w.until('T2 built', () => w.status().T2 === 'built');
  await w.quiet();
  assert.deepEqual(w.status(), { T1: 'built', T2: 'built', T3: 'failed', T4: 'failed' });
  for (const id of ['T3', 'T4']) assert.equal(w.reason(id), 'frontend is no longer in the workspace');
  assert.deepEqual([w.count('T3'), w.count('verify')], [0, 0]);

  renameSync(away, path.join(w.root, 'frontend'));
  assert.equal(await w.post('/api/specs/links/tasks/T3/retry'), 201);
  await w.until('T3 built', () => w.status().T3 === 'built');
  assert.doesNotMatch(w.request('T3').prompt, /An earlier agent for this task/);
  assert.equal(await w.post('/api/specs/links/tasks/T4/retry'), 201);
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
});

test('a repo that goes while its agent works fails the task: its work is not counted as built', async (t) => {
  const w = await world(t, { tasks: THREE, held: ['T3'] });
  await w.until('backend is done', () => w.status().T1 === 'built' && w.status().T2 === 'built' && w.count('T3') === 1);
  const away = `${w.root}-frontend`;
  t.after(async () => rmSync(away, { recursive: true, force: true }));
  renameSync(path.join(w.root, 'frontend'), away);
  w.letGo('T3');
  await w.until('T3 failed', () => w.status().T3 === 'failed');
  await w.quiet();
  assert.equal(w.reason('T3'), 'frontend is no longer in the workspace');
  assert.equal(w.count('verify'), 0);
});

test('a scenario sent back is fixed on the work of every repo, and the whole is verified again [R7.S4]', async (t) => {
  const w = await world(t, {
    tasks: THREE,
    verdicts: ['fail', 'fail', 'pass'],
    does: {
      fix: async ({ cwd, beforeEdit }) => {
        for (const file of ['backend/T1.txt', 'backend/T2.txt', 'frontend/T3.txt']) assert.ok(existsSync(path.join(cwd, file)), file);
        for (const name of ['backend', 'frontend', 'infra']) {
          assert.ok((await beforeEdit(path.join(cwd, name, 'fix.txt'))).proceed, name);
          writeFileSync(path.join(cwd, name, 'fix.txt'), `${existsSync(path.join(cwd, name, 'fix.txt')) ? 'second' : 'first'}\n`);
        }
      },
    },
  });
  for (const run of [1, 2]) {
    await w.until(`verdict ${run}`, () => w.spec().run === run && !w.spec().verifying && w.spec().scenarios[0]!.status === 'fail');
    await w.quiet();
    assert.equal(await w.post('/api/specs/links/scenarios/R1.S1/rebuild'), 201);
  }
  await w.until('proved', () => w.spec().scenarios[0]!.status === 'pass' && !w.spec().verifying);
  await w.quiet();
  assert.deepEqual([w.count('fix'), w.count('verify')], [2, 3]);
  const fix = w.lanes().find((lane) => lane.id === w.spec().buildLaneId)!;
  assert.equal(fix.state, 'landed', fix.error);
  assert.deepEqual(w.files('backend', fix.branch), ['README.md', 'T1.txt', 'T2.txt', 'fix.txt']);
  assert.deepEqual(w.files('frontend', fix.branch), ['README.md', 'T3.txt', 'fix.txt']);
  assert.equal(git(path.join(w.root, 'infra'), 'show', `${fix.branch}:fix.txt`), 'second');
  // The base stays the commit the whole build started from, for telling which repos it changed.
  for (const work of workOf(fix)) if (work.repo !== 'infra') assert.equal(work.base, git(path.join(w.root, work.repo), 'rev-parse', 'HEAD'));
  for (const name of ['backend', 'frontend', 'infra']) assert.ok(existsSync(path.join(w.request('verify').cwd, name, 'fix.txt')), name);
});
