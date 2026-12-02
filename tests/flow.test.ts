// specs/spec-approval, R5-R7 and the changed R1 and R4: nothing waits for a person unless something is open.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp, type App } from '../src/server/app.ts';
import type { Runtime, SessionRequest, SessionResult } from '../src/server/runtime/runtime.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { isLive, projectLine } from '../src/shared/lanes.ts';
import { isApproved, projectSpecs } from '../src/shared/specs.ts';
import { standing } from '../src/web/standing.ts';
import { tempRepo, waitFor } from './helpers.ts';

const spec = (id: string, extra: { blockedBy?: string; questions?: string; then?: string } = {}): string =>
  `---
id: ${id}
title: ${id}
owner: maya
sources:
  - conversation
retired: []
---
# ${id}

## Purpose
Export a team's links.

## Scope
**In:** export. **Out:** import.
**Anti-goals:** dropped rows.

## Requirements

### Requirement: R1 Export
The export service SHALL include one row per active link.
${extra.blockedBy ? `Blocked by: ${extra.blockedBy}\n` : ''}
#### Scenario: S1 Two links
- **GIVEN** a team with 2 active links
- **WHEN** an admin exports the team
${extra.then ?? '- **THEN** the report has 2 data rows'}

## Code
Not built yet.

## Decisions
None yet.

## Open questions
${extra.questions ?? 'None yet.'}
`;

/** What the next spec agent writes and whether it then hangs until stopped; planners just run until stopped. */
const play: { text: string; hang: boolean } = { text: '', hang: false };
const untilStopped = (request: SessionRequest): Promise<SessionResult> =>
  new Promise((resolve) => (request.signal.aborted ? resolve({ ok: false }) : request.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true })));
const runtime: Runtime = {
  name: 'scripted',
  run: async (request) => {
    request.emit({ type: 'session.started', data: { sessionId: 's', model: 'm' } });
    const report = request.tools?.find((lent) => lent.name === 'report_spec');
    if (!report) return untilStopped(request); // a planner: counted by its lane, never finishes by itself
    const id = /specs\/([\w-]+)\/spec\.md|"([\w-]+)"/.exec(request.prompt)?.slice(1).find(Boolean) ?? /: (\S+)$/m.exec(request.prompt.split('\n', 1)[0]!)![1]!;
    mkdirSync(path.join(request.cwd, specFolder(id)), { recursive: true });
    writeFileSync(path.join(request.cwd, specFile(id)), play.text);
    await report.handle({ id });
    return play.hang ? untilStopped(request) : { ok: true };
  },
};

let repo: ReturnType<typeof tempRepo>;
let app: App;
let base: string;

before(async () => {
  repo = tempRepo();
  app = await createApp({ repoRoot: repo.root, runtime, permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web') });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
after(async () => {
  await app.close();
  repo.cleanup();
});

const post = (url: string, body: unknown = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const view = (id: string) => projectSpecs(app.log.since(0)).specs.find((candidate) => candidate.id === id)!;
const lanes = () => projectLine(app.log.since(0)).lanes;
const planners = (id: string) => lanes().filter((lane) => lane.role === 'plan' && lane.specId === id);
const strip = (id: string) => standing(view(id), lanes()).map((station) => station.text);
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
/** Have a spec agent write `text` as the spec `id`, and wait for it to finish. */
async function written(id: string, text: string, request = `Write ${id}`): Promise<void> {
  play.text = text;
  play.hang = false;
  const { laneId } = (await (await post('/api/specs', { request: `${request}: ${id}` })).json()) as { laneId: string };
  await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'lane.finished');
  await settle();
}
/** Stop this spec's agents and wait for them, and only them, to end. */
const stopAgents = async (id: string) => {
  for (const lane of lanes().filter((candidate) => candidate.specId === id && isLive(candidate))) {
    app.lanes.stop(lane.id);
    await waitFor(app.log, (event) => event.laneId === lane.id && event.type === 'lane.finished');
  }
};

test('R5.S1, R6.S1: a spec an agent wrote with nothing open is approved and planned with no key pressed', async () => {
  await written('link-report', spec('link-report'));
  assert.equal(view('link-report').approvedBy, 'flow · nothing open');
  assert.equal(planners('link-report').length, 1);
  assert.deepEqual(strip('link-report').slice(0, 2), ['approved by flow · nothing open', 'planning…']);
  await stopAgents('link-report');
});

test('R5.S2, R4.S1: a blocking question holds the spec back, and Build says by what', async () => {
  await written('blocked', spec('blocked', { blockedBy: 'Q1', questions: '- Q1 Include deleted links? Owner: Maya. Blocks: R1.' }));
  assert.equal(isApproved(view('blocked')), false);
  assert.equal(strip('blocked')[0], 'draft · not ready');
  assert.match(view('blocked').blocker!, /R1 is blocked by open question Q1/);
  assert.equal(planners('blocked').length, 0);

  const refused = await post('/api/specs/blocked/build');
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /R1 is blocked by open question Q1/);
  assert.equal(lanes().filter((lane) => lane.specId === 'blocked').length, 0);
});

test('R5.S7: answering the blocking question through a change lets it go on by itself', async () => {
  play.text = spec('blocked');
  const { laneId } = (await (await post('/api/specs', { request: 'Q1: yes, include them', specId: 'blocked' })).json()) as { laneId: string };
  await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'lane.finished');
  await settle();
  assert.equal(view('blocked').approvedBy, 'flow · nothing open');
  assert.equal(planners('blocked').length, 1);
  await stopAgents('blocked');
});

test('R5.S3: an open question that blocks nothing holds nothing back', async () => {
  await written('audit', spec('audit', { questions: '- Q1 Do we need an audit log entry per export? Owner: Priya.' }));
  assert.equal(isApproved(view('audit')), true);
  await stopAgents('audit');
});

test('R5.S4: a validation error holds the spec back', async () => {
  await written('broken', spec('broken', { then: '' }));
  assert.equal(isApproved(view('broken')), false);
  assert.match(view('broken').blocker!, /R1\.S1 needs a \*\*WHEN\*\* and a \*\*THEN\*\*/);
  assert.equal(planners('broken').length, 0);
});

test('R5.S6: a spec whose agent was stopped before it finished stays a draft', async () => {
  play.text = spec('stopped');
  play.hang = true;
  const { laneId } = (await (await post('/api/specs', { request: 'Write: stopped' })).json()) as { laneId: string };
  await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'spec.drafted');
  app.lanes.stop(laneId);
  await app.lanes.idle();
  await app.specs.scan();
  await settle();
  assert.equal(isApproved(view('stopped')), false);
  assert.equal(planners('stopped').length, 0);
});

test('R1.S1, R7: a spec saved by hand waits for one key; B or A approves it in the person\'s name and plans it', async () => {
  for (const id of ['by-hand', 'by-hand-a']) {
    mkdirSync(path.join(repo.root, specFolder(id)), { recursive: true });
    writeFileSync(path.join(repo.root, specFile(id)), spec(id));
  }
  await app.specs.scan();
  await settle();
  // R7.S1, R1.S1: nothing starts by itself.
  assert.equal(isApproved(view('by-hand')), false);
  assert.equal(strip('by-hand')[0], 'draft · press B to build');
  assert.equal(planners('by-hand').length, 0);

  // R7.S2: B.
  assert.deepEqual(await (await post('/api/specs/by-hand/build')).json(), { planning: true });
  assert.deepEqual(strip('by-hand').slice(0, 2), ['approved by Test', 'planning…']);
  assert.equal(planners('by-hand').length, 1);

  // R7.S3: A does the same.
  assert.equal((await post('/api/specs/by-hand-a/approve')).status, 200);
  assert.equal(view('by-hand-a').approvedBy, 'Test');
  assert.equal(planners('by-hand-a').length, 1);

  // R6.S4: while that planner runs, approving again or building again starts no second one.
  assert.equal((await post('/api/specs/by-hand/build')).status, 409);
  assert.equal(planners('by-hand').length, 1);

  // R7.S4: edited by hand afterwards, it is a draft again and nothing new starts.
  await stopAgents('by-hand');
  writeFileSync(path.join(repo.root, specFile('by-hand')), spec('by-hand').replace('2 active links', '3 active links'));
  await app.specs.scan();
  await settle();
  assert.equal(strip('by-hand')[0], 'draft · press B to build');
  assert.equal(planners('by-hand').length, 1);
  await stopAgents('by-hand-a');
});
