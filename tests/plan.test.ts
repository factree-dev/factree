// specs/build-plan: plan before build, tasks in parallel, one build to verify.
// A scripted runtime plays the planner, the task agents and the verifier; no model is called.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { createApp, type App } from '../src/server/app.ts';
import type { Runtime, SessionRequest, SessionResult } from '../src/server/runtime/runtime.ts';
import { citedFiles, parsePlan, planProblem, withDecision } from '../src/server/specs/plan.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { planCanResume } from '../src/shared/build.ts';
import { isLive, projectLine, type LaneView } from '../src/shared/lanes.ts';
import { projectSpecs, type SpecView } from '../src/shared/specs.ts';
import { nextMove, standing, taskStanding } from '../src/web/standing.ts';
import { tempRepo } from './helpers.ts';

const ID = 'link-report';

const specText = (given = 'a link') => `---
id: ${ID}
title: Link report
owner: Test
sources:
  - conversation
retired: []
---
# Link report

## Purpose
Report on links.

## Scope
**In:** reports. **Out:** everything else.
**Anti-goals:** a report nobody can read.

## Requirements

### Requirement: R1 Report
The service SHALL report on a link.
Source: conversation

#### Scenario: S1 One link
- **GIVEN** ${given}
- **WHEN** the report is opened
- **THEN** it lists the link

#### Scenario: S2 No link
- **GIVEN** no link
- **WHEN** the report is opened
- **THEN** it says there are none

### Requirement: R2 Export
The service SHALL export the report.
Source: conversation

#### Scenario: S1 Export
- **GIVEN** a report
- **WHEN** it is exported
- **THEN** a file is written
`;

const DESIGN = `## Approach
Build it in three files.

## Patterns followed
- New code sits beside \`README.md\`, at the root.

## Decisions
- One file per task, because they then never collide.
`;

interface TaskSpec {
  covers: string;
  touches?: string;
  dependsOn?: string;
  name?: string;
}
const tasksFile = (tasks: Record<string, TaskSpec>): string =>
  Object.entries(tasks)
    .map(([id, task]) => `## ${id} · ${task.name ?? `Task ${id}`}\ncovers: ${task.covers}\ntouches: ${task.touches ?? ''}\ndepends_on: ${task.dependsOn ?? ''}\n`)
    .join('\n');

const THREE = { T1: { covers: 'R1.S1' }, T2: { covers: 'R1.S2' }, T3: { covers: 'R2.S1' } };

interface Gate {
  promise: Promise<void>;
  open: () => void;
}
const gate = (): Gate => {
  let open = () => {};
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

/** What the scripted sessions do. Everything is per test. */
interface Script {
  design?: string;
  tasks?: string;
  /** Questions the planner asks first: [question, recommended]. */
  questions?: [string, string][];
  /** What the ask tool told the planner, in order. */
  replies: string[];
  planFails?: boolean;
  /** The planner's session ends before it is given an id. */
  noSession?: boolean;
  /** Held until opened: the planner, or a task by id. */
  gates: Record<string, Gate>;
  /** Files a task writes, by task id: path -> content. Default: `<id>.ts`. */
  writes: Record<string, Record<string, string>>;
  /** Tasks that fail the next time they run. */
  fail: Set<string>;
  /** Every session started, in order. */
  sessions: { kind: string; request: SessionRequest; seen: string[] }[];
}

const script = (over: Partial<Script> = {}): Script => ({ replies: [], gates: {}, writes: {}, fail: new Set(), sessions: [], ...over });

function scripted(play: Script): Runtime {
  return {
    name: 'scripted',
    async run(request): Promise<SessionResult> {
      // The spec's parent looks at each question asked; here it leaves every one to the person.
      if (request.tools?.some((tool) => tool.name === 'relay_message')) return { ok: true };
      if (!(play.noSession && request.tools?.some((tool) => tool.name === 'check_plan'))) request.emit({ type: 'session.started', data: { sessionId: 's', model: 'none' } });
      const lent = (name: string) => request.tools?.find((tool) => tool.name === name);
      const wait = async (key: string) => {
        if (play.gates[key] && !request.signal.aborted) await Promise.race([play.gates[key]!.promise, new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve(), { once: true }))]);
      };

      if (lent('check_plan')) {
        play.sessions.push({ kind: 'plan', request, seen: [] });
        for (const [question, recommended] of play.questions ?? []) play.replies.push(await lent('ask_user')!.handle({ question, recommended }));
        await wait('plan');
        if (request.signal.aborted) return { ok: false };
        if (play.planFails) return { ok: false, error: 'the planner broke' };
        const folder = path.join(request.cwd, specFolder(ID));
        for (const [name, text] of [['design.md', play.design ?? DESIGN], ['tasks.md', play.tasks ?? tasksFile(THREE)]] as const) {
          if (!(await request.beforeEdit(path.join(folder, name))).proceed) return { ok: false, error: `could not write ${name}` };
          await writeFile(path.join(folder, name), text);
        }
        return { ok: true };
      }

      if (lent('report_scenario')) {
        play.sessions.push({ kind: 'verify', request, seen: [] });
        for (const [, scenario] of request.prompt.matchAll(/^- ([\w.]+) · /gm)) await lent('report_scenario')!.handle({ scenario, status: 'pass', method: 'scripted', detail: '1 ok' });
        return { ok: true };
      }

      const id = /^Build (T\d+) · /.exec(request.prompt)?.[1] ?? 'solo';
      // What was in the working copy before this agent changed anything.
      const seen = execFileSync('git', ['ls-files'], { cwd: request.cwd }).toString().trim().split('\n');
      play.sessions.push({ kind: id, request, seen });
      for (const [file, content] of Object.entries(play.writes[id] ?? { [`${id}.ts`]: `${id}\n` })) {
        await mkdir(path.dirname(path.join(request.cwd, file)), { recursive: true });
        await writeFile(path.join(request.cwd, file), content);
      }
      request.emit({ type: 'tool.finished', data: { toolUseId: 't', tool: 'Write', ok: true } });
      await wait(id);
      if (request.signal.aborted) return { ok: false };
      if (play.fail.delete(id)) return { ok: false, error: `${id} broke` };
      return { ok: true };
    },
  };
}

interface World {
  app: App;
  root: string;
  play: Script;
  post: (url: string, body?: unknown) => Promise<{ status: number; body: Record<string, unknown> }>;
  spec: () => SpecView;
  lanes: () => LaneView[];
  /** The strip's words, by step name. */
  strip: () => Record<string, string>;
  rows: () => Record<string, string>;
  count: (kind: string) => number;
  until: (what: string, holds: () => boolean) => Promise<void>;
  /** Wait until nothing is running or being combined. */
  quiet: () => Promise<void>;
}

/** A repo with the approved spec `link-report`, and the app on it. */
async function world(t: { after: (fn: () => Promise<void>) => void }, play: Script, approve = true): Promise<World> {
  const repo = tempRepo();
  mkdirSync(path.join(repo.root, specFolder(ID)), { recursive: true });
  writeFileSync(path.join(repo.root, specFile(ID)), specText());
  const app = await createApp({ repoRoot: repo.root, runtime: scripted(play), permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web') });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  t.after(async () => {
    for (const held of Object.values(play.gates)) held.open();
    await app.close();
    repo.cleanup();
  });

  const post: World['post'] = async (url, body = {}) => {
    const response = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const spec = () => projectSpecs(app.log.since(0)).specs.find((candidate) => candidate.id === ID)!;
  const lanes = () => projectLine(app.log.since(0)).lanes;
  const until: World['until'] = async (what, holds) => {
    for (let waited = 0; waited < 5000; waited += 10) {
      if (holds()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for: ${what}`);
  };
  // Approved, with no planner started: the scene these tests begin from. (A person's A or B would also plan.)
  if (approve) app.approvals.approve(ID, 'Test');
  return {
    app,
    root: repo.root,
    play,
    post,
    spec,
    lanes,
    strip: () => Object.fromEntries(standing(spec(), lanes()).map((station) => [station.name, station.text])),
    rows: () => Object.fromEntries(spec().build!.tasks.map((task) => [task.id, taskStanding(spec().build!, task, lanes())[0]])),
    count: (kind) => play.sessions.filter((session) => session.kind === kind).length,
    until,
    quiet: async () => {
      await until('nothing running', () => !lanes().some(isLive));
      await app.settled();
      await until('nothing running', () => !lanes().some(isLive));
    },
  };
}

const build = (w: World) => w.post(`/api/specs/${ID}/build`);

test('a plan reads from its two files, and says exactly why it is not ready', () => {
  const scenarios = ['R1.S1', 'R1.S2', 'R2.S1'];
  const problem = (tasks: Record<string, TaskSpec>, design = DESIGN, ids = scenarios) => planProblem(parsePlan(design, tasksFile(tasks)), ids, (file) => file === 'README.md');

  const plan = parsePlan(DESIGN, tasksFile({ T1: { covers: 'R1.S1, R1.S2', touches: 'src/a.ts, `src/b.ts`', name: 'Report model' }, T2: { covers: 'R2.S1', dependsOn: 'T1' } }));
  assert.deepEqual(plan.tasks[0], { id: 'T1', name: 'Report model', covers: ['R1.S1', 'R1.S2'], touches: ['src/a.ts', 'src/b.ts'], dependsOn: [] });
  assert.deepEqual(plan.tasks[1]!.dependsOn, ['T1']);
  assert.equal(plan.design.approach, 'Build it in three files.');
  assert.deepEqual(plan.design.decisions, ['One file per task, because they then never collide.']);

  assert.equal(problem(THREE), null);
  assert.equal(problem({ T1: { covers: 'R1.S1' }, T2: { covers: 'R1.S2' } }), 'R2.S1 has no task'); // R3.S1
  assert.equal(problem({ T1: { covers: 'R1.S1, R1.S2, R2.S1' }, T2: { covers: '', dependsOn: 'T5' } }), 'T2 depends on T5, which is not in the plan'); // R3.S2
  assert.equal(problem({ T1: { covers: 'R1.S1, R1.S2', dependsOn: 'T2' }, T2: { covers: 'R2.S1', dependsOn: 'T1' } }), 'T1 and T2 depend on each other'); // R3.S3
  assert.equal(problem({ T1: { covers: 'R1.S1, R1.S2, R9.S1' } }, DESIGN, ['R1.S1', 'R1.S2']), 'T1 covers R9.S1, which is not in the spec'); // R3.S4
  assert.equal(planProblem(parsePlan(DESIGN, '# Tasks\nNothing yet.\n'), scenarios, () => true), 'no tasks'); // R3.S5
  assert.equal(problem(THREE, DESIGN.replace('- New code', '- Routes are registered in src/nope/routes.ts\n- New code')), 'design cites src/nope/routes.ts, which does not exist'); // R3.S6

  assert.deepEqual(citedFiles('Folds live in `src/shared/` (see src/shared/lanes.ts:12), and/or e.g. Node.js; not https://x.dev/a.ts or src/**/*.ts.'), ['src/shared/', 'src/shared/lanes.ts']);
  assert.match(withDecision(DESIGN, 'Yes, because asked, confirmed by Test.'), /never collide\.\n- Yes, because asked, confirmed by Test\.\n$/);
});

test('build plans first; the planner asks at most three questions; a ready plan builds by itself', async (t) => {
  const play = script({ questions: [['Reuse the existing CSV writer for exports?', 'Yes']], gates: { T1: gate(), T2: gate(), T3: gate() } });
  const w = await world(t, play);

  // R11.S1, R11.S2: four steps, and what each reads before anything is planned.
  assert.deepEqual(standing(w.spec(), []).map((station) => `${station.key} ${station.name}`), ['1 Spec', '2 Plan', '3 Build', '4 Verify']);
  assert.deepEqual([w.strip().Plan, w.strip().Build], ['ready to plan', 'waits for a plan']);
  assert.deepEqual(standing(w.spec(), []).map((station) => station.href.split('/').slice(3).join('/')), ['', 'plan', 'build', 'verify']);
  assert.equal(standing({ ...w.spec(), approvedHash: undefined }, [])[1]!.text, 'waits for approval');

  // R1.S1: one planner, no build agent. R4.S1, R5.S2: its question waits on the person; nothing builds meanwhile.
  assert.deepEqual((await build(w)).body, { planning: true });
  await w.until('the question', () => w.lanes().some((lane) => lane.questions.length > 0));
  const planner = w.lanes()[0]!;
  assert.deepEqual([w.lanes().length, planner.role, planner.specId], [1, 'plan', ID]);
  assert.deepEqual(planner.questions.map(({ text, recommended }) => [text, recommended]), [['Reuse the existing CSV writer for exports?', 'Yes']]);
  assert.deepEqual([w.strip().Plan, w.strip().Build], ['planning · needs you', 'waits for a plan']);
  assert.equal(nextMove(w.spec(), w.lanes()).hint, 'answer');

  // R1.S4: Build again starts no second planner, and says why.
  const again = await build(w);
  assert.deepEqual([again.status, again.body.error], [409, 'link-report is already being planned.']);
  assert.equal(w.lanes().length, 1);

  // R4.S2: a fourth question is not put to the person.
  const ask = play.sessions[0]!.request.tools!.find((tool) => tool.name === 'ask_user')!;
  const more = [ask.handle({ question: 'Two?', recommended: 'a' }), ask.handle({ question: 'Three?', recommended: 'b' })];
  await w.until('three questions', () => w.lanes()[0]!.questions.length === 3);
  const fourth = await ask.handle({ question: 'Four?', recommended: 'c' });
  assert.match(fourth, /You have no questions left/);
  assert.equal(w.lanes()[0]!.questions.length, 3);
  assert.equal(w.app.log.since(0).filter((event) => event.type === 'question.asked').length, 3);

  // R5.S3: answered, the planner finishes and the build starts with no further key. R5.S1, R6.S1: three at once.
  for (const question of w.lanes()[0]!.questions) assert.equal((await w.post(`/api/lanes/${planner.id}/questions/${question.questionId}`, { answer: question.recommended })).status, 202);
  await Promise.all(more);
  await w.until('three build agents', () => w.lanes().filter((lane) => lane.role === 'build' && isLive(lane)).length === 3);
  assert.equal(w.strip().Plan, 'planned · 3 tasks');
  assert.deepEqual(w.lanes().filter((lane) => lane.role === 'build').map((lane) => lane.taskId), ['T1', 'T2', 'T3']);
  assert.equal(w.count('plan'), 1);

  // R4.S3: the answer is in the design, with who confirmed it (added by the factory: this planner did not write it).
  const design = readFileSync(path.join(w.root, specFile(ID, 'design.md')), 'utf8');
  assert.match(design.slice(design.indexOf('## Decisions')), /^- .*Yes.*confirmed by Test/m);
  // R2.S1, R2.S3: two files beside the spec, nothing in `git status`, the spec still approved.
  assert.equal(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: w.root }).toString(), '');
  assert.deepEqual(readdirSync(path.join(w.root, specFolder(ID))).sort(), ['design.md', 'spec.md', 'tasks.md']);
  assert.equal(readFileSync(path.join(w.root, specFile(ID)), 'utf8'), specText());
  assert.equal(w.strip().Spec, 'approved by Test');
  assert.deepEqual(w.spec().plan!.tasks.map((task) => `${task.id} ${task.name} ${task.covers} ${task.dependsOn}`), ['T1 Task T1 R1.S1 ', 'T2 Task T2 R1.S2 ', 'T3 Task T3 R2.S1 ']);
  // The planner could write those two files and nothing else, not even the spec.
  const { beforeEdit, cwd } = play.sessions[0]!.request;
  assert.equal(cwd, w.root);
  for (const file of [specFile(ID), 'README.md', specFile(ID, 'notes.md')]) assert.equal((await beforeEdit(path.join(cwd, file))).proceed, false, file);

  // R7.S2: a task's brief names its own task, and tells it not to build the others.
  await w.until('T2 has its brief', () => w.count('T2') === 1);
  const t2 = play.sessions.find((session) => session.kind === 'T2')!.request;
  assert.match(t2.prompt, /^Build T2 · Task T2\n/);
  assert.match(t2.prompt, /Build task T2 and nothing else\. Do not build T1, T3/);
  assert.ok(t2.prompt.includes('Build it in three files.') && t2.prompt.includes('#### Scenario: S1 One link'), 'with the design and the spec');
  assert.equal(w.lanes().find((lane) => lane.taskId === 'T2')!.title, 'T2 · Task T2');
});

test('tasks run in the plan order, land into one build, and that build is verified once; nothing merges it', async (t) => {
  const play = script({ tasks: tasksFile({ T1: { covers: 'R1.S1' }, T2: { covers: 'R1.S2' }, T3: { covers: 'R2.S1', dependsOn: 'T2' } }), gates: { T1: gate(), T2: gate(), T3: gate() } });
  const w = await world(t, play);
  const checkedOut = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: w.root }).toString().trim();
  const before = checkedOut();
  await build(w);

  // R6.S2: the dependent task has no agent while T2 runs. R11.S5: the sidebar says who is working.
  await w.until('T1 and T2 running', () => w.count('T1') === 1 && w.count('T2') === 1);
  assert.equal(w.count('T3'), 0);
  assert.deepEqual(nextMove(w.spec(), w.lanes()), { group: 'working', hint: 'building', href: `#/spec/${ID}/build` });

  // R11.S3, R8.S1: T1 landed, T2 running, T3 waiting; no verifier yet.
  play.gates.T1!.open();
  await w.until('T1 built', () => w.spec().build?.tasks[0]?.status === 'built');
  assert.deepEqual(w.rows(), { T1: 'built', T2: 'building…', T3: 'waits for T2' });
  assert.deepEqual([w.strip().Build, w.strip().Verify], ['building · 1 of 3 built', 'runs when the build lands']);
  assert.equal(w.count('verify'), 0);

  // R6.S2, R7.S1: T2 lands, T3 starts by itself, with the landed work already in its working copy.
  play.gates.T2!.open();
  await w.until('T3 started', () => w.count('T3') === 1);
  const t3 = play.sessions.find((session) => session.kind === 'T3')!;
  assert.ok(t3.seen.includes('T1.ts') && t3.seen.includes('T2.ts') && !t3.seen.includes('T3.ts'));
  assert.match(t3.request.prompt, /The work of T1, T2 has landed/);
  assert.equal(w.count('verify'), 0);

  // R8.S2: the last task lands; exactly one verifier, on all three tasks' work.
  play.gates.T3!.open();
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
  assert.equal(w.count('verify'), 1);
  const verifier = play.sessions.find((session) => session.kind === 'verify')!.request;
  for (const file of ['T1.ts', 'T2.ts', 'T3.ts']) assert.ok(existsSync(path.join(verifier.cwd, file)), `${file} is in the verifier's working copy`);
  for (const lane of w.lanes().filter((candidate) => candidate.role === 'build')) assert.ok(verifier.offLimits!.includes(lane.worktree), 'every task worktree is fenced off');
  assert.equal(w.strip().Build, 'built · 3 of 3 tasks');
  assert.equal(w.strip().Verify, '3/3 proved');
  // needs-you R6.S6: proved with no pull request is nobody's move here, and Home's row does not say "merge".
  assert.deepEqual(nextMove(w.spec(), w.lanes()), { group: 'done', hint: 'proved · no PR', href: `#/spec/${ID}/build` });

  // R10.S2: a built task is not retried.
  const retry = await w.post(`/api/specs/${ID}/tasks/T1/retry`);
  assert.deepEqual([retry.status, retry.body.error], [409, 'T1 is not failed or stopped.']);
  assert.equal(w.count('T1'), 1);

  // A task on its own is not a build.
  const [first, , last] = w.lanes().filter((lane) => lane.role === 'build');
  assert.equal((await w.post(`/api/lanes/${first!.id}/verify`)).status, 409);

  // needs-you R6.S2: Factree has no way to merge. The route is gone, the person's branch is where it was,
  // and the whole build is still on its own branch for them to find (R6.S4).
  assert.equal((await w.post(`/api/lanes/${last!.id}/merge`)).status, 404);
  assert.equal(checkedOut(), before);
  for (const file of ['T1.ts', 'T2.ts', 'T3.ts']) assert.ok(!existsSync(path.join(w.root, file)), `${file} is not in the checkout`);
  assert.equal(execFileSync('git', ['ls-tree', '-r', '--name-only', last!.branch], { cwd: w.root }).toString().split('\n').filter((file) => /^T[123]\.ts$/.test(file)).length, 3);
  assert.deepEqual(w.lanes().filter((lane) => lane.role === 'build').map((lane) => [lane.closed, existsSync(lane.worktree)]), [[undefined, true], [undefined, true], [undefined, true]]);
  assert.equal(w.strip().Build, 'built · 3 of 3 tasks');
});

test('tasks that list the same file take turns; a single task is a single agent', async (t) => {
  const play = script({
    tasks: tasksFile({ T1: { covers: 'R1.S1', touches: 'src/routes.ts' }, T2: { covers: 'R1.S2', touches: './src/routes.ts, src/x.ts' }, T3: { covers: 'R2.S1', touches: 'src/email.ts' } }),
    gates: { T1: gate() },
  });
  const w = await world(t, play);
  await build(w);
  // R6.S3: T1 and T3 together, T2 behind T1.
  await w.until('T3 built', () => w.spec().build?.tasks[2]?.status === 'built');
  assert.deepEqual(w.rows(), { T1: 'building…', T2: 'waits for T1', T3: 'built' });
  assert.equal(w.count('T2'), 0);
  play.gates.T1!.open();
  await w.until('T2 started, then all verified', () => w.count('T2') === 1 && w.count('verify') === 1);
  await w.quiet();
  assert.equal(w.strip().Build, 'built · 3 of 3 tasks');

  // R6.S4, and Build again from the same plan: no new planner.
  const solo = script({ tasks: tasksFile({ T1: { covers: 'R1.S1, R1.S2, R2.S1' } }) });
  const one = await world(t, solo);
  await build(one);
  await one.until('built and verified', () => one.strip().Build === 'built · 1 of 1 tasks' && one.count('verify') === 1);
  await one.quiet();
  assert.deepEqual([one.count('plan'), one.count('T1'), one.count('verify')], [1, 1, 1]);
  assert.equal(one.strip().Plan, 'planned · 1 task');
  assert.deepEqual((await build(one)).body, { planning: false });
  await one.until('built and verified again', () => one.spec().build!.no === 2 && one.strip().Build === 'built · 1 of 1 tasks' && one.count('verify') === 2);
  await one.quiet();
  assert.deepEqual([one.count('plan'), one.count('T1'), one.count('verify')], [1, 2, 2]);
});

test('a failed task holds back only what depends on it; retry builds that task alone and the build goes on', async (t) => {
  const play = script({
    tasks: tasksFile({ T1: { covers: 'R1.S1' }, T2: { covers: 'R1.S2' }, T3: { covers: 'R2.S1' }, T4: { covers: 'R2.S1', dependsOn: 'T2' } }),
    gates: { T1: gate(), T3: gate() },
    fail: new Set(['T2']),
  });
  const w = await world(t, play);
  await build(w);

  // R9.S1: T2 fails while T1 and T3 run; they land; T4 never starts; no verifier.
  await w.until('T2 failed', () => w.spec().build?.tasks[1]?.status === 'failed');
  assert.equal(w.lanes().filter((lane) => lane.role === 'build' && isLive(lane)).length, 2);
  assert.equal(w.strip().Build, 'building · 0 of 4 built · 1 failed');
  play.gates.T1!.open();
  play.gates.T3!.open();
  await w.quiet();
  assert.deepEqual(w.rows(), { T1: 'built', T2: 'failed', T3: 'built', T4: 'waits for T2' });
  assert.equal(w.strip().Build, '2 of 4 built · 1 failed');
  assert.deepEqual([w.count('T4'), w.count('verify')], [0, 0]);
  assert.deepEqual(nextMove(w.spec(), w.lanes()), { group: 'you', hint: '1 failed', href: `#/spec/${ID}/build` });

  // R10.S1: retry T2 alone, on the build so far; T4 follows by itself; the verifier starts once.
  assert.equal((await w.post(`/api/specs/${ID}/tasks/T2/retry`)).status, 201);
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
  assert.deepEqual([w.count('T1'), w.count('T2'), w.count('T3'), w.count('T4'), w.count('verify')], [1, 2, 1, 1, 1]);
  const retried = play.sessions.filter((session) => session.kind === 'T2')[1]!;
  assert.ok(retried.seen.includes('T1.ts') && retried.seen.includes('T3.ts'), 'the retry starts on the combined build');
  assert.match(retried.request.prompt, /An earlier agent for this task did not finish/);
  assert.equal(w.strip().Build, 'built · 4 of 4 tasks');
  const verifier = play.sessions.find((session) => session.kind === 'verify')!.request;
  for (const file of ['T1.ts', 'T2.ts', 'T3.ts', 'T4.ts']) assert.ok(existsSync(path.join(verifier.cwd, file)));
});

test('stopping one task agent leaves the others running', async (t) => {
  const play = script({ tasks: tasksFile({ T1: { covers: 'R1.S1, R1.S2' }, T2: { covers: 'R2.S1' } }), gates: { T1: gate(), T2: gate() } });
  const w = await world(t, play);
  await build(w);
  await w.until('both running', () => w.count('T1') === 1 && w.count('T2') === 1);
  // R9.S2
  assert.equal((await w.post(`/api/lanes/${w.lanes().find((lane) => lane.taskId === 'T2')!.id}/stop`)).status, 202);
  await w.until('T2 stopped', () => w.spec().build?.tasks[1]?.status === 'stopped');
  assert.deepEqual(w.rows(), { T1: 'building…', T2: 'stopped' });
  assert.ok(isLive(w.lanes().find((lane) => lane.taskId === 'T1')!));
  // Nothing plans again while the build runs: the route is gone, and a planner with a ready plan is not resumed.
  assert.equal((await w.post(`/api/specs/${ID}/plan`)).status, 404);
  assert.equal((await w.post(`/api/lanes/${w.spec().planLaneId}/resume`)).status, 409);
  assert.equal(w.count('plan'), 1);
});

test('work that does not combine fails its task; the retry starts from the build as it stands', async (t) => {
  const play = script({
    tasks: tasksFile({ T1: { covers: 'R1.S1, R1.S2' }, T2: { covers: 'R2.S1' } }),
    gates: { T2: gate() },
    writes: { T1: { 'src/routes.ts': 'one\n' }, T2: { 'src/routes.ts': 'two\n' } },
  });
  const w = await world(t, play);
  await build(w);
  await w.until('T1 built', () => w.spec().build?.tasks[0]?.status === 'built');
  play.gates.T2!.open();
  await w.quiet();

  // R8.S4: T2 is left out, the build holds T1's work only, and nothing is verified.
  assert.deepEqual(w.rows(), { T1: 'built', T2: 'failed · does not combine with T1' });
  const head = w.lanes().find((lane) => lane.id === w.spec().build!.headLaneId)!;
  assert.equal(head.taskId, 'T1');
  assert.equal(execFileSync('git', ['show', `${head.branch}:src/routes.ts`], { cwd: w.root }).toString(), 'one\n');
  assert.equal(w.count('verify'), 0);
  assert.equal(w.strip().Build, '1 of 2 built · 1 failed');

  // R10.S3: the retry's working copy already has T1's change.
  play.writes.T2 = { 'src/export.ts': 'two\n' };
  assert.equal((await w.post(`/api/specs/${ID}/tasks/T2/retry`)).status, 201);
  await w.until('the retry', () => w.count('T2') === 2);
  const retried = play.sessions.filter((session) => session.kind === 'T2')[1]!;
  assert.ok(retried.seen.includes('src/routes.ts'));
  assert.equal(readFileSync(path.join(retried.request.cwd, 'src/routes.ts'), 'utf8'), 'one\n');
  play.gates.T2!.open();
  await w.until('the verifier', () => w.count('verify') === 1);
  await w.quiet();
  assert.equal(w.strip().Build, 'built · 2 of 2 tasks');
});

test('a plan with a gap, a failed planner and an out-of-date plan build nothing; the planner is resumed', async (t) => {
  const play = script({ tasks: tasksFile({ T1: { covers: 'R1.S1' }, T2: { covers: 'R1.S2' } }) });
  const w = await world(t, play);

  // R3.S1: said on the Plan step, and no build agent.
  await build(w);
  await w.until('the plan is read', () => w.spec().plan !== undefined);
  await w.quiet();
  assert.equal(w.strip().Plan, 'plan not ready · R2.S1 has no task');
  assert.equal(w.strip().Build, 'waits for a plan');
  assert.equal(w.lanes().filter((lane) => lane.role === 'build').length, 0);
  assert.equal(nextMove(w.spec(), w.lanes()).hint, 'plan not ready');

  // needs-you R5.S4: a plan with a gap is resumed, in the same lane. R1.S5: it fails; nothing builds; resumed again.
  const planner = w.spec().planLaneId!;
  const resume = (text?: string) => w.post(`/api/lanes/${planner}/resume`, { text });
  assert.equal(planCanResume(w.spec()), true);
  play.planFails = true;
  play.gates.plan = gate();
  assert.equal((await resume()).status, 202);
  assert.equal(w.strip().Plan, 'planning…');
  assert.equal(planCanResume(w.spec()), false);
  assert.equal((await resume()).status, 409);
  await w.until('the planner runs again', () => w.count('plan') === 2);
  // It is told what was wrong with the plan it left, as the same session, lent its tools and its two files again.
  const again = play.sessions.at(-1)!.request;
  assert.equal(again.resume, 's');
  assert.match(again.prompt, /^The plan you left is not ready: R2\.S1 has no task\./);
  assert.deepEqual(again.tools?.map((tool) => tool.name), ['ask_user', 'check_plan']);
  assert.equal((await again.beforeEdit(path.join(w.root, specFile(ID)))).proceed, false);
  assert.equal((await again.beforeEdit(path.join(w.root, specFile(ID, 'tasks.md')))).proceed, true);
  assert.deepEqual(nextMove(w.spec(), w.lanes()), { group: 'working', hint: 'planning', href: `#/spec/${ID}/plan` });
  play.gates.plan.open();
  await w.quiet();
  assert.equal(w.strip().Plan, 'plan failed');
  assert.equal(w.lanes().filter((lane) => lane.role === 'build').length, 0);

  assert.equal(nextMove(w.spec(), w.lanes()).hint, 'plan failed');

  // needs-you R5.S6: a good plan this time, and it builds by itself.
  play.planFails = false;
  play.tasks = tasksFile(THREE);
  delete play.gates.plan;
  assert.equal((await resume()).status, 202);
  await w.until('built and verified', () => w.strip().Build === 'built · 3 of 3 tasks' && w.count('verify') === 1);
  await w.quiet();
  assert.equal(w.count('plan'), 3);
  assert.deepEqual(w.lanes().filter((lane) => lane.role === 'plan').map((lane) => lane.id), [planner], 'the same planner each time, not a new one');
  // needs-you R5.S5: a ready plan leaves nothing to resume.
  assert.equal(w.strip().Plan, 'planned · 3 tasks');
  assert.equal(planCanResume(w.spec()), false);
  assert.deepEqual(await resume(), { status: 409, body: { error: `${ID} has a ready plan; there is nothing to resume.` } });

  // R1.S3: the spec's behaviour changes and is approved again: the plan is out of date, and B plans.
  writeFileSync(path.join(w.root, specFile(ID)), specText('two links'));
  await w.app.specs.scan();
  assert.equal(w.strip().Plan, 'plan out of date');
  w.app.approvals.approve(ID, 'Test');
  assert.equal(w.strip().Plan, 'plan out of date');
  play.gates.plan = gate();
  const builds = w.lanes().filter((lane) => lane.role === 'build').length;
  assert.deepEqual((await build(w)).body, { planning: true });
  await w.until('the fourth planner has started', () => w.count('plan') === 4);
  assert.equal(w.lanes().filter((lane) => lane.role === 'build').length, builds);
  assert.equal(w.strip().Plan, 'planning…');
});

test('a stopped planner is resumed from where it was, with or without a message, and its plan then builds', async (t) => {
  const play = script({ questions: [['Reuse the existing CSV writer for exports?', 'Yes']], gates: { plan: gate(), T1: gate(), T2: gate(), T3: gate() } });
  const w = await world(t, play);
  await build(w);
  await w.until('the question', () => w.lanes().some((lane) => lane.questions.length === 1));
  const planner = w.spec().planLaneId!;
  const view = () => w.lanes().find((lane) => lane.id === planner)!;
  await w.post(`/api/lanes/${planner}/questions/${view().questions[0]!.questionId}`, { answer: 'No, write a new one' });
  await w.until('the planner is at work', () => play.replies.length === 1);

  // R5.S1: stopped, it can be resumed; a running one cannot.
  assert.equal(planCanResume(w.spec()), false);
  assert.equal((await w.post(`/api/lanes/${planner}/resume`)).status, 409);
  await w.post(`/api/lanes/${planner}/stop`);
  await w.quiet();
  assert.equal(w.strip().Plan, 'plan stopped');
  assert.equal(planCanResume(w.spec()), true);

  // R5.S2: nothing typed. The same lane runs again, its transcript kept, and the strip says so.
  play.questions = [];
  const before = view().feed.length;
  assert.equal((await w.post(`/api/lanes/${planner}/resume`)).status, 202);
  assert.equal(w.strip().Plan, 'planning…');
  assert.ok(isLive(view()));
  assert.ok(view().feed.length > before && view().feed.some((entry) => entry.text === 'answered · No, write a new one'));
  await w.until('the planner runs again', () => w.count('plan') === 2);
  assert.equal(play.sessions[1]!.request.resume, 's');
  assert.match(play.sessions[1]!.request.prompt, /^Carry on from where you stopped/);
  assert.equal(view().feed.filter((entry) => entry.kind === 'you').length, 0);

  // R5.S3: stopped again, and resumed with a message: it is the person's line in the transcript and the session's prompt.
  await w.post(`/api/lanes/${planner}/stop`);
  await w.quiet();
  // One question was asked before the stop: two are left, however often the planner is resumed.
  play.questions = [['a?', 'Yes'], ['b?', 'Yes'], ['c?', 'Yes']];
  assert.equal((await w.post(`/api/lanes/${planner}/resume`, { text: ' Split it into two tasks ' })).status, 202);
  await w.until('the planner runs a third time', () => w.count('plan') === 3);
  assert.equal(play.sessions[2]!.request.prompt, 'Split it into two tasks');
  assert.ok(view().feed.some((entry) => entry.kind === 'you' && entry.text === 'Split it into two tasks'));
  for (const text of ['a?', 'b?']) {
    await w.until(`question ${text}`, () => view().questions[0]?.text === text);
    await w.post(`/api/lanes/${planner}/questions/${view().questions[0]!.questionId}`, { answer: 'Yes' });
  }
  await w.until('the third question is refused', () => play.replies.length === 4);
  assert.match(play.replies[3]!, /^You have no questions left/);
  assert.equal(view().questions.length, 0);

  // R5.S6: it finishes with a ready plan, and the build agents start by themselves.
  play.gates.plan!.open();
  await w.until('three build agents', () => w.count('T1') === 1 && w.count('T2') === 1 && w.count('T3') === 1);
  assert.equal(w.strip().Plan, 'planned · 3 tasks');
  assert.equal(w.lanes().filter((lane) => lane.role === 'plan').length, 1);
  // What the person answered before the first stop is still put into the design the planner left it out of.
  assert.match(readFileSync(path.join(w.root, specFile(ID, 'design.md')), 'utf8'), /Reuse the existing CSV writer for exports\? No, write a new one, because the person decided it when asked, confirmed by Test\./);
  // R5.S5, and no planner beside a build.
  assert.equal((await w.post(`/api/lanes/${planner}/resume`)).status, 409);
});

test('a planner that never got a session is run again from its brief, in the same lane', async (t) => {
  const play = script({ planFails: true, noSession: true });
  const w = await world(t, play);
  await build(w);
  await w.quiet();
  assert.equal(w.strip().Plan, 'plan failed');
  const planner = w.spec().planLaneId!;
  assert.equal(w.lanes().find((lane) => lane.id === planner)!.sessionId, undefined);
  assert.equal(planCanResume(w.spec()), true);

  play.planFails = false;
  assert.equal((await w.post(`/api/lanes/${planner}/resume`, { text: 'Keep it to three tasks' })).status, 202);
  await w.until('built', () => w.strip().Build === 'built · 3 of 3 tasks');
  await w.quiet();
  const [first, second] = play.sessions.filter((session) => session.kind === 'plan').map((session) => session.request);
  assert.equal(second!.resume, undefined);
  assert.equal(second!.prompt, `${first!.prompt}\n\nKeep it to three tasks`);
  assert.equal(w.lanes().filter((lane) => lane.role === 'plan').length, 1);
});

test('a ready plan that was never built builds from the plan, with no new planner', async (t) => {
  const play = script({ gates: { T1: gate(), T2: gate(), T3: gate() } });
  const w = await world(t, play, false);
  // R1.S2: a ready plan, written for the spec as it reads, from which nothing has been built.
  const plan = parsePlan(DESIGN, tasksFile(THREE));
  w.app.log.append(`spec:${ID}`, { type: 'spec.planned', data: { laneId: 'earlier', behaviourHash: w.spec().behaviourHash, design: plan.design, tasks: plan.tasks, problem: null } });
  w.app.approvals.approve(ID, 'Test');
  await w.app.settled();
  assert.deepEqual([w.strip().Plan, w.strip().Build, w.lanes().length], ['planned · 3 tasks', 'ready to build', 0]);
  assert.deepEqual((await build(w)).body, { planning: false });
  // Sessions start a moment after their lanes, in no fixed order: wait for all three.
  await w.until('three build agents', () => w.count('T1') === 1 && w.count('T2') === 1 && w.count('T3') === 1);
  assert.equal(w.count('plan'), 0);
});
