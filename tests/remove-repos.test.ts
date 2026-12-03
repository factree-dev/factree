// specs/multi-repo-workspace R11: discarding a build or deleting a spec clears up in every repo of the workspace.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { EventLog } from '../src/server/eventlog/store.ts';
import { findWorkspace } from '../src/server/git/workspace.ts';
import { Landing } from '../src/server/lanes/landing.ts';
import { LaneService, type LanePlan } from '../src/server/lanes/service.ts';
import type { SessionRequest } from '../src/server/runtime/runtime.ts';
import { SpecDeleter } from '../src/server/specs/deleter.ts';
import { SpecWatcher } from '../src/server/specs/watcher.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { projectLine, type LaneView } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { workOf } from '../src/shared/work.ts';
import { tempWorkspace } from './helpers.ts';

const REPOS = ['backend', 'frontend', 'infra'];
const LINKS = 'links';
const OTHER = 'other';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

/**
 * Two specs above three repos. `links` has a finished build: T1 in backend, T2 in frontend on top of it, and a
 * verifier of the whole. `other` has an agent in backend. The person has a branch `try` and an uncommitted change.
 */
async function built(t: { after(fn: () => Promise<void>): void }) {
  const { root, cleanup } = tempWorkspace(REPOS);
  const home = path.join(root, '.factree');
  mkdirSync(home);
  for (const id of [LINKS, OTHER]) {
    mkdirSync(path.join(root, specFolder(id)), { recursive: true });
    writeFileSync(path.join(root, specFile(id)), `---\nid: ${id}\ntitle: ${id}\n---\n# ${id}\n`);
  }
  git(path.join(root, 'backend'), 'branch', 'try');
  appendFileSync(path.join(root, 'backend/README.md'), 'mine\n');

  const log = new EventLog(path.join(home, 'events.db'));
  const workspace = (await findWorkspace(root))!;
  let session = async (_request: SessionRequest): Promise<void> => {};
  const lanes = new LaneService({ log, runtime: { name: 'stub', run: async (request) => (await session(request), { ok: true }) }, repoRoot: root, workspace, home, baseRef: async () => null });
  const watcher = new SpecWatcher(log, root);
  await watcher.scan();
  t.after(async () => {
    lanes.stopAll();
    await lanes.idle();
    watcher.stop();
    log.close();
    cleanup();
  });

  const view = (laneId: string): LaneView => projectLine(log.since(0)).lanes.find((lane) => lane.id === laneId)!;
  const run = async (plan: LanePlan): Promise<LaneView> => {
    session = async (request) => {
      if (plan.taskId) writeFileSync(path.join(request.cwd, `${plan.taskId}.txt`), 'work\n');
    };
    const laneId = await lanes.start('Do it', { specId: LINKS, ...plan });
    await lanes.ended(laneId);
    assert.equal(view(laneId).state, 'landed', view(laneId).error);
    return view(laneId);
  };
  const t1 = await run({ taskId: 'T1', buildNo: 1, repo: 'backend' });
  const t2 = await run({ taskId: 'T2', buildNo: 1, repo: 'frontend', from: workOf(t1) });
  const work = [...workOf(t1), ...workOf(t2)];
  const verifier = await run({ role: 'verify', verifies: t2.id, from: work });
  const other = await run({ specId: OTHER, taskId: 'T1', buildNo: 1, repo: 'backend' });
  for (const name of REPOS) assert.equal(worktrees(root, name), 5, 'the checkout and one worktree for each agent');

  /** Start a verifier that runs until it is stopped. Resolves once its session is running. */
  const verifying = async (): Promise<string> => {
    let started = () => {};
    const running = new Promise<void>((resolve) => (started = resolve));
    session = (request) =>
      new Promise((resolve) => {
        request.signal.addEventListener('abort', () => resolve());
        started();
      });
    const laneId = await lanes.start('Do it', { specId: LINKS, role: 'verify', verifies: t2.id, from: work });
    await running;
    return laneId;
  };
  return { root, log, lanes, view, run, verifying, t1, t2, verifier, other, landing: new Landing(log, workspace), deleter: new SpecDeleter(log, lanes, watcher, workspace) };
}

const worktrees = (root: string, name: string): number => git(path.join(root, name), 'worktree', 'list').split('\n').length;
const branches = (root: string, name: string): string[] => git(path.join(root, name), 'branch', '--format=%(refname:short)').split('\n').sort();

/** Only the other spec's agent is left, and everything of the person's. */
function onlyOtherIsLeft(root: string, other: LaneView): void {
  for (const name of REPOS) assert.equal(worktrees(root, name), 2, name);
  assert.deepEqual(branches(root, 'backend'), [other.branch, 'main', 'try']);
  assert.deepEqual([branches(root, 'frontend'), branches(root, 'infra')], [['main'], ['main']]);
  assert.deepEqual(readdirSync(path.join(root, '.factree/worktrees')), [other.id]);
  assert.equal(readFileSync(path.join(root, 'backend/README.md'), 'utf8'), '# test\nmine\n');
}

test('deleting a spec clears up in every repo, with its running agents, and leaves the rest alone [R11.S1]', async (t) => {
  const { root, log, verifying, deleter, other } = await built(t);
  await verifying();
  await deleter.delete(LINKS);
  assert.ok(!existsSync(path.join(root, specFolder(LINKS))));
  assert.ok(existsSync(path.join(root, specFile(OTHER))));
  assert.deepEqual(projectSpecs(log.since(0)).specs.map((spec) => spec.id), [OTHER]);
  onlyOtherIsLeft(root, other);
});

test('discarding a build removes every task and its verifiers from every repo, and no branch of the person [R11.S2]', async (t) => {
  const { root, view, landing, t1, t2, verifier, other } = await built(t);
  await landing.discard(t2.id);
  onlyOtherIsLeft(root, other);
  assert.deepEqual([t1, t2, verifier, other].map((lane) => view(lane.id).closed), ['discarded', 'discarded', 'discarded', undefined]);
  assert.ok(existsSync(path.join(root, specFile(LINKS))));
  await assert.rejects(landing.discard(t1.id), /already discarded/);
});

test('a build that is being verified is not discarded until its verifier has stopped', async (t) => {
  const { root, lanes, view, verifying, landing, t1, t2, other } = await built(t);
  const running = await verifying();
  await assert.rejects(landing.discard(t2.id), /still being verified/);
  assert.deepEqual([view(t1.id).closed, existsSync(t1.worktree), branches(root, 'frontend').includes(t2.branch)], [undefined, true, true]);
  await lanes.end([running]);
  await landing.discard(t2.id);
  onlyOtherIsLeft(root, other);
});

test('a fix that worked in every repo is discarded from each, and the build it started from stays', async (t) => {
  const { root, view, run, landing, t1, t2 } = await built(t);
  const fix = await run({ from: [...workOf(t1), ...workOf(t2)] });
  for (const name of REPOS) assert.ok(branches(root, name).includes(fix.branch));
  await landing.discard(fix.id);
  for (const name of REPOS) assert.ok(!branches(root, name).includes(fix.branch));
  assert.ok(!existsSync(fix.worktree));
  assert.deepEqual([view(t1.id).closed, existsSync(t2.worktree)], [undefined, true]);
});
