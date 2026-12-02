// specs/spec-list: the list is ordered by latest activity, and a spec can be deleted with everything
// Factree made for it. A scripted runtime plays every agent; no model is called.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { createApp, type App } from '../src/server/app.ts';
import type { Runtime, SessionResult } from '../src/server/runtime/runtime.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { isLive, lanesOfSpec, projectLine, type LaneView } from '../src/shared/lanes.ts';
import { byActivity, isApproved, projectSpecs, score } from '../src/shared/specs.ts';
import { losses } from '../src/web/deletion.ts';
import { standing, whereItStands } from '../src/web/standing.ts';
import { tempRepo } from './helpers.ts';

const LINK = 'link-report';
const TEAM = 'team-page';

const specText = (id: string, extra = '') => `---
id: ${id}
title: ${id}
owner: Test
sources:
  - conversation
retired: []
---
# ${id}

## Purpose
Do ${id}.

## Scope
**In:** this. **Out:** everything else.
**Anti-goals:** a failure nobody notices.

## Requirements

### Requirement: R1 First
The service SHALL do the first thing.
Source: conversation

#### Scenario: S1 One
- **GIVEN** a thing
- **WHEN** it is opened
- **THEN** it shows

#### Scenario: S2 Two
- **GIVEN** nothing
- **WHEN** it is opened
- **THEN** it says so

### Requirement: R2 Second
The service SHALL do the second thing.
Source: conversation

#### Scenario: S1 Three
- **GIVEN** a thing
- **WHEN** it is exported
- **THEN** a file is written

## Decisions
None yet.${extra}
`;

// ── The folds ────────────────────────────────────────────────────────────────

const loaded = (specId: string, hash = 'h', behaviourHash = 'bh'): [string, EventBody] => [
  `spec:${specId}`,
  {
    type: 'spec.loaded',
    data: {
      specId, title: specId, path: specFile(specId), hash, text: '', behaviour: 'b', behaviourHash,
      requirements: [{ id: 'R1', name: 'r', statement: 's', blockedBy: [] }],
      scenarios: [{ id: 'R1.S1', name: 'one', requirement: 'r', requirementId: 'R1', steps: [] }],
      questions: [], flow: [], problems: [], blocker: null,
    },
  },
];
const created = (laneId: string, specId: string | undefined, role: 'spec' | 'plan' | 'build' | 'verify' = 'build'): [string, EventBody] => [
  laneId,
  { type: 'lane.created', data: { n: 1, title: 't', prompt: 'p', worktree: `/w/${laneId}`, branch: `factree/${laneId}`, baseRef: 'a', runtime: 'fake', role, specId } },
];
const approved = (specId: string): [string, EventBody] => [`spec:${specId}`, { type: 'spec.approved', data: { behaviourHash: 'bh', by: 'me' } }];

function fold(steps: [string, EventBody][]) {
  const events = steps.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: 1000 + index, laneId }) as FactoryEvent);
  const line = projectLine(events);
  return { order: byActivity(projectSpecs(events).specs).map((spec) => spec.id), specs: projectSpecs(events).specs, line };
}

test('the list is ordered by latest activity, newest first; ordinary work and opening a spec do not count', () => {
  const steps: [string, EventBody][] = [loaded('alpha'), loaded('beta')];
  assert.deepEqual(fold(steps).order, ['beta', 'alpha']);

  // R8.S1: a new spec goes to the top.
  steps.push(loaded('gamma'));
  assert.deepEqual(fold(steps).order, ['gamma', 'beta', 'alpha']);

  // An agent of alpha starts (activity), then R8.S2: approving beta moves it up.
  steps.push(approved('alpha'), created('p1', 'alpha', 'plan'), approved('beta'));
  assert.deepEqual(fold(steps).order, ['beta', 'alpha', 'gamma']);

  // R8.S4: reading, running, editing, printing, a permission and a stop move nothing.
  steps.push(
    ['p1', { type: 'session.started', data: { sessionId: 's', model: 'm' } }],
    ['p1', { type: 'tool.started', data: { toolUseId: 't', tool: 'Bash', summary: '$ ls' } }],
    ['p1', { type: 'tool.finished', data: { toolUseId: 't', tool: 'Bash', ok: true } }],
    ['p1', { type: 'agent.said', data: { text: 'hello' } }],
    ['p1', { type: 'agent.progress', data: { chars: 10 } }],
    ['p1', { type: 'diff.updated', data: { files: 1, added: 1, removed: 0, paths: ['a'] } }],
    ['p1', { type: 'plan.updated', data: { done: 1, total: 2 } }],
    ['p1', { type: 'user.said', data: { text: 'hi' } }],
  );
  assert.deepEqual(fold(steps).order, ['beta', 'alpha', 'gamma']);

  // R8.S3: its question moves alpha up.
  steps.push(approved('gamma'), ['p1', { type: 'question.asked', data: { questionId: 'q', text: 'which?' } }]);
  assert.deepEqual(fold(steps).order, ['alpha', 'gamma', 'beta']);

  // An agent that finishes counts; one that was stopped, or cut off by a restart, does not (R8.S8).
  steps.push(created('b1', 'beta'), created('g1', 'gamma'), ['p1', { type: 'lane.finished', data: { outcome: 'stopped' } }], ['b1', { type: 'lane.finished', data: { outcome: 'interrupted' } }]);
  assert.deepEqual(fold(steps).order, ['gamma', 'beta', 'alpha']);
  steps.push(['b1', { type: 'lane.resumed', data: {} }], ['b1', { type: 'lane.finished', data: { outcome: 'landed' } }]);
  assert.deepEqual(fold(steps).order, ['beta', 'gamma', 'alpha']);

  // R8.S5: an edit outside the behaviour counts, and the spec stays approved.
  steps.push(loaded('alpha', 'h2'));
  assert.deepEqual(fold(steps).order, ['alpha', 'beta', 'gamma']);
  assert.ok(isApproved(fold(steps).specs.find((spec) => spec.id === 'alpha')!));

  // R8.S7: a merge is activity like any other; a finished spec is not set apart.
  steps.push(['b1', { type: 'lane.merged', data: { into: 'main' } }]);
  assert.deepEqual(fold(steps).order, ['beta', 'alpha', 'gamma']);

  // R8.S10: a delete takes one out and leaves the rest as they were.
  steps.push([`spec:alpha`, { type: 'spec.deleted', data: { specId: 'alpha' } }]);
  assert.deepEqual(fold(steps).order, ['beta', 'gamma']);
});

test('a deleted spec takes its agent runs with it; the same id written again starts over', () => {
  const steps: [string, EventBody][] = [
    created('w1', undefined, 'spec'),
    ['w1', { type: 'spec.drafted', data: { specId: 'alpha' } }],
    loaded('alpha'),
    loaded('beta'),
    approved('alpha'),
    created('p1', 'alpha', 'plan'),
    ['p1', { type: 'question.asked', data: { questionId: 'q', text: 'which?' } }],
    created('b1', 'alpha'),
    created('b2', 'beta'),
    created('free', undefined),
  ];
  const before = fold(steps);
  assert.deepEqual(lanesOfSpec(before.line.lanes, 'alpha').map((lane) => lane.id), ['w1', 'p1', 'b1']);
  // R1.S1, R1.S2: what the confirmation lists.
  assert.deepEqual(losses('alpha', before.line.lanes), ['.factree/specs/alpha/ · not in git, cannot be brought back', '3 agent runs · 3 running, stopped now', '1 build branch with unmerged work']);
  assert.deepEqual(losses('gamma', before.line.lanes), ['.factree/specs/gamma/ · not in git, cannot be brought back', '0 agent runs']);

  steps.push(['spec:alpha', { type: 'spec.deleted', data: { specId: 'alpha' } }]);
  // What its agents still report on their way out lands nowhere.
  steps.push(['p1', { type: 'question.answered', data: { questionId: 'q', answer: '' } }], ['p1', { type: 'lane.finished', data: { outcome: 'stopped' } }]);
  const after = fold(steps);
  assert.deepEqual(after.order, ['beta']);
  assert.deepEqual(after.line.lanes.map((lane) => lane.id), ['b2', 'free']);
  assert.equal(after.line.lanes.flatMap((lane) => lane.questions).length, 0);
  // The next lane's number does not reuse a deleted one's.
  assert.equal(after.line.created, 5);

  // R6.S1: a draft, with no approval, plan, build or verdicts carried over.
  steps.push(loaded('alpha'));
  const again = fold(steps);
  const alpha = again.specs.find((spec) => spec.id === 'alpha')!;
  assert.deepEqual(again.order, ['alpha', 'beta']);
  assert.equal(isApproved(alpha), false);
  assert.deepEqual([alpha.plan, alpha.build, alpha.planLaneId, alpha.verifyLaneId, alpha.run], [undefined, undefined, undefined, undefined, 0]);
  assert.equal(whereItStands(alpha, again.line.lanes), 'draft · press B to build');
  assert.deepEqual(standing(alpha, again.line.lanes).map((station) => station.text).slice(1), ['waits for approval', 'waits for a plan', 'runs when the build lands']);
});

// ── The running factory ──────────────────────────────────────────────────────

interface Gate {
  promise: Promise<void>;
  open: () => void;
}
const gate = (): Gate => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

interface Script {
  /** Held until opened, by session key. */
  gates: Record<string, Gate>;
  /** tasks.md, by spec id. */
  tasks: Record<string, string>;
  /** Every session started, by key: `plan:<spec>`, `<spec>:<task>`, `verify:<spec>`, `write:<spec>`, or a solo build's first line. */
  started: string[];
}

const DESIGN = '## Approach\nOne file per task.\n\n## Patterns followed\n- New code sits beside `README.md`.\n\n## Decisions\n- One file per task, because they then never collide.\n';
const THREE = '## T1 · One\ncovers: R1.S1\ntouches:\ndepends_on:\n\n## T2 · Two\ncovers: R1.S2\ntouches:\ndepends_on:\n\n## T3 · Three\ncovers: R2.S1\ntouches:\ndepends_on: T2\n';
const ONE = '## T1 · All\ncovers: R1.S1, R1.S2, R2.S1\ntouches:\ndepends_on:\n';

function scripted(play: Script): Runtime {
  return {
    name: 'scripted',
    async run(request): Promise<SessionResult> {
      request.emit({ type: 'session.started', data: { sessionId: 's', model: 'none' } });
      const specId = /specs\/([\w-]+)\//.exec(request.prompt)?.[1] ?? '';
      const lent = (name: string) => request.tools?.find((tool) => tool.name === name);
      const wait = async (key: string) => {
        play.started.push(key);
        if (play.gates[key] && !request.signal.aborted) await Promise.race([play.gates[key]!.promise, new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve(), { once: true }))]);
        return !request.signal.aborted;
      };

      if (lent('check_plan')) {
        if (!(await wait(`plan:${specId}`))) return { ok: false };
        for (const [name, text] of [['design.md', DESIGN], ['tasks.md', play.tasks[specId] ?? ONE]] as const) await writeFile(path.join(request.cwd, specFile(specId, name)), text);
        return { ok: true };
      }
      if (lent('report_scenario')) {
        if (!(await wait(`verify:${specId}`))) return { ok: false };
        for (const [, scenario] of request.prompt.matchAll(/^- ([\w.]+) · /gm)) await lent('report_scenario')!.handle({ scenario, status: 'pass', method: 'scripted', detail: '1 ok' });
        return { ok: true };
      }
      if (lent('ask_user')) {
        play.started.push(`write:${specId}`);
        await lent('ask_user')!.handle({ question: 'Which one?', recommended: 'this one' });
        // A writer that does not notice it was stopped, and writes anyway.
        await mkdir(path.join(request.cwd, specFolder(specId)), { recursive: true });
        await writeFile(path.join(request.cwd, specFile(specId)), specText(specId, '\n- D1 Written by a stopped writer, because it did not notice.'));
        return { ok: !request.signal.aborted };
      }
      const task = /^Build (T\d+) · /.exec(request.prompt)?.[1];
      if (task) {
        await writeFile(path.join(request.cwd, `${specId}-${task}.ts`), `${task}\n`);
        return { ok: await wait(`${specId}:${task}`) };
      }
      // A single build agent: it changes src/nav.ts, when the radar lets it.
      const key = request.prompt.split('\n', 1)[0]!;
      const file = path.join(request.cwd, 'src', 'nav.ts');
      const verdict = await request.beforeEdit(file);
      if (request.signal.aborted || !verdict.proceed) return { ok: false, error: verdict.proceed ? undefined : verdict.reason };
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `${key}\n`);
      request.emit({ type: 'tool.finished', data: { toolUseId: 't', tool: 'Write', ok: true } });
      return { ok: await wait(key) };
    },
  };
}

interface World {
  app: App;
  root: string;
  play: Script;
  call: (method: 'POST' | 'DELETE', url: string, body?: unknown) => Promise<{ status: number; body: Record<string, unknown> }>;
  /** The list of specs, as the sidebar reads it. */
  list: () => string[];
  lanes: () => LaneView[];
  git: (...args: string[]) => string;
  until: (what: string, holds: () => boolean) => Promise<void>;
  restart: () => Promise<void>;
}

/** A repo with the specs `link-report` and `team-page`, and the app on it. */
async function world(t: { after: (fn: () => Promise<void>) => void }, play: Script, ids = [LINK, TEAM]): Promise<World> {
  const repo = tempRepo();
  for (const id of ids) {
    mkdirSync(path.join(repo.root, specFolder(id)), { recursive: true });
    writeFileSync(path.join(repo.root, specFile(id)), specText(id));
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.root, stdio: 'pipe' }).toString().trimEnd();
  const boot = async () => {
    const app = await createApp({ repoRoot: repo.root, runtime: scripted(play), permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web') });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    return app;
  };
  const w: World = {
    app: await boot(),
    root: repo.root,
    play,
    call: async (method, url, body) => {
      const base = `http://127.0.0.1:${(w.app.server.address() as AddressInfo).port}`;
      const response = await fetch(base + url, method === 'POST' ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) } : { method });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
    list: () => byActivity(projectSpecs(w.app.log.since(0)).specs).map((spec) => spec.id),
    lanes: () => projectLine(w.app.log.since(0)).lanes,
    git,
    until: async (what, holds) => {
      for (let waited = 0; waited < 5000; waited += 10) {
        if (holds()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(`timed out waiting for: ${what}`);
    },
    restart: async () => {
      await w.app.close();
      w.app = await boot();
    },
  };
  t.after(async () => {
    for (const held of Object.values(play.gates)) held.open();
    await w.app.close();
    repo.cleanup();
  });
  return w;
}

const script = (over: Partial<Script> = {}): Script => ({ gates: {}, tasks: {}, started: [], ...over });
const worktrees = (w: World): string => w.git('worktree', 'list');
const branches = (w: World): string[] => w.git('branch', '--list', 'factree/*', '--format=%(refname:short)').split('\n').filter(Boolean);
const status = (w: World): string[] => w.git('status', '--porcelain').split('\n').filter(Boolean);

test('deleting a spec mid-build stops its agents and removes its folder, worktrees and branches; nothing of another spec is touched', async (t) => {
  const play = script({ tasks: { [LINK]: THREE }, gates: { [`${LINK}:T1`]: gate(), [`${LINK}:T2`]: gate(), [`${TEAM}:T1`]: gate(), Another: gate() } });
  const w = await world(t, play);
  for (const id of [LINK, TEAM]) {
    w.app.approvals.approve(id, 'Test');
    assert.equal((await w.call('POST', `/api/specs/${id}/build`)).status, 201);
  }
  // R3.S1: T1 built, T2 building, T3 waiting for T2. R3.S5: team-page has one agent running.
  await w.until('the task agents', () => [`${LINK}:T1`, `${LINK}:T2`, `${TEAM}:T1`].every((key) => play.started.includes(key)));
  play.gates[`${LINK}:T1`]!.open();
  await w.until('T1 built', () => projectSpecs(w.app.log.since(0)).specs.find((spec) => spec.id === LINK)?.build?.tasks[0]?.status === 'built');

  const head = w.git('rev-parse', 'HEAD');
  const commits = w.git('rev-list', '--count', 'HEAD');
  const doomed = lanesOfSpec(w.lanes(), LINK);
  const kept = lanesOfSpec(w.lanes(), TEAM);
  const other = kept.find((lane) => lane.role === 'build')!;
  assert.deepEqual(doomed.map((lane) => lane.role), ['plan', 'build', 'build']);
  assert.deepEqual(losses(LINK, w.lanes()), [`.factree/specs/${LINK}/ · not in git, cannot be brought back`, '3 agent runs · 1 running, stopped now', '2 build branches with unmerged work']);
  for (const lane of doomed.filter((candidate) => candidate.role === 'build')) assert.ok(worktrees(w).includes(lane.worktree) && branches(w).includes(lane.branch));
  const teamSpec = readFileSync(path.join(w.root, specFile(TEAM)), 'utf8');

  // R7.S1: an unknown spec is refused, and nothing changes.
  const before = status(w);
  assert.deepEqual(await w.call('DELETE', '/api/specs/ghost'), { status: 409, body: { error: 'No such spec.' } });
  assert.deepEqual(await w.call('DELETE', '/api/specs/no.such'), { status: 409, body: { error: 'No such spec.' } });
  assert.deepEqual(status(w), before);

  assert.deepEqual(await w.call('DELETE', `/api/specs/${LINK}`), { status: 200, body: {} });

  // R5.S1, R8.S10: gone from the list, with its runs and their questions.
  assert.deepEqual(w.list(), [TEAM]);
  assert.deepEqual(w.lanes().map((lane) => lane.id), kept.map((lane) => lane.id));
  // R2.S1, R2.S3, R4.S1: the folder is gone, nothing is staged or committed, the branch has not moved.
  assert.equal(existsSync(path.join(w.root, specFolder(LINK))), false);
  assert.deepEqual(status(w), []);
  assert.deepEqual([w.git('rev-parse', 'HEAD'), w.git('rev-list', '--count', 'HEAD'), w.git('branch', '--show-current')], [head, commits, 'main']);
  assert.equal(readFileSync(path.join(w.root, specFile(TEAM)), 'utf8'), teamSpec);
  // R3.S1, R3.S2: no agent of it runs, none started for T3, and no worktree or branch of it is left.
  await w.app.settled();
  assert.equal(play.started.includes(`${LINK}:T3`), false);
  for (const lane of doomed) {
    assert.equal(w.app.log.since(0).some((event) => event.laneId === lane.id && event.type === 'lane.finished'), true, `${lane.id} ended`);
    if (lane.branch === '') continue;
    assert.equal(worktrees(w).includes(lane.worktree), false);
    assert.equal(branches(w).includes(lane.branch), false);
    assert.equal(existsSync(lane.worktree), false);
  }
  // R3.S5: the other spec's agent is still running, in its worktree, on its branch.
  assert.ok(isLive(w.lanes().find((lane) => lane.id === other.id)!));
  assert.ok(worktrees(w).includes(other.worktree) && branches(w).includes(other.branch));

  // R7.S2: deleted twice.
  assert.deepEqual(await w.call('DELETE', `/api/specs/${LINK}`), { status: 409, body: { error: 'No such spec.' } });
  assert.deepEqual(w.list(), [TEAM]);

  // R5.S3: still gone after a restart.
  await w.restart();
  assert.deepEqual(w.list(), [TEAM]);

  // R6.S1: the same text written back is a new spec, a draft with nothing carried over.
  mkdirSync(path.join(w.root, specFolder(LINK)));
  writeFileSync(path.join(w.root, specFile(LINK)), specText(LINK));
  await w.app.specs.scan();
  assert.deepEqual(w.list(), [LINK, TEAM]);
  const back = projectSpecs(w.app.log.since(0)).specs.find((spec) => spec.id === LINK)!;
  assert.equal(whereItStands(back, w.lanes()), 'draft · press B to build');
  assert.deepEqual([isApproved(back), back.plan, back.build, back.run, score(back)], [false, undefined, undefined, 0, { passed: 0, failed: 0, total: 3 }]);
  assert.deepEqual(lanesOfSpec(w.lanes(), LINK), []);
  // A lane started now takes a number no deleted lane had.
  const numbers = new Set([...doomed, ...kept].map((lane) => lane.n));
  const fresh = await w.app.lanes.start('Another', { specId: TEAM });
  assert.equal(numbers.has(w.lanes().find((lane) => lane.id === fresh)!.n), false);
});

test('a finished, proved, unmerged build goes with its spec; the last spec leaves an empty list', async (t) => {
  const play = script();
  const w = await world(t, play, [LINK]);
  w.app.approvals.approve(LINK, 'Test');
  await w.call('POST', `/api/specs/${LINK}/build`);
  await w.until('proved', () => {
    const spec = projectSpecs(w.app.log.since(0)).specs[0]!;
    return !spec.verifying && score(spec).passed === 3 && !w.lanes().some(isLive);
  });
  const runs = lanesOfSpec(w.lanes(), LINK);
  assert.deepEqual(runs.map((lane) => lane.role), ['plan', 'build', 'verify']);
  assert.equal(branches(w).length, 2);
  assert.deepEqual(losses(LINK, w.lanes()), [`.factree/specs/${LINK}/ · not in git, cannot be brought back`, '3 agent runs', '1 build branch with unmerged work']);

  // R7.S3: the folder was already removed by hand.
  rmSync(path.join(w.root, specFolder(LINK)), { recursive: true });
  assert.equal((await w.call('DELETE', `/api/specs/${LINK}`)).status, 200);
  // R3.S2, R5.S5.
  assert.deepEqual(branches(w), []);
  assert.equal(worktrees(w).includes('.factree/worktrees'), false);
  assert.deepEqual([w.list(), w.lanes()], [[], []]);
});

test('a stopped writer leaves nothing behind, and an agent of another spec held by a deleted one carries on', async (t) => {
  const play = script({ gates: { 'Change the nav': gate() } });
  const w = await world(t, play);

  // R3.S4: team-page's agent waits for link-report's, which changed src/nav.ts first.
  const first = await w.app.lanes.start('Change the nav', { specId: LINK });
  await w.until('link-report holds the file', () => play.started.includes('Change the nav'));
  const second = await w.app.lanes.start('Change the nav too', { specId: TEAM });
  await w.until('team-page is held', () => w.lanes().find((lane) => lane.id === second)?.state === 'paused');
  // R3.S3: a writer changing link-report waits for the person's answer.
  const writer = (await w.call('POST', '/api/specs', { request: 'Add a thing', specId: LINK })).body.laneId as string;
  await w.until('the writer asks', () => w.lanes().find((lane) => lane.id === writer)?.state === 'needs-you');
  assert.equal(w.lanes().flatMap((lane) => lane.questions).length, 1);

  assert.equal((await w.call('DELETE', `/api/specs/${LINK}`)).status, 200);
  assert.equal(w.lanes().flatMap((lane) => lane.questions).length, 0);
  assert.deepEqual(w.lanes().map((lane) => lane.id), [second]);
  // The writer wrote the file again on its way out; it is gone all the same, and does not come back.
  assert.ok(play.started.includes(`write:${LINK}`));
  assert.equal(existsSync(path.join(w.root, specFolder(LINK))), false);
  await w.app.specs.scan();
  assert.deepEqual(w.list(), [TEAM]);

  // The held agent is released without the deleted agent's change, and lands.
  await w.until('team-page lands', () => w.lanes().find((lane) => lane.id === second)?.state === 'landed');
  const released = w.app.log.since(0).find((event) => event.laneId === second && event.type === 'collision.resolved');
  assert.ok(released?.type === 'collision.resolved' && released.data.how === 'released');
  assert.equal(readFileSync(path.join(w.lanes().find((lane) => lane.id === second)!.worktree, 'src', 'nav.ts'), 'utf8'), 'Change the nav too\n');
  assert.equal(branches(w).some((branch) => branch.includes(first)), false);
  await w.until('its verifier is done', () => w.lanes().length === 2 && !w.lanes().some(isLive));
});
