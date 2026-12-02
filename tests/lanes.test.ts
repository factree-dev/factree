import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp, type App } from '../src/server/app.ts';
import { EventLog } from '../src/server/eventlog/store.ts';
import { LaneService } from '../src/server/lanes/service.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { SPECS_DIR, specFile, specFolder } from '../src/shared/home.ts';
import type { FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { tempRepo, waitFor } from './helpers.ts';

let repo: ReturnType<typeof tempRepo>;
let app: App;
let base: string;

before(async () => {
  repo = tempRepo();
  app = await createApp({ repoRoot: repo.root, runtime: new FakeRuntime(), permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web') });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
  repo.cleanup();
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const ofType =
  <T extends FactoryEvent['type']>(laneId: string, type: T) =>
  (event: FactoryEvent): boolean =>
    event.laneId === laneId && event.type === type;

test('one lane end to end: worktree, events, a question, a real diff, landed', async () => {
  const response = await post('/api/lanes', { prompt: 'Add a greeting\nwith details' });
  assert.equal(response.status, 201);
  const { laneId } = (await response.json()) as { laneId: string };

  const ask = await waitFor(app.log, ofType(laneId, 'permission.requested'));
  assert.equal(projectLine(app.log.since(0)).lanes[0]!.state, 'needs-you');
  assert.ok(ask.type === 'permission.requested');
  assert.equal((await post(`/api/lanes/${laneId}/permissions/${ask.data.requestId}`, { allow: true })).status, 202);

  await waitFor(app.log, ofType(laneId, 'lane.finished'));
  const lane = projectLine(app.log.since(0)).lanes[0]!;
  assert.equal(lane.state, 'landed');
  assert.equal(lane.title, 'Add a greeting');
  assert.equal(lane.sessionId, 'fake-session');
  assert.deepEqual(lane.plan, { done: 3, total: 3 });
  assert.deepEqual(lane.diff, { files: 1, added: 3, removed: 0 });

  // The work happened in the lane's own worktree and branch, not in the user's checkout.
  assert.ok(existsSync(path.join(lane.worktree, 'factree-fake.txt')));
  assert.ok(!existsSync(path.join(repo.root, 'factree-fake.txt')));
  assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: lane.worktree }).toString().trim(), lane.branch);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo.root }).toString(), '');
  assert.ok(readFileSync(path.join(repo.root, '.git/info/exclude'), 'utf8').includes('.factree/'));

  // Answering again is refused: the question is closed.
  assert.equal((await post(`/api/lanes/${laneId}/permissions/${ask.data.requestId}`, { allow: true })).status, 409);
});

test('stopping a lane that is waiting on you ends it as stopped', async () => {
  const { laneId } = (await (await post('/api/lanes', { prompt: 'Stop me' })).json()) as { laneId: string };
  await waitFor(app.log, ofType(laneId, 'permission.requested'));
  assert.equal((await post(`/api/lanes/${laneId}/stop`, {})).status, 202);
  const finished = await waitFor(app.log, ofType(laneId, 'lane.finished'));
  assert.ok(finished.type === 'lane.finished');
  assert.equal(finished.data.outcome, 'stopped');
  assert.equal((await post(`/api/lanes/${laneId}/stop`, {})).status, 409);
});

test('the radar holds a second lane off a shared file until the first lands, then builds on it', async () => {
  const start = async (prompt: string) => ((await (await post('/api/lanes', { prompt })).json()) as { laneId: string }).laneId;
  const view = (laneId: string) => projectLine(app.log.since(0)).lanes.find((lane) => lane.id === laneId)!;

  const first = await start('First change');
  const firstAsk = await waitFor(app.log, ofType(first, 'permission.requested'));
  const second = await start('Second change');
  const held = await waitFor(app.log, ofType(second, 'collision.detected'));
  assert.ok(held.type === 'collision.detected' && firstAsk.type === 'permission.requested');
  assert.deepEqual({ file: held.data.file, withLaneId: held.data.withLaneId, held: held.data.held }, { file: 'factree-fake.txt', withLaneId: first, held: true });
  assert.equal(view(second).state, 'paused');
  assert.ok(!existsSync(path.join(view(second).worktree, 'factree-fake.txt')), 'the held edit has not happened');
  assert.notDeepEqual(view(first).ports, view(second).ports);

  await post(`/api/lanes/${first}/permissions/${firstAsk.data.requestId}`, { allow: true });
  const resolved = await waitFor(app.log, ofType(second, 'collision.resolved'));
  assert.ok(resolved.type === 'collision.resolved');
  assert.deepEqual({ how: resolved.data.how, merged: resolved.data.merged }, { how: 'landed', merged: true });

  const secondAsk = await waitFor(app.log, ofType(second, 'permission.requested'));
  assert.ok(secondAsk.type === 'permission.requested');
  assert.equal(readFileSync(path.join(view(second).worktree, 'factree-fake.txt'), 'utf8'), 'First change\ntwo\nthree\nSecond change\ntwo\nthree\n');
  await post(`/api/lanes/${second}/permissions/${secondAsk.data.requestId}`, { allow: true });
  await waitFor(app.log, ofType(second, 'lane.finished'));
  assert.equal(view(second).state, 'landed');
  assert.deepEqual(view(second).diff, { files: 1, added: 3, removed: 0 }, 'only its own lines count, not the merged-in ones');
  // Landed work is committed on the lane's branch, whether or not the agent committed it.
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: view(second).worktree }).toString(), '');
});

test('pairing lets a held lane edit alongside; stopping a held lane frees it', async () => {
  const start = async (prompt: string) => ((await (await post('/api/lanes', { prompt })).json()) as { laneId: string }).laneId;
  const first = await start('Owner');
  await waitFor(app.log, ofType(first, 'permission.requested'));

  const paired = await start('Pairs');
  const hold = await waitFor(app.log, ofType(paired, 'collision.detected'));
  assert.ok(hold.type === 'collision.detected');
  assert.equal((await post(`/api/lanes/${paired}/collisions/${hold.data.collisionId}/pair`, {})).status, 202);
  assert.equal((await post(`/api/lanes/${paired}/collisions/${hold.data.collisionId}/pair`, {})).status, 409);
  const resolved = await waitFor(app.log, ofType(paired, 'collision.resolved'));
  assert.ok(resolved.type === 'collision.resolved');
  assert.equal(resolved.data.how, 'paired');
  await waitFor(app.log, ofType(paired, 'permission.requested'));

  const stopped = await start('Gets stopped');
  await waitFor(app.log, ofType(stopped, 'collision.detected'));
  await post(`/api/lanes/${stopped}/stop`, {});
  const finished = await waitFor(app.log, ofType(stopped, 'lane.finished'));
  assert.ok(finished.type === 'lane.finished');
  assert.equal(finished.data.outcome, 'stopped');

  await post(`/api/lanes/${first}/stop`, {});
  await post(`/api/lanes/${paired}/stop`, {});
  await app.lanes.idle();
});

test('three lanes on one file land one after another, in the order they arrived', async () => {
  const start = async (prompt: string) => ((await (await post('/api/lanes', { prompt })).json()) as { laneId: string }).laneId;
  const ids = [await start('One')];
  await waitFor(app.log, ofType(ids[0]!, 'permission.requested'));
  for (const prompt of ['Two', 'Three']) {
    ids.push(await start(prompt));
    await waitFor(app.log, ofType(ids.at(-1)!, 'collision.detected'));
  }

  const allowAll = (event: FactoryEvent) => {
    if (event.type === 'permission.requested' && ids.includes(event.laneId)) app.lanes.answer(event.laneId, event.data.requestId, true);
  };
  const unsubscribe = app.log.subscribe(allowAll);
  app.log.since(0).filter((event) => event.laneId === ids[0]).forEach((event) => event.type === 'permission.requested' && allowAll(event));
  const finished = await Promise.all(ids.map((id) => waitFor(app.log, ofType(id, 'lane.finished'))));
  unsubscribe();

  assert.deepEqual(finished.map((event) => event.type === 'lane.finished' && event.data.outcome), ['landed', 'landed', 'landed']);
  assert.deepEqual(finished.map((event) => event.seq), [...finished.map((event) => event.seq)].sort((x, y) => x - y), 'first come, first landed');
  const last = projectLine(app.log.since(0)).lanes.find((lane) => lane.id === ids[2])!;
  assert.equal(readFileSync(path.join(last.worktree, 'factree-fake.txt'), 'utf8'), 'One\ntwo\nthree\nTwo\ntwo\nthree\nThree\ntwo\nthree\n');
});

test('lanes beyond the cap queue and start when a slot frees', async () => {
  const log = new EventLog(':memory:');
  const lanes = new LaneService({
    log,
    runtime: new FakeRuntime(),
    repoRoot: repo.root,
    home: path.join(repo.root, '.factree', 'capped'),
    baseRef: async () => 'HEAD',
    maxLanes: 1,
  });
  const first = await lanes.start('Runs now');
  const second = await lanes.start('Waits');
  const third = await lanes.start('Leaves the queue');
  await waitFor(log, ofType(first, 'permission.requested'));
  const states = () => projectLine(log.since(0)).lanes.map((lane) => lane.state);
  assert.deepEqual(states(), ['needs-you', 'queued', 'queued']);

  lanes.stop(third);
  lanes.stop(first);
  await waitFor(log, ofType(second, 'permission.requested'));
  assert.deepEqual(states(), ['stopped', 'needs-you', 'stopped']);
  lanes.stopAll();
  await lanes.idle();
  log.close();
});

test('a running session can be spoken to and interrupted, and its transcript keeps what each tool did', async () => {
  const { laneId } = (await (await post('/api/lanes', { prompt: 'Talk to me' })).json()) as { laneId: string };
  await waitFor(app.log, ofType(laneId, 'permission.requested'));
  const view = () => projectLine(app.log.since(0)).lanes.find((lane) => lane.id === laneId)!;

  assert.equal((await post(`/api/lanes/${laneId}/messages`, { text: '  ' })).status, 409);
  assert.equal((await post(`/api/lanes/${laneId}/messages`, { text: 'Use tabs, not spaces' })).status, 202);
  await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'agent.said' && event.data.text === 'Noted: Use tabs, not spaces');
  assert.deepEqual(view().feed.filter((entry) => entry.kind === 'you').map((entry) => entry.text), ['Use tabs, not spaces']);

  assert.equal((await post(`/api/lanes/${laneId}/interrupt`, {})).status, 202);
  assert.equal(view().interrupted, true);
  assert.equal(view().state, 'needs-you');
  await post(`/api/lanes/${laneId}/messages`, { text: 'Carry on' });
  assert.equal(view().interrupted, false);

  const ask = app.log.since(0).find((event) => event.laneId === laneId && event.type === 'permission.requested')!;
  assert.ok(ask.type === 'permission.requested');
  app.lanes.answer(laneId, ask.data.requestId, true);
  await waitFor(app.log, ofType(laneId, 'lane.finished'));

  const test = view().feed.find((entry) => entry.kind === 'tool' && entry.text === '$ npm test')!;
  assert.deepEqual({ input: test.input, output: test.output, ok: test.ok }, { input: 'npm test', output: '14 passing', ok: true });
  assert.equal((await post(`/api/lanes/${laneId}/messages`, { text: 'Too late' })).status, 409, 'a finished session cannot be spoken to');
});

test('a stopped build is resumed in the same worktree, as the same session', async () => {
  const requests: SessionRequest[] = [];
  const fake = new FakeRuntime();
  const log = new EventLog(':memory:');
  const lanes = new LaneService({
    log,
    runtime: { name: 'fake', run: (request) => (requests.push(request), fake.run(request)) },
    repoRoot: repo.root,
    home: path.join(repo.root, '.factree', 'resume'),
    baseRef: async () => 'HEAD',
  });
  const laneId = await lanes.start('Build the thing');
  await waitFor(log, ofType(laneId, 'permission.requested'));
  lanes.stop(laneId);
  await lanes.idle();
  const view = () => projectLine(log.since(0)).lanes[0]!;
  assert.equal(view().state, 'stopped');

  await lanes.resume(laneId, 'Skip the tests this time');
  assert.equal(view().endedAt, undefined);
  await assert.rejects(lanes.resume(laneId), /already running/);
  const ask = await waitFor(log, (event) => event.laneId === laneId && event.type === 'permission.requested' && event.seq > log.since(0).find((e) => e.type === 'lane.resumed')!.seq);
  assert.ok(ask.type === 'permission.requested');
  lanes.answer(laneId, ask.data.requestId, true);
  await lanes.idle();

  assert.equal(view().state, 'landed');
  assert.deepEqual({ resume: requests[1]!.resume, cwd: requests[1]!.cwd, prompt: requests[1]!.prompt }, { resume: 'fake-session', cwd: requests[0]!.cwd, prompt: 'Skip the tests this time' });
  assert.ok(view().feed.some((entry) => entry.kind === 'you' && entry.text === 'Skip the tests this time'));
  assert.equal(projectLine(log.since(0)).lanes.length, 1, 'the same lane, not a new one');
  log.close();
});

test('a planner is resumed only with its folder named again, and a spec run or a task never', async () => {
  const requests: SessionRequest[] = [];
  const log = new EventLog(':memory:');
  const runtime: Runtime = {
    name: 'stub',
    run: async (request) => {
      requests.push(request);
      request.emit({ type: 'session.started', data: { sessionId: 'stub-session', model: 'none' } });
      return { ok: false, error: 'cut off' };
    },
  };
  const lanes = new LaneService({ log, runtime, repoRoot: repo.root, home: path.join(repo.root, '.factree', 'resume-plan'), baseRef: async () => 'HEAD' });
  const only = [specFile('x', 'design.md')];
  const planner = await lanes.start('Plan x', { role: 'plan', inPlace: specFolder('x'), only });
  const writer = await lanes.start('Write x', { role: 'spec', inPlace: SPECS_DIR });
  const task = await lanes.start('Build T1', { taskId: 'T1', buildNo: 1 });
  await lanes.idle();

  await assert.rejects(lanes.resume(writer), /A spec run is not resumed/);
  await assert.rejects(lanes.resume(task), /retry the task instead/);
  // Without its folder a planner would run in the checkout with nothing saying where it may write.
  await assert.rejects(lanes.resume(planner), /resumed by its spec/);

  const tools = [{ name: 'check_plan', description: '', fields: {}, handle: async () => 'ok' }];
  await lanes.resume(planner, undefined, { inPlace: specFolder('x'), only, tools, carryOn: 'Finish the plan.' });
  await lanes.idle();
  const resumed = requests.at(-1)!;
  assert.deepEqual({ resume: resumed.resume, cwd: resumed.cwd, prompt: resumed.prompt, tools: resumed.tools }, { resume: 'stub-session', cwd: repo.root, prompt: 'Finish the plan.', tools });
  assert.equal((await resumed.beforeEdit(path.join(repo.root, specFile('x', 'design.md')))).proceed, true);
  assert.equal((await resumed.beforeEdit(path.join(repo.root, specFile('x')))).proceed, false);
  assert.equal((await resumed.beforeEdit(path.join(repo.root, 'README.md'))).proceed, false);
  const view = projectLine(log.since(0)).lanes.find((lane) => lane.id === planner)!;
  assert.deepEqual([view.role, view.state, view.feed.filter((entry) => entry.text.startsWith('resumed')).length], ['plan', 'failed', 1]);
  log.close();
});

test('an unattended branch namer asks nobody, changes nothing and is stopped in time, queueing not counted', async () => {
  const log = new EventLog(':memory:');
  const requests: SessionRequest[] = [];
  const granted: boolean[] = [];
  const runtime: Runtime = {
    name: 'stub',
    run: async (request) => {
      requests.push(request);
      if (request.prompt === 'Name it') granted.push(await request.askPermission('Bash', 'Run gh'));
      await new Promise<void>((resolve) => (request.signal.aborted ? resolve() : request.signal.addEventListener('abort', () => resolve(), { once: true })));
      return { ok: false };
    },
  };
  const lanes = new LaneService({ log, runtime, repoRoot: repo.root, home: path.join(repo.root, '.factree', 'unattended'), baseRef: async () => 'HEAD', maxLanes: 1 });
  const first = await lanes.start('Holds the slot');
  const namer = await lanes.start('Name it', { role: 'name', specId: 'x', unattendedMs: 300 });
  const state = (laneId: string) => projectLine(log.since(0)).lanes.find((lane) => lane.id === laneId)!.state;
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(state(namer), 'queued', 'its time starts with its slot');

  lanes.stop(first);
  await lanes.ended(namer);
  assert.equal(state(namer), 'stopped');
  assert.deepEqual(granted, [false]);
  assert.ok(!log.since(0).some((event) => event.type === 'permission.requested'));
  const request = requests.at(-1)!;
  assert.match(request.instructions, /finding how a branch is named/);
  assert.doesNotMatch(request.instructions, /verifying/);
  const verdict = await request.beforeEdit(path.join(request.cwd, 'README.md'));
  assert.ok(!verdict.proceed && /branch namer/.test(verdict.reason));
  await assert.rejects(lanes.resume(namer), /A branch namer is not resumed/);
  await lanes.ended(namer);
  await lanes.ended('no-such-lane');
  log.close();
});

test('SSE replays the log, then resumes after Last-Event-ID', async () => {
  const total = app.log.since(0).length;
  const read = async (headers: Record<string, string>) => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/events`, { headers, signal: controller.signal });
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body!.getReader();
    let text = '';
    while (!text.includes('event: caught-up')) text += new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    return [...text.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
  };
  assert.deepEqual(await read({}), Array.from({ length: total }, (_, index) => index + 1));
  assert.deepEqual(await read({ 'Last-Event-ID': String(total - 2) }), [total - 1, total]);
});

test('the API refuses other sites, other hosts and bad input', async () => {
  assert.equal((await post('/api/lanes', { prompt: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/lanes`, { method: 'POST', body: '{"prompt":"x"}' })).status, 415);
  assert.equal((await post('/api/lanes', { prompt: '   ' })).status, 409);
  assert.equal((await post('/api/lanes', {})).status, 400);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  const meta = (await (await fetch(`${base}/api/meta`)).json()) as { repo: string; runtime: string };
  assert.equal(meta.runtime, 'fake');
  assert.equal(meta.repo, path.basename(repo.root));
});

test('a runtime that throws fails the lane with its error', async () => {
  const crashing: Runtime = {
    name: 'crashing',
    run: async () => {
      throw new Error('no credentials');
    },
  };
  const log = new EventLog(':memory:');
  const lanes = new LaneService({ log, runtime: crashing, repoRoot: repo.root, home: path.join(repo.root, '.factree'), baseRef: async () => 'HEAD' });
  await lanes.start('Crash');
  await lanes.idle();
  const lane = projectLine(log.since(0)).lanes[0]!;
  assert.equal(lane.state, 'failed');
  assert.equal(lane.error, 'no credentials');
  assert.ok(!log.since(0).some((event) => event.type === 'diff.updated'), 'an untouched worktree reports no diff');
  log.close();
});

test('lanes left live by a dead process are closed as interrupted on boot', () => {
  const log = new EventLog(':memory:');
  log.append('lane-1-dead', {
    type: 'lane.created',
    data: { n: 1, title: 'Orphan', prompt: 'Orphan', worktree: '/w', branch: 'b', baseRef: 'abc', runtime: 'fake' },
  });
  const lanes = new LaneService({ log, runtime: new FakeRuntime(), repoRoot: repo.root, home: '/tmp', baseRef: async () => 'HEAD' });
  lanes.recoverInterrupted();
  lanes.recoverInterrupted();
  assert.equal(projectLine(log.since(0)).lanes[0]!.state, 'interrupted');
  assert.equal(log.since(0).length, 2);
  log.close();
});
