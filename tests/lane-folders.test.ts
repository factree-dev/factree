// specs/multi-repo-workspace: a lane's folder in a workspace of several repos, and what may be changed in it.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { EventLog } from '../src/server/eventlog/store.ts';
import { findWorkspace } from '../src/server/git/workspace.ts';
import { removeFolder } from '../src/server/lanes/folders.ts';
import { LaneService, type LanePlan } from '../src/server/lanes/service.ts';
import { FAKE_FILE, FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest, SessionResult } from '../src/server/runtime/runtime.ts';
import { projectLine, type LaneView } from '../src/shared/lanes.ts';
import { workOf } from '../src/shared/work.ts';
import { tempRepo, tempWorkspace, waitFor } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const head = (cwd: string) => git(cwd, 'rev-parse', 'HEAD');

type Session = (request: SessionRequest) => Promise<SessionResult | void>;

/** A lane service above these repos, whose sessions do what the test says. */
async function factory(t: { after(fn: () => Promise<void>): void }, names: string[], maxLanes = 6) {
  const { root, cleanup } = tempWorkspace(names);
  const home = path.join(root, '.factree');
  mkdirSync(home);
  const log = new EventLog(path.join(home, 'events.db'));
  const workspace = (await findWorkspace(root))!;
  let session: Session = async () => {};
  const runtime: Runtime = { name: 'stub', run: async (request) => (await session(request)) ?? { ok: true } };
  const lanes = new LaneService({ log, runtime, repoRoot: root, workspace, home, baseRef: async () => null, maxLanes });
  t.after(async () => {
    lanes.stopAll();
    await lanes.idle();
    log.close();
    cleanup();
  });
  const view = (laneId: string): LaneView => projectLine(log.since(0)).lanes.find((lane) => lane.id === laneId)!;
  const start = async (plan: LanePlan, does: Session = async () => {}) => {
    session = does;
    return lanes.start('Do it', plan);
  };
  const run = async (plan: LanePlan, does?: Session): Promise<LaneView> => {
    const laneId = await start(plan, does);
    await lanes.ended(laneId);
    return view(laneId);
  };
  return { root, log, lanes, workspace, view, start, run };
}

const write = async (request: SessionRequest, file: string, text: string): Promise<void> => {
  const target = path.resolve(request.cwd, file);
  const verdict = await request.beforeEdit(target);
  assert.ok(verdict.proceed, verdict.proceed ? '' : verdict.reason);
  writeFileSync(target, text);
};

test('a task has every repo beside its own, with the build so far, and a branch in its own only [R5.S1, R5.S2]', async (t) => {
  const { root, run } = await factory(t, ['backend', 'frontend', 'infra']);
  const started = head(path.join(root, 'backend'));
  const first = await run({ taskId: 'T1', repo: 'backend' }, (request) => write(request, 'api.txt', 'v1\n'));
  assert.equal(first.state, 'landed');
  assert.deepEqual(first.changed, ['backend/api.txt']);
  assert.deepEqual(workOf(first), [{ repo: 'backend', branch: first.branch, base: started }]);

  // The person's checkout moves on: what the build started from stays known, and an untouched repo is as it is now.
  writeFileSync(path.join(root, 'infra/main.tf'), 'x\n');
  git(path.join(root, 'infra'), 'add', '.');
  git(path.join(root, 'infra'), 'commit', '-q', '-m', 'more');
  git(path.join(root, 'backend'), 'commit', '-q', '--allow-empty', '-m', 'more');

  let request: SessionRequest | undefined;
  const second = await run({ taskId: 'T2', repo: 'frontend', from: workOf(first) }, async (given) => {
    request = given;
    assert.equal(readFileSync(path.resolve(given.cwd, '../backend/api.txt'), 'utf8'), 'v1\n');
  });
  assert.equal(second.state, 'landed', second.error);
  assert.equal(request!.cwd, path.join(second.worktree, 'frontend'));
  assert.deepEqual(request!.readable, [second.worktree]);
  assert.match(request!.instructions, /\.\.\/backend, \.\.\/infra/);
  assert.equal(head(path.join(second.worktree, 'infra')), head(path.join(root, 'infra')));
  assert.equal(git(path.join(second.worktree, 'infra'), 'branch', '--show-current'), '');
  assert.equal(git(path.join(second.worktree, 'frontend'), 'branch', '--show-current'), second.branch);
  assert.equal(second.baseRef, head(path.join(root, 'frontend')));
  assert.deepEqual(second.repos!.map((repo) => [repo.name, repo.branch]), [['backend', ''], ['frontend', second.branch], ['infra', '']]);
  assert.equal(second.repos![0]!.base, started);

  assert.ok(!existsSync(path.join(root, 'backend/api.txt')));
  for (const name of ['backend', 'frontend', 'infra']) assert.equal(git(path.join(root, name), 'status', '--porcelain', '-uall'), '');
});

test('a verifier gets copies of the root files that are not hidden, and no branch anywhere [R5.S3]', async (t) => {
  const { root, run } = await factory(t, ['backend', 'frontend']);
  writeFileSync(path.join(root, 'docker-compose.yml'), 'services:\n');
  writeFileSync(path.join(root, '.env'), 'SECRET=1\n');
  symlinkSync('.env', path.join(root, 'env-link'));
  mkdirSync(path.join(root, 'docs'));
  let request: SessionRequest | undefined;
  const lane = await run({ role: 'verify' }, async (given) => {
    request = given;
    assert.equal((await given.beforeEdit(path.join(given.cwd, 'backend/README.md'))).proceed, false);
  });
  assert.equal(lane.state, 'landed', lane.error);
  assert.deepEqual(readdirSync(lane.worktree).sort(), ['backend', 'docker-compose.yml', 'frontend']);
  assert.equal(readFileSync(path.join(lane.worktree, 'docker-compose.yml'), 'utf8'), 'services:\n');
  assert.equal(request!.cwd, lane.worktree);
  assert.deepEqual([lane.branch, lane.baseRef, workOf(lane)], ['', '', []]);
  assert.equal(git(path.join(root, 'backend'), 'branch', '--format=%(refname:short)').includes('factree/'), false);
  if (request!.shell) assert.deepEqual(request!.shell, { writable: [], protected: [] });
});

test('a task cannot edit another repo, by any way that leads there [R6.S1]', async (t) => {
  const { root, run } = await factory(t, ['backend', 'frontend']);
  const lane = await run({ taskId: 'T2', repo: 'frontend' }, async (request) => {
    const folder = path.dirname(request.cwd);
    symlinkSync('../backend', path.join(request.cwd, 'way'));
    symlinkSync('../backend/not-there.txt', path.join(request.cwd, 'dangling'));
    const refused = [
      path.join(folder, 'backend/app/links.rb'),
      path.join(folder, 'notes.md'),
      path.join(root, 'backend/README.md'),
      path.join(root, 'frontend/README.md'),
      path.join(request.cwd, 'way/README.md'),
      path.join(request.cwd, 'dangling'),
    ];
    for (const file of refused) {
      const verdict = await request.beforeEdit(file);
      assert.ok(!verdict.proceed && /frontend only/.test(verdict.reason), file);
    }
    for (const file of ['README.md', 'new/deep/file.ts']) assert.ok((await request.beforeEdit(path.join(request.cwd, file))).proceed, file);
    if (request.shell) {
      assert.deepEqual(request.shell.writable, [path.join(root, 'frontend/.git')]);
      assert.ok(request.shell.protected.includes(path.join(folder, 'backend')));
      assert.ok(!request.shell.protected.includes(request.cwd));
    }
  });
  assert.equal(lane.state, 'landed', lane.error);
  assert.equal(readFileSync(path.join(lane.worktree, 'backend/README.md'), 'utf8'), '# test\n');
});

test('a build lane with no task may change every repo, and its work is committed in each', async (t) => {
  const { root, run } = await factory(t, ['backend', 'frontend', 'infra']);
  const built = await run({ taskId: 'T1', repo: 'backend' }, (request) => write(request, 'api.txt', 'v1\n'));
  const fix = await run({ from: workOf(built) }, async (request) => {
    assert.match(request.instructions, /Factree commits your work in every repo/);
    assert.equal(request.readable, undefined);
    await write(request, 'backend/api.txt', 'v2\n');
    await write(request, 'frontend/page.txt', 'page\n');
    const verdict = await request.beforeEdit(path.join(request.cwd, 'notes.md'));
    assert.ok(!verdict.proceed && /backend, frontend, infra/.test(verdict.reason));
    if (request.shell) assert.deepEqual(request.shell.writable, ['backend', 'frontend', 'infra'].map((name) => path.join(root, name, '.git')));
  });
  assert.equal(fix.state, 'landed', fix.error);
  assert.deepEqual(fix.changed, ['backend/api.txt', 'frontend/page.txt']);
  assert.equal(git(path.join(root, 'backend'), 'show', `${fix.branch}:api.txt`), 'v2');
  assert.equal(git(path.join(root, 'frontend'), 'show', `${fix.branch}:page.txt`), 'page');
  assert.equal(git(path.join(root, 'infra'), 'rev-parse', fix.branch), head(path.join(root, 'infra')));
});

test('a repo that is gone fails the lane that needs it, and only that one', async (t) => {
  const { root, lanes, run, start, view, log } = await factory(t, ['backend', 'frontend', 'infra'], 1);
  const built = await run({ taskId: 'T1', repo: 'backend' }, (request) => write(request, 'api.txt', 'v1\n'));

  // Queued while frontend is there, and gone when the slot comes.
  let release = () => {};
  const first = await start({ taskId: 'T2', repo: 'backend' }, () => new Promise<void>((resolve) => (release = resolve)));
  const second = await start({ taskId: 'T3', repo: 'frontend' });
  await waitFor(log, (event) => event.laneId === second && event.type === 'lane.queued');
  renameSync(path.join(root, 'frontend'), path.join(root, '..', `${path.basename(root)}-moved`));
  t.after(async () => execFileSync('rm', ['-rf', path.join(root, '..', `${path.basename(root)}-moved`)]));
  release();
  await lanes.ended(first);
  await lanes.ended(second);
  assert.deepEqual([view(second).state, view(second).error], ['failed', 'frontend is no longer in the workspace']);
  await assert.rejects(start({ taskId: 'T3', repo: 'frontend' }), /frontend is no longer in the workspace/);

  // A task whose own repo is there goes on without one that the build had work in; a verifier and a fix do not.
  const work = [...workOf(built), { repo: 'frontend', branch: 'factree/x', base: 'x' }];
  const third = await run({ taskId: 'T4', repo: 'infra', from: work });
  assert.equal(third.state, 'landed', third.error);
  assert.deepEqual(readdirSync(third.worktree).sort(), ['backend', 'infra']);
  for (const plan of [{ role: 'verify' as const }, {}]) await assert.rejects(start({ ...plan, from: work }), /frontend is no longer in the workspace/);
});

test('a branch namer gets an empty folder', async (t) => {
  const { root, run } = await factory(t, ['backend']);
  writeFileSync(path.join(root, 'notes.md'), 'x\n');
  const lane = await run({ role: 'name', from: 'factree/anything' });
  assert.equal(lane.state, 'landed', lane.error);
  assert.deepEqual([readdirSync(lane.worktree), lane.branch, lane.repos], [[], '', []]);
});

test('lanes that meet on a file take over the work of the first in every repo they share', async (t) => {
  const { root, lanes, start, view, log } = await factory(t, ['backend', 'frontend']);
  let release = () => {};
  const first = await start({}, async (request) => {
    await write(request, 'backend/shared.txt', 'first\n');
    await write(request, 'frontend/page.txt', 'first\n');
    await new Promise<void>((resolve) => (release = resolve));
  });
  await waitFor(log, (event) => event.laneId === first && event.type === 'lane.created');
  while (!existsSync(path.join(view(first).worktree, 'frontend/page.txt'))) await new Promise((resolve) => setTimeout(resolve, 5));

  // The same name in the other repo is another file.
  const second = await start({}, async (request) => {
    assert.ok((await request.beforeEdit(path.join(request.cwd, 'frontend/shared.txt'))).proceed);
    const verdict = await request.beforeEdit(path.join(request.cwd, 'backend/shared.txt'));
    assert.ok(!verdict.proceed && /just landed changes to backend\/shared\.txt/.test(verdict.reason));
    appendFileSync(path.join(request.cwd, 'backend/shared.txt'), 'second\n');
  });
  const held = await waitFor(log, (event) => event.laneId === second && event.type === 'collision.detected');
  assert.ok(held.type === 'collision.detected' && held.data.file === 'backend/shared.txt');
  release();
  await lanes.ended(second);
  assert.equal(view(second).state, 'landed', view(second).error);
  assert.deepEqual(view(second).changed, ['backend/shared.txt'], 'the first lane’s work is not counted as its own');
  assert.equal(git(path.join(root, 'backend'), 'show', `${view(second).branch}:shared.txt`), 'first\nsecond');
  assert.equal(git(path.join(root, 'frontend'), 'show', `${view(second).branch}:page.txt`), 'first');
});

test('a folder is removed from every repo, with its branches and nothing else', async (t) => {
  const { root, workspace, run } = await factory(t, ['backend', 'frontend']);
  git(path.join(root, 'backend'), 'branch', 'try');
  const lane = await run({}, (request) => write(request, 'backend/api.txt', 'v1\n'));
  await removeFolder(workspace, { ...lane, worktree: root });
  assert.ok(existsSync(path.join(root, 'backend/README.md')), 'never the root folder itself');
  await removeFolder(workspace, lane);
  assert.ok(!existsSync(lane.worktree));
  assert.deepEqual(git(path.join(root, 'backend'), 'branch', '--format=%(refname:short)').split('\n'), ['main', 'try']);
  assert.equal(git(path.join(root, 'frontend'), 'branch', '--format=%(refname:short)'), 'main');
  for (const name of ['backend', 'frontend']) assert.equal(git(path.join(root, name), 'worktree', 'list').split('\n').length, 1);
  await removeFolder(workspace, lane);
});

test('in a single repo the folder is the worktree, also when the work to start from is given by repo [R13.S1]', async (t) => {
  const repo = tempRepo();
  const home = path.join(repo.root, '.factree');
  mkdirSync(home);
  const log = new EventLog(path.join(home, 'events.db'));
  const requests: SessionRequest[] = [];
  const lanes = new LaneService({ log, runtime: { name: 'stub', run: async (request) => (requests.push(request), { ok: true }) }, repoRoot: repo.root, home, baseRef: async () => head(repo.root) });
  t.after(async () => (await lanes.idle(), log.close(), repo.cleanup()));
  const first = await lanes.start('One', {});
  await lanes.ended(first);
  const second = await lanes.start('Two', { from: [{ repo: '', branch: `factree/${first}`, base: '' }] });
  await lanes.ended(second);
  const lane = projectLine(log.since(0)).lanes[1]!;
  assert.deepEqual([lane.state, lane.worktree, lane.branch, lane.baseRef, lane.repos, lane.repo], ['landed', path.join(home, 'worktrees', second), `factree/${second}`, head(repo.root), undefined, undefined]);
  assert.deepEqual([requests[1]!.cwd, requests[1]!.readable], [lane.worktree, undefined]);
  assert.match(requests[1]!.instructions, /You are in your own git worktree on branch factree\/lane-2/);
  await removeFolder((await findWorkspace(repo.root))!, lane);
  assert.ok(!existsSync(lane.worktree));
  assert.equal(git(repo.root, 'branch', '--list', lane.branch), '');
});

test('the scripted agent works across repos: it changes a file inside one of them', async (t) => {
  const { run } = await factory(t, ['backend', 'frontend']);
  const lane = await run({}, (request) => new FakeRuntime().run({ ...request, askPermission: async () => true }));
  assert.equal(lane.state, 'landed', lane.error);
  assert.deepEqual(lane.changed, [`backend/${FAKE_FILE}`]);
});
