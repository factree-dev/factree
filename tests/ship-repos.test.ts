// specs/multi-repo-workspace R8, R9 and R10: a proved build across repos ends in one pull request per changed repo.
// The build itself is told as events over real branches; the naming agent and `gh` are stubs.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EventLog } from '../src/server/eventlog/store.ts';
import { findWorkspace } from '../src/server/git/workspace.ts';
import type { LanePlan, LaneService } from '../src/server/lanes/service.ts';
import { Namer } from '../src/server/ship/namer.ts';
import { PullRequests, type Gh } from '../src/server/ship/pull-requests.ts';
import type { PlanTask, RepoWork } from '../src/shared/events.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { tempWorkspace } from './helpers.ts';

const SPEC = 'spec:links';
const FIRST_NUMBER: Record<string, number> = { backend: 12, frontend: 45, infra: 7 };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const task = (id: string, repo: string, dependsOn: string[] = []): PlanTask => ({ id, name: `${id} in ${repo}`, covers: ['R1.S1'], touches: [`${repo}/${id}.txt`], dependsOn, repo });

/** A workspace of `backend`, `frontend` (on develop) and `infra`, each with an `origin` unless it is in `without`. */
async function world(t: { after: (fn: () => void) => void }, without: string[] = []) {
  const { root, cleanup } = tempWorkspace(['backend', 'frontend', 'infra']);
  const origins = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-origins-')));
  const at = (repo: string) => path.join(root, repo);
  const origin = (repo: string) => path.join(origins, repo);
  sh(at('frontend'), 'switch', '-q', '-c', 'develop');
  for (const repo of ['backend', 'frontend', 'infra']) {
    sh(origins, 'init', '-q', '--bare', repo);
    if (without.includes(repo)) continue;
    sh(at(repo), 'remote', 'add', 'origin', origin(repo));
    sh(at(repo), 'push', '-q', 'origin', 'HEAD');
  }

  /** GitHub, as far as `gh` shows it, with the pull requests of every repo. */
  const github = { prs: [] as { repo: string; number: number; url: string; head: string; base: string; body: string; open: boolean }[], unreachable: '', refuseEdits: false };
  const asked: LanePlan[] = [];
  const gh: Gh = async (args, cwd) => {
    const repo = path.basename(cwd);
    const value = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (repo === github.unreachable) throw new Error('HTTP 404: Not Found');
    if (args[1] === 'list' && value('--state') === 'merged') return '[]';
    if (args[1] === 'list') return JSON.stringify(github.prs.filter((pr) => pr.repo === repo && pr.open && pr.head === value('--head')));
    if (args[1] === 'create') {
      const number = FIRST_NUMBER[repo]! + github.prs.filter((pr) => pr.repo === repo).length;
      const url = `https://github.com/acme/${repo}/pull/${number}`;
      github.prs.push({ repo, number, url, head: value('--head'), base: value('--base'), body: value('--body'), open: true });
      return url;
    }
    const pr = github.prs.find((each) => each.repo === repo && String(each.number) === args[2])!;
    if (args[1] === 'view') return JSON.stringify({ body: pr.body });
    assert.equal(args[1], 'edit');
    if (github.refuseEdits) throw new Error('HTTP 502');
    pr.body = value('--body');
    return pr.url;
  };
  /** The naming agent: what it reports follows from the rule file in its prompt. */
  const lanes = {
    start: async (prompt: string, plan: LanePlan) => {
      asked.push(plan);
      await plan.tools![0]!.handle({ type: 'feat', ...(prompt.includes('feature/<description>') ? { claude_rule: 'feature/{id}' } : {}) });
      return 'lane-name';
    },
    ended: async () => {},
    end: async () => {},
  } as unknown as LaneService;

  const log = new EventLog(':memory:');
  t.after(() => {
    log.close();
    cleanup();
    rmSync(origins, { recursive: true, force: true });
  });
  const scenario = { id: 'R1.S1', name: 'Two links', requirement: 'R1 Export', requirementId: 'R1', steps: [] };
  log.append(SPEC, {
    type: 'spec.loaded',
    data: { specId: 'links', title: 'Links', path: '.factree/specs/links/spec.md', hash: 'h', text: '# Links', behaviour: '# Links', behaviourHash: 'b', requirements: [], scenarios: [scenario], questions: [], flow: [], problems: [], blocker: null },
  });
  const pulls = new PullRequests(log, (await findWorkspace(root))!, new Namer(lanes), gh);
  t.after(pulls.watch());

  let n = 0;
  const lane = (data: { role?: 'verify'; verifies?: string; taskId?: string; buildNo?: number }) => {
    n += 1;
    log.append(`l${n}`, { type: 'lane.created', data: { n, title: 't', prompt: 'p', worktree: path.join(root, '.factree/worktrees', `l${n}`), branch: `factree/l${n}`, baseRef: '', runtime: 'fake', specId: 'links', ...data } });
    return `l${n}`;
  };
  /** Verify the newest build: every scenario is proved. */
  const prove = async (built: string) => {
    const verifier = lane({ role: 'verify', verifies: built });
    log.append(verifier, { type: 'scenario.verdict', data: { scenarioId: 'R1.S1', verdict: 'pass', method: 'm', detail: 'd' } });
    log.append(verifier, { type: 'lane.finished', data: { outcome: 'landed' } });
    await pulls.idle();
  };
  /** A whole build of these tasks, proved. `untouched` repos get a branch with no commit of their own on it. */
  const build = async (tasks: PlanTask[], untouched: string[] = []) => {
    const buildNo = (projectSpecs(log.since(0)).specs[0]!.build?.no ?? 0) + 1;
    log.append(SPEC, { type: 'spec.planned', data: { laneId: 'p', behaviourHash: 'b', design: { approach: '', patterns: [], decisions: [] } as never, tasks, problem: null } });
    log.append(SPEC, { type: 'build.started', data: { buildNo } });
    const work = new Map<string, RepoWork>();
    for (const repo of untouched) {
      sh(at(repo), 'branch', `factree/b${buildNo}`);
      work.set(repo, { repo, branch: `factree/b${buildNo}`, base: sh(at(repo), 'rev-parse', 'HEAD') });
    }
    let head = '';
    for (const { id, repo } of tasks) {
      head = lane({ taskId: id, buildNo });
      const before = work.get(repo!);
      const base = before?.base ?? sh(at(repo!), 'rev-parse', 'HEAD');
      const parent = before?.branch ?? base;
      const commit = sh(at(repo!), 'commit-tree', '-p', parent, '-m', `${repo} ${id} of build ${buildNo}`, `${parent}^{tree}`);
      sh(at(repo!), 'branch', `factree/${head}`, commit);
      work.set(repo!, { repo: repo!, branch: `factree/${head}`, base });
      log.append(head, { type: 'lane.finished', data: { outcome: 'landed' } });
      log.append(head, { type: 'task.combined', data: { taskId: id, work: [...work.values()] } });
    }
    await prove(head);
    return head;
  };
  const spec = () => projectSpecs(log.since(0)).specs[0]!;
  /** The branches on origin that the factory pushed. */
  const pushed = (repo: string) => sh(origin(repo), 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter((name) => !['', 'main', 'develop'].includes(name));
  const opened = () => github.prs.map((pr) => `${pr.repo} #${pr.number}`);
  const subjects = (repo: string, branch: string) => sh(origin(repo), 'log', '--format=%s', branch).split('\n');
  /** The lines of a pull request's merge order. */
  const order = (repo: string) => {
    const { body } = github.prs.find((pr) => pr.repo === repo)!;
    assert.equal(body.split('## Merge in this order').length, 2, `${repo} has one section`);
    return [...body.matchAll(/^\d+\. \[(.+?)\]\((.+?)\)/gm)].map(([, name, url]) => `${name} ${url}`);
  };
  return { root, at, origin, github, asked, log, build, prove, spec, pushed, opened, subjects, order };
}

const BOTH = [task('T1', 'backend'), task('T2', 'frontend')];
const LINK = {
  backend: 'backend #12 https://github.com/acme/backend/pull/12',
  frontend: 'frontend #45 https://github.com/acme/frontend/pull/45',
  infra: 'infra #7 https://github.com/acme/infra/pull/7',
};

test('R8.S1, R8.S2 each changed repo gets a pull request against its own branch, named by its own rules', async (t) => {
  const w = await world(t);
  writeFileSync(path.join(w.at('backend'), 'CLAUDE.md'), 'Name branches `feature/<description>`.\n');
  await w.build(BOTH, ['infra']);
  assert.deepEqual(w.github.prs.map(({ repo, base, head }) => ({ repo, base, head })), [
    { repo: 'backend', base: 'main', head: 'feature/links' },
    { repo: 'frontend', base: 'develop', head: 'feat/links' },
  ]);
  assert.deepEqual([w.pushed('backend'), w.pushed('frontend'), w.pushed('infra')], [['feature/links'], ['feat/links'], []]);
  assert.deepEqual(w.subjects('backend', 'feature/links'), ['backend T1 of build 1', 'init']);
  assert.deepEqual(w.subjects('frontend', 'feat/links'), ['frontend T2 of build 1', 'init']);
  assert.deepEqual(w.spec().prs.map(({ repo, number }) => ({ repo, number })), [{ repo: 'backend', number: 12 }, { repo: 'frontend', number: 45 }]);
  // A namer of a multi-repo workspace starts from no branch. They run side by side, in no fixed order.
  assert.ok(w.asked.every(({ role, from }) => role === 'name' && from === undefined));
  assert.deepEqual(w.asked.map(({ title }) => title).sort(), ['Name the branch · links · backend', 'Name the branch · links · frontend']);
});

test('R8.S3, R8.S4, R10.S4 a later build updates the open pull requests and opens only what is missing', async (t) => {
  const w = await world(t);
  await w.build(BOTH);
  await w.build(BOTH);
  assert.deepEqual(w.opened(), ['backend #12', 'frontend #45']);
  assert.equal(w.asked.length, 2, 'nothing is named again');
  assert.deepEqual(w.subjects('backend', 'feat/links'), ['backend T1 of build 2', 'init']);

  // What a person wrote in a description stays.
  w.github.prs[0]!.body = `Read me first.\n\n${w.github.prs[0]!.body}\n\nSigned, Maya`;
  await w.build([...BOTH, task('T3', 'infra')]);
  assert.deepEqual(w.opened(), ['backend #12', 'frontend #45', 'infra #7']);
  for (const repo of ['backend', 'frontend', 'infra']) assert.deepEqual(w.order(repo), [LINK.backend, LINK.frontend, LINK.infra]);
  assert.match(w.github.prs[0]!.body, /^Read me first\.[\s\S]*Signed, Maya$/);
});

test('R10.S4 a later build that reaches only the new repo still lists the others that are open', async (t) => {
  const w = await world(t);
  await w.build(BOTH);
  await w.build([task('T3', 'infra')]);
  // This plan has no task in backend or frontend: they come last, by name.
  for (const repo of ['backend', 'frontend', 'infra']) assert.deepEqual(w.order(repo), [LINK.infra, LINK.backend, LINK.frontend]);
  assert.deepEqual(w.subjects('backend', 'feat/links'), ['backend T1 of build 1', 'init'], 'and leaves them as they are');

  w.github.prs[0]!.open = false;
  await w.build([task('T3', 'infra')]);
  assert.deepEqual(w.order('infra'), [LINK.infra, LINK.frontend], 'one that was merged is no longer to be merged');
});

test('R9.S1, R9.S2 when one changed repo cannot take a pull request nothing is pushed anywhere, and each reason is told', async (t) => {
  const w = await world(t, ['infra']);
  const three = [...BOTH, task('T3', 'infra')];
  await w.build([three[0]!, three[2]!]);
  assert.equal(w.spec().prSkipped, 'infra has no remote called origin');

  sh(w.at('frontend'), 'switch', '-q', '--detach');
  await w.build(three);
  assert.equal(w.spec().prSkipped, 'frontend is on no branch, so there is no base to open it against; infra has no remote called origin');

  sh(w.at('frontend'), 'switch', '-q', '-c', 'mine');
  await w.build(BOTH);
  assert.equal(w.spec().prSkipped, 'origin of frontend has no branch mine to open it against (push mine first)');

  sh(w.at('frontend'), 'switch', '-q', 'develop');
  w.github.unreachable = 'frontend';
  await w.build(BOTH);
  assert.equal(w.spec().prSkipped, 'frontend cannot be reached: HTTP 404: Not Found');

  rmSync(w.at('frontend'), { recursive: true });
  const built = w.spec().verifiedLaneId!;
  await w.prove(built);
  assert.equal(w.spec().prSkipped, 'frontend is no longer in the workspace');

  assert.deepEqual([w.opened(), w.pushed('backend'), w.pushed('frontend')], [[], [], []]);
  assert.equal(w.asked.length, 0, 'and nothing is named');
  assert.ok(!w.log.since(0).some((event) => event.type === 'branch.pushing'));
});

test('R9.S3, R10.S3 an unchanged repo with no origin is in nobody\'s way, and a single pull request has no merge order', async (t) => {
  const w = await world(t, ['infra']);
  await w.build([task('T1', 'backend')], ['infra', 'frontend']);
  assert.deepEqual(w.opened(), ['backend #12']);
  assert.doesNotMatch(w.github.prs[0]!.body, /Merge in this order/);
  assert.equal(w.spec().prSkipped, undefined);
});

test('R9.S4, R9.S5 a refused push leaves the other pull request open, and verifying again opens the missing one', async (t) => {
  const w = await world(t);
  const hook = path.join(w.origin('frontend'), 'hooks', 'pre-receive');
  writeFileSync(hook, '#!/bin/sh\necho "the repo is frozen" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  const built = await w.build(BOTH);
  assert.deepEqual(w.opened(), ['backend #12']);
  assert.deepEqual(w.spec().prs.map((pr) => pr.repo), ['backend']);
  assert.deepEqual(w.spec().prFailures.map((failure) => failure.repo), ['frontend']);
  assert.match(w.spec().prFailures[0]!.reason, /pre-receive hook declined|failed to push/);

  rmSync(hook);
  await w.prove(built);
  assert.deepEqual(w.opened(), ['backend #12', 'frontend #45']);
  assert.deepEqual(w.spec().prFailures, []);
  assert.deepEqual(w.log.since(0).flatMap((event) => (event.type === 'pr.opened' ? [`${event.data.repo} ${event.data.updated}`] : [])), ['backend false', 'backend true', 'frontend false']);
});

test('R10.S1 the pull requests open in merge order and both descriptions list them in it', async (t) => {
  const w = await world(t);
  await w.build([task('T2', 'backend'), task('T1', 'frontend', ['T2'])]);
  assert.deepEqual(w.opened(), ['backend #12', 'frontend #45']);
  for (const repo of ['backend', 'frontend']) assert.deepEqual(w.order(repo), [LINK.backend, LINK.frontend]);
});

test('a description that cannot be changed does not make its pull request one that did not open', async (t) => {
  const w = await world(t);
  t.mock.method(console, 'error', () => {});
  w.github.refuseEdits = true;
  await w.build(BOTH);
  assert.deepEqual([w.spec().prs.length, w.spec().prFailures, w.spec().prSkipped], [2, [], undefined]);
  w.github.refuseEdits = false;
  await w.prove(w.spec().verifiedLaneId!);
  for (const repo of ['backend', 'frontend']) assert.deepEqual(w.order(repo), [LINK.backend, LINK.frontend]);
});
