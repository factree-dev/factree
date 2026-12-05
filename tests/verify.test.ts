import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp, type App } from '../src/server/app.ts';
import { instructionsFor } from '../src/server/lanes/instructions.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import { trespass } from '../src/server/runtime/off-limits.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { parseSpec, specKey } from '../src/server/specs/parse.ts';
import { approvalBlocker, validateSpec } from '../src/server/specs/validate.ts';
import { verifierPrompt } from '../src/server/verify/prompt.ts';
import { reportTool, type ScenarioReport } from '../src/server/verify/report-tool.ts';
import { SPECS_DIR, specFile, specFolder } from '../src/shared/home.ts';
import type { FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { isApproved, projectSpecs, score } from '../src/shared/specs.ts';
import { tempRepo, waitFor } from './helpers.ts';

const SPEC_ID = 'team-invites';
const SPEC = `---
id: team-invites
title: Team invites with expiring links
owner: maya
sources:
  - INV-42
retired: []
---
# Team invites with expiring links

## Purpose
Let admins invite people by link.

## Scope
**In:** invite links. **Out:** bulk invites.
**Anti-goals:** a revoked link that still lets someone in.

## Requirements

### Requirement: R1 Accepting an invite
The invite service SHALL add the invitee to the team when a valid link is opened.
Source: INV-42

#### Scenario: S1 Invitee accepts in time
- **GIVEN** an invite sent 71 hours ago
- **WHEN** the invitee opens the link
- **THEN** they join the team

#### Scenario: S2 Revoked link is refused [red]
- **GIVEN** an invite an admin has revoked
- **WHEN** the invitee opens the link
- **THEN** the page says "This invite was revoked"

\`\`\`md
#### Scenario: S9 Not a scenario, it is inside a code block
\`\`\`

## Sketch
\`\`\`flow
Email -> Invite page : open link [R1.S1, R1.S2]
Invite page -> Team : accept [R1.S1]
\`\`\`

## Code
Not built yet. The token lives in invites/service.ts.

## Decisions
- D1 Links last 72 hours, because security asked. (2026-12-01, Maya)

## Open questions
None yet.
`;

test('parseSpec reads ids, front matter, questions and the flow', () => {
  const spec = parseSpec(SPEC);
  assert.equal(spec.frontMatter.id, 'team-invites');
  assert.deepEqual(spec.frontMatter.sources, ['INV-42']);
  assert.deepEqual(spec.requirements, [
    { id: 'R1', name: 'Accepting an invite', statement: 'The invite service SHALL add the invitee to the team when a valid link is opened.', source: 'INV-42', blockedBy: [] },
  ]);
  assert.deepEqual(
    spec.scenarios.map(({ id, name, requirementId }) => ({ id, name, requirementId })),
    [
      { id: 'R1.S1', name: 'Invitee accepts in time', requirementId: 'R1' },
      { id: 'R1.S2', name: 'Revoked link is refused [red]', requirementId: 'R1' },
    ],
  );
  assert.deepEqual(spec.scenarios[0]!.steps, ['**GIVEN** an invite sent 71 hours ago', '**WHEN** the invitee opens the link', '**THEN** they join the team']);
  assert.deepEqual(spec.flow[0], { from: 'Email', to: 'Invite page', action: 'open link', scenarios: ['R1.S1', 'R1.S2'] });
  assert.deepEqual(validateSpec(spec, SPEC_ID), []);
  assert.equal(approvalBlocker(spec, []), null);

  // The verifier's brief is behaviour only: nothing about where the code lives or why it is built that way.
  assert.ok(spec.behaviour.includes('This invite was revoked') && spec.behaviour.includes('Anti-goals'));
  for (const leak of ['invites/service.ts', 'security asked', 'Source: INV-42']) assert.ok(!spec.behaviour.includes(leak), `${leak} stays out`);

  // Plain OpenSpec, without ids, still reads: ids are positions.
  const plain = parseSpec('## Requirements\n### Requirement: Greeting\nIt SHALL greet.\n#### Scenario: Plain\n- **WHEN** x\n- **THEN** y\n#### Scenario: Named\n- **WHEN** x\n- **THEN** y\n');
  assert.deepEqual(plain.scenarios.map((scenario) => scenario.id), ['R1.S1', 'R1.S2']);
  assert.equal(specKey('INV-42-team-invites'), 'INV-42');
});

test('validateSpec finds what would stop a build, and flags vague words', () => {
  const broken = parseSpec(`---
id: other-name
sources: []
retired: [R9]
---
## Scope
**In:** x
## Requirements
### Requirement: R1 Speed
The service handles large teams fast.
Blocked by: Q1
### Requirement: R9 Reused
The service SHALL export.
#### Scenario: S1 No then
- **WHEN** an admin exports
#### Scenario: S2 Vague
- **WHEN** a large team is exported
- **THEN** it works
## Sketch
\`\`\`flow
nowhere
A -> B : go [R7.S1]
\`\`\`
## Open questions
- Q1 How large? Owner: Maya. Blocks: R1, R5.
`);
  const problems = validateSpec(broken, SPEC_ID);
  const errors = problems.filter((problem) => problem.level === 'error').map((problem) => problem.message);
  const warnings = problems.filter((problem) => problem.level === 'warning').map((problem) => problem.message);
  for (const expected of [
    /id "other-name" does not match/,
    /R1 does not say SHALL or MUST/,
    /R1 has no scenario/,
    /R9 is listed as retired/,
    /R9\.S1 needs a \*\*WHEN\*\* and a \*\*THEN\*\*/,
    /Q1 blocks R5, which is not a requirement/,
    /Flow line "nowhere" has no "->"/,
    /flow cites R7\.S1/,
  ]) assert.ok(errors.some((message) => expected.test(message)), `error: ${expected}`);
  for (const expected of [/no sources/, /Anti-goals/, /R1 says "large"/, /R9\.S2 says "large"/, /Missing the "Purpose" section/]) {
    assert.ok(warnings.some((message) => expected.test(message)), `warning: ${expected}`);
  }
  assert.match(approvalBlocker(broken, problems)!, /does not match/);

  const blocked = parseSpec('## Requirements\n### Requirement: R1 A\nIt SHALL a.\nBlocked by: Q1\n#### Scenario: S1 a\n- **WHEN** a\n- **THEN** b\n## Open questions\n- Q1 Which? Owner: Maya. Blocks: R1.\n');
  assert.match(approvalBlocker(blocked, validateSpec(blocked, 'x').filter((problem) => problem.level === 'error'))!, /R1 is blocked by open question Q1/);
});

test('validator: a clean spec has no problems; a vague word and an unproven flow step are each reported', () => {
  const problems = (markdown: string) => validateSpec(parseSpec(markdown), SPEC_ID);
  assert.deepEqual(problems(SPEC), []);
  const rough = problems(SPEC.replace('they join the team', 'they join the team soon').replace('Invite page -> Team : accept [R1.S1]', 'Invite page -> Team : accept'));
  assert.equal(rough.find((problem) => problem.kind === 'vague')?.at, 'R1.S1');
  assert.ok(rough.some((problem) => problem.kind === 'gap'));
});

test('off-limits paths are refused for file tools, searches and shell commands', () => {
  const fence = ['/repo/.factree/worktrees/lane-1', '/home/me/.claude/projects'];
  assert.match(trespass({ file_path: '/repo/.factree/worktrees/lane-1/src/a.ts' }, '/w', fence)!, /off limits/);
  assert.match(trespass({ file_path: '../lane-1/a.ts' }, '/repo/.factree/worktrees/lane-2', fence)!, /off limits/);
  assert.match(trespass({ command: 'cat /home/me/.claude/projects/x/y.jsonl' }, '/w', fence)!, /off limits/);
  assert.match(trespass({ pattern: 'foo', path: '/home/me/.claude/projects' }, '/w', fence)!, /off limits/);
  assert.equal(trespass({ file_path: '/repo/.factree/worktrees/lane-10/a.ts' }, '/w', fence), null, 'a sibling with the same prefix is fine');
  assert.equal(trespass({ command: 'npm test' }, '/w', fence), null);
  assert.equal(trespass({ file_path: '/anything' }, '/w', []), null);
});

test('a search from above an off-limits path, or a pattern that climbs into one, is refused', () => {
  const fence = ['/repo/.factree/specs'];
  const cwd = '/repo/.factree/worktrees/lane-2';
  for (const search of [
    { pattern: 'Approach', path: '/repo' },
    { pattern: 'Approach', path: '/' },
    { pattern: 'Approach', path: '../..' },
    { pattern: '../../specs/**/*.md' },
    { pattern: '../../*/link-report/design.md' },
    { pattern: '../specs/**', path: '/repo/.factree/worktrees' },
    { pattern: '/repo/.factree/*/link-report/*' },
  ]) assert.match(trespass(search, cwd, fence) ?? '', /off limits/, JSON.stringify(search));
  for (const search of [{ pattern: 'Approach' }, { pattern: 'src/**/*.ts' }, { pattern: 'x', path: cwd }, { pattern: '/' }, { pattern: '/api/.*' }, { pattern: '**/specs/*.md' }]) {
    assert.equal(trespass(search, cwd, fence), null, JSON.stringify(search));
  }
  assert.equal(trespass({ file_path: `${cwd}/README.md` }, cwd, fence), null, 'its own worktree stays readable');
  assert.match(trespass({ file_path: '~/secret/design.md' }, cwd, [path.join(homedir(), 'secret')])!, /off limits/);
});

test('a link into an off-limits path is refused', () => {
  const { root, cleanup } = tempRepo();
  try {
    const specs = path.join(root, SPECS_DIR);
    mkdirSync(path.join(specs, SPEC_ID), { recursive: true });
    writeFileSync(path.join(specs, SPEC_ID, 'design.md'), 'x');
    symlinkSync(specs, path.join(root, 'link'));
    assert.match(trespass({ file_path: `link/${SPEC_ID}/design.md` }, root, [specs])!, /off limits/);
    assert.match(trespass({ pattern: 'x', path: 'link' }, root, [specs])!, /off limits/);
  } finally {
    cleanup();
  }
});

test('the verifier is briefed by the spec alone', () => {
  const { scenarios, behaviour } = parseSpec(SPEC);
  const prompt = verifierPrompt({ title: 'Team invites', behaviour, scenarios });
  assert.ok(prompt.includes('- R1.S1 · Invitee accepts in time'));
  assert.ok(!prompt.includes('invites/service.ts'), 'the Code section never reaches the verifier');
  assert.ok(prompt.includes('This invite was revoked'));
  assert.ok(prompt.includes('never seen how this code was written'));
});

test('the report tool records clipped reports and nothing it refuses', async () => {
  const reports: ScenarioReport[] = [];
  const tool = reportTool(['R1.S1'], (report) => reports.push(report));
  await tool.handle({ scenario: 'R9.S9', status: 'checking' });
  await tool.handle({ scenario: 'R1.S1', status: 'maybe' });
  await tool.handle({ scenario: 'R1.S1', status: 'pass', method: 'api' });
  assert.deepEqual(reports, []);
  assert.equal(await tool.handle({ scenario: 'R1.S1', status: 'checking' }), 'Noted: checking R1.S1.');
  assert.equal(await tool.handle({ scenario: 'R1.S1', status: 'fail', method: 'm'.repeat(100), detail: 'd'.repeat(5000), got: 'g'.repeat(500) }), 'Recorded: R1.S1 fail.');
  assert.deepEqual(reports[0], { scenarioId: 'R1.S1', status: 'checking' });
  const ruling = reports[1]!;
  assert.ok(ruling.status === 'fail');
  assert.deepEqual([ruling.method.length, ruling.detail.length, ruling.got!.length, ruling.expected], [80, 4000, 400, undefined]);
});

test('a verifier outside a lane gets the same standing instructions', () => {
  const text = instructionsFor({ role: 'verify', branch: 'main', ports: [5990, 5999] });
  assert.ok(text.includes('on branch main') && text.includes('You are verifying, not building') && text.includes('ports 5990-5999'));
  assert.ok(!text.includes('Nobody is asked for permission'));
});

// --- the whole loop, with a scripted runtime that records what each session was given ---

let repo: ReturnType<typeof tempRepo>;
let app: App;
let base: string;
const requests: SessionRequest[] = [];

before(async () => {
  repo = tempRepo();
  mkdirSync(path.join(repo.root, specFolder(SPEC_ID)), { recursive: true });
  writeFileSync(path.join(repo.root, specFile(SPEC_ID)), SPEC);
  const fake = new FakeRuntime();
  const recording: Runtime = {
    name: 'fake',
    run: (request) => {
      requests.push(request);
      return fake.run(request);
    },
  };
  app = await createApp({ repoRoot: repo.root, runtime: recording, permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web') });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
  repo.cleanup();
});

const post = (url: string, body: unknown = {}) =>
  fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const spec = () => projectSpecs(app.log.since(0)).specs.find((candidate) => candidate.id === SPEC_ID)!;
const lane = (laneId: string) => projectLine(app.log.since(0)).lanes.find((candidate) => candidate.id === laneId)!;
const finished = (laneId: string) => waitFor(app.log, (event: FactoryEvent) => event.laneId === laneId && event.type === 'lane.finished');
/** Answer the scripted build's one question, then wait for it to land. */
async function land(laneId: string): Promise<void> {
  const ask = await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'permission.requested');
  assert.ok(ask.type === 'permission.requested');
  app.lanes.answer(laneId, ask.data.requestId, true);
  await finished(laneId);
}
/** The verify lane that checks `buildLaneId`, once it has finished. */
async function verified(buildLaneId: string): Promise<string> {
  const created = await waitFor(app.log, (event) => event.type === 'lane.created' && event.data.verifies === buildLaneId);
  await finished(created.laneId);
  return created.laneId;
}

test('a spec on disk lands on The Line with its scenarios', () => {
  assert.equal(spec().title, 'Team invites with expiring links');
  assert.deepEqual(spec().scenarios.map((scenario) => scenario.status), ['unverified', 'unverified']);
  assert.deepEqual(spec().problems, []);
  assert.equal(isApproved(spec()), false);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo.root }).toString(), '');
});

test('build, verify in a fresh context, send the red one back, verify again, discard', async () => {
  // B on a draft written by hand approves it in the person's name and plans it, in one go; the ready plan
  // then builds by itself, one agent per task.
  const response = await post(`/api/specs/${SPEC_ID}/build`);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { planning: true });
  assert.equal(spec().approvedBy, 'Test');
  assert.equal((await post(`/api/specs/${SPEC_ID}/approve`, { by: 'Maya' })).status, 409, 'already approved');
  const { laneId: buildId } = await waitFor(app.log, (event) => event.type === 'lane.created' && event.data.taskId === 'T1');
  assert.equal(lane(buildId).specId, SPEC_ID);
  await finished(buildId);

  // Landing starts the verifier by itself: one green, one red.
  const verifyId = await verified(buildId);
  assert.equal(lane(verifyId).role, 'verify');
  assert.deepEqual(spec().scenarios.map((scenario) => scenario.status), ['pass', 'fail']);
  assert.deepEqual(score(spec()), { passed: 1, failed: 1, total: 2 });
  assert.equal(spec().run, 1);
  assert.equal(spec().scenarios[1]!.got, 'the wrong thing');

  // Fresh context, enforced: its own worktree at the built commit, briefed by the spec,
  // fenced off from the build's worktree, the specs folder, the event log and session transcripts, unable to edit.
  const [planRequest, buildRequest, verifyRequest] = [requests[0]!, requests[1]!, requests[2]!];
  assert.equal(planRequest.cwd, repo.root);
  assert.notEqual(verifyRequest.cwd, buildRequest.cwd);
  assert.ok(existsSync(path.join(verifyRequest.cwd, 'fake', 'R1.txt')), 'the verifier sees the built software');
  assert.ok(!verifyRequest.prompt.includes('Build task T1') && !verifyRequest.prompt.includes('## Approach'), 'and none of the build brief or the design');
  const log = ['events.db', 'events.db-wal', 'events.db-shm'].map((file) => path.join(repo.root, '.factree', file));
  for (const fenced of [buildRequest.cwd, path.join(repo.root, SPECS_DIR), ...log, path.join(homedir(), '.claude', 'projects')]) {
    assert.ok(verifyRequest.offLimits!.includes(fenced), `${fenced} is off limits`);
  }
  const design = path.join(repo.root, specFile(SPEC_ID, 'design.md'));
  assert.ok(existsSync(design));
  assert.match(trespass({ file_path: design }, verifyRequest.cwd, verifyRequest.offLimits!)!, /off limits/);
  assert.equal(trespass({ file_path: path.join(verifyRequest.cwd, 'fake', 'R1.txt') }, verifyRequest.cwd, verifyRequest.offLimits!), null);
  assert.equal((await verifyRequest.beforeEdit(path.join(verifyRequest.cwd, 'x.ts'))).proceed, false);
  assert.equal(verifyRequest.instructions, instructionsFor({ role: 'verify', branch: lane(verifyId).branch, ports: [Number(verifyRequest.env!.PORT), Number(verifyRequest.env!.PORT) + 9] }));
  assert.equal(await verifyRequest.tools![0]!.handle({ scenario: 'S9', status: 'pass' }), 'Unknown scenario. Use one of: R1.S1, R1.S2.');
  assert.match(await verifyRequest.tools![0]!.handle({ scenario: 'R1.S1', status: 'pass' }), /needs `method` and `detail`/);

  // Only a failing scenario goes back; the fix builds on the verified work.
  assert.equal((await post(`/api/specs/${SPEC_ID}/scenarios/R1.S1/rebuild`)).status, 409);
  const { laneId: fixId } = (await (await post(`/api/specs/${SPEC_ID}/scenarios/R1.S2/rebuild`)).json()) as { laneId: string };
  assert.equal(lane(fixId).title, 'Fix R1.S2 · Revoked link is refused [red]');
  await land(fixId);
  assert.ok(requests.find((request) => request.prompt.startsWith('Fix R1.S2'))!.prompt.includes('Got: the wrong thing'));
  await verified(fixId);
  assert.deepEqual(score(spec()), { passed: 2, failed: 0, total: 2 });
  assert.equal(spec().run, 2);

  // needs-you R6.S2: nothing merges the fix into the user's branch; it stays on its own branch. The superseded build is discarded.
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.root }).toString();
  assert.equal((await post(`/api/lanes/${fixId}/merge`)).status, 404, 'there is no merge route');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.root }).toString(), head);
  assert.ok(!existsSync(path.join(repo.root, 'factree-fake.txt')), 'the fix is not in the checkout');
  assert.equal(lane(fixId).closed, undefined);
  assert.equal(execFileSync('git', ['show', `${lane(fixId).branch}:factree-fake.txt`], { cwd: repo.root }).toString().split('\n').filter((line) => line.startsWith('Fix R1.S2')).length, 1);
  assert.equal((await post(`/api/lanes/${buildId}/discard`)).status, 200);
  assert.equal(lane(buildId).closed, 'discarded');
  assert.equal(execFileSync('git', ['branch', '--list', lane(buildId).branch], { cwd: repo.root }).toString(), '');
  assert.equal((await post(`/api/lanes/${buildId}/verify`)).status, 409);
});

test('an edit to behaviour makes the spec a draft and its scenarios unproven; other edits do not', async () => {
  const file = path.join(repo.root, specFile(SPEC_ID));
  writeFileSync(file, SPEC.replace('because security asked', 'because legal asked'));
  await app.specs.scan();
  assert.deepEqual(spec().scenarios.map((scenario) => scenario.status), ['pass', 'pass'], 'a decision changed, the behaviour did not');
  assert.equal(isApproved(spec()), true);

  writeFileSync(file, SPEC.replace('71 hours', '47 hours'));
  await app.specs.scan();
  await app.specs.scan();
  assert.deepEqual(spec().scenarios.map((scenario) => scenario.status), ['unverified', 'unverified']);
  assert.equal(isApproved(spec()), false);
  assert.equal(app.log.since(0).filter((event) => event.type === 'spec.loaded').length, 3);

  // A spec with an error cannot be approved.
  writeFileSync(file, SPEC.replace('- **THEN** they join the team\n', ''));
  await app.specs.scan();
  const refused = await post(`/api/specs/${SPEC_ID}/approve`, { by: 'Maya' });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /R1\.S1 needs a \*\*WHEN\*\* and a \*\*THEN\*\*/);
});

test('a spec is written from a sentence: one question on the page, a file under .factree/specs/, nothing else touched', async () => {
  const response = await post('/api/specs', { request: 'Export a team as CSV' });
  assert.equal(response.status, 201);
  const { laneId } = (await response.json()) as { laneId: string };
  assert.equal(lane(laneId).role, 'spec');

  const asked = await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'question.asked');
  assert.ok(asked.type === 'question.asked');
  assert.deepEqual(asked.data.options, ['retry once', 'fail silently']);
  assert.equal(lane(laneId).state, 'needs-you');
  assert.equal((await post(`/api/lanes/${laneId}/questions/${asked.data.questionId}`, { answer: '  ' })).status, 409);
  assert.equal((await post(`/api/lanes/${laneId}/questions/${asked.data.questionId}`, { answer: 'retry once' })).status, 202);
  await finished(laneId);

  assert.equal(lane(laneId).state, 'landed');
  assert.equal(lane(laneId).draftedSpecId, 'export-a-team-as-csv');
  assert.equal(lane(laneId).worktree, repo.root, 'it works in the checkout, so the file is where the user expects it');
  const written = readFileSync(path.join(repo.root, specFile('export-a-team-as-csv')), 'utf8');
  assert.ok(written.includes('- **THEN** retry once'), 'the answer went into the spec');

  await app.specs.scan();
  const drafted = projectSpecs(app.log.since(0)).specs.find((candidate) => candidate.id === 'export-a-team-as-csv')!;
  // Nothing in it is open, so nobody is asked to approve: the flow approves it and a planner starts.
  assert.deepEqual({ problems: drafted.problems, blocker: drafted.blocker, approvedBy: drafted.approvedBy }, { problems: [], blocker: null, approvedBy: 'flow · nothing open' });
  const planner = await waitFor(app.log, (event) => event.type === 'lane.created' && event.data.role === 'plan' && event.data.specId === 'export-a-team-as-csv');
  assert.ok(planner);

  // A spec run has no worktree or branch of its own: there is nothing to throw away.
  assert.equal((await post(`/api/lanes/${laneId}/discard`)).status, 409);
  assert.ok(existsSync(path.join(repo.root, 'README.md')));
  assert.equal((await post('/api/specs', { request: 'x', specId: 'nope' })).status, 409);
});
