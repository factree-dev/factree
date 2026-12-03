// specs/build-model: first attempts run on the build model; second attempts and every other agent on the default.

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp, type App, type AppOptions } from '../src/server/app.ts';
import { ClaudeRuntime } from '../src/server/runtime/claude.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { tempRepo, waitFor } from './helpers.ts';

const ID = 'link-report';

/** A spec with one requirement, holding one scenario of the same name, per name. The scripted planner makes each a task. */
const specText = (names: string[]) => `---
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
${names
  .map(
    (name, index) => `
### Requirement: R${index + 1} ${name}
The service SHALL report on a link.
Source: conversation

#### Scenario: S1 ${name}
- **GIVEN** a link
- **WHEN** the report is opened
- **THEN** it lists the link
`,
  )
  .join('')}`;

type Scope = { after: (fn: () => Promise<void> | void) => void };

/** The app on a repo, which `restart` closes and opens again with other options. */
async function world(t: Scope, options: Partial<AppOptions> & { names?: string[] } = {}) {
  const { names, ...given } = options;
  const repo = tempRepo();
  if (names) {
    mkdirSync(path.join(repo.root, specFolder(ID)), { recursive: true });
    writeFileSync(path.join(repo.root, specFile(ID)), specText(names));
  }
  let app: App;
  let base = '';
  const open = async (over: Partial<AppOptions>) => {
    app = await createApp({ repoRoot: repo.root, runtime: new FakeRuntime(), permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web'), pullRequests: false, ...over });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  };
  await open(given);
  t.after(async () => {
    await app.close();
    repo.cleanup();
  });
  const post = async (url: string, body: unknown = {}) => {
    const response = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = (await response.json()) as { laneId: string; error?: string };
    assert.ok(response.ok, result.error);
    return result;
  };
  const lanes = () => projectLine(app.log.since(0)).lanes;
  return {
    get app() {
      return app;
    },
    repo,
    post,
    lanes,
    spec: () => projectSpecs(app.log.since(0)).specs[0]!,
    until: (holds: () => boolean) => waitFor(app.log, holds, 15000),
    /** The models a lane's sessions reported, oldest first, each also shown in its session. */
    models: (laneId: string) => {
      const models = app.log.since(0).flatMap((event) => (event.laneId === laneId && event.type === 'session.started' ? [event.data.model] : []));
      const shown = lanes().find((lane) => lane.id === laneId)!.feed.map((entry) => entry.text);
      for (const model of models) assert.ok(shown.includes(`session started · ${model}`), shown.join('\n'));
      return models;
    },
    /** The lanes of one task, oldest first. */
    task: (taskId: string) => lanes().filter((lane) => lane.taskId === taskId),
    restart: async (over: Partial<AppOptions>) => {
      await app.close();
      await open(over);
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

const build = (w: World) => w.post(`/api/specs/${ID}/build`);
const started = (w: World, laneId: string, count = 1) => w.until(() => w.models(laneId).length >= count);
const taskStatus = (w: World, taskId: string) => w.spec().build?.tasks.find((task) => task.id === taskId)?.status;
const verified = (w: World) => w.until(() => w.spec().run === 1 && !w.spec().verifying);

/** Stop a lane once its session has started, and wait for its end. */
async function stop(w: World, laneId: string) {
  await started(w, laneId);
  await w.post(`/api/lanes/${laneId}/stop`);
  await w.until(() => w.lanes().find((lane) => lane.id === laneId)!.state === 'stopped');
}

test('the first agent of each task runs on the build model, or on the default when there is none [build-model#R1.S1, R1.S2, R1.S3]', async (t) => {
  for (const [buildModel, names] of [['sonnet', ['Report', 'Export']], ['haiku', ['Report']], [undefined, ['Report']]] as const) {
    const w = await world(t, { buildModel, names: [...names] });
    await build(w);
    await verified(w);
    const tasks = w.lanes().filter((lane) => lane.taskId);
    assert.equal(tasks.length, names.length);
    for (const lane of tasks) assert.deepEqual(w.models(lane.id), [buildModel ?? 'fake-model']);
  }
});

test('a build agent started from a bare prompt runs on the build model [build-model#R1.S4]', async (t) => {
  const w = await world(t, { buildModel: 'sonnet' });
  const { laneId } = await w.post('/api/lanes', { prompt: 'Add a line' });
  await started(w, laneId);
  assert.deepEqual(w.models(laneId), ['sonnet']);
});

test('the model asked for reaches Claude Code, and none when none is asked for [build-model#R1.S5]', () => {
  const request = (model?: string): SessionRequest => ({
    cwd: '/w',
    prompt: 'Build',
    instructions: '',
    env: {},
    model,
    signal: new AbortController().signal,
    emit: () => {},
    beforeEdit: async () => ({ proceed: true }),
    askPermission: async () => true,
  });
  const runtime = new ClaudeRuntime();
  assert.equal(runtime.options(request('sonnet'), new AbortController()).model, 'sonnet');
  assert.equal(runtime.options(request(), new AbortController()).model, undefined);
});

test('a failed task is retried on the default model, and the task that waited for it starts on the build model [build-model#R2.S1, R2.S4]', async (t) => {
  // With three requirements the scripted planner makes the last task depend on the first.
  const w = await world(t, { buildModel: 'sonnet', names: ['[fail] Report', 'Export', 'Import'] });
  await build(w);
  await w.until(() => taskStatus(w, 'T1') === 'failed' && taskStatus(w, 'T2') === 'built');
  assert.equal(w.task('T3').length, 0);
  await w.post(`/api/specs/${ID}/tasks/T1/retry`);
  await verified(w);
  assert.deepEqual(w.task('T1').map((lane) => w.models(lane.id)), [['sonnet'], ['fake-model']]);
  assert.deepEqual(w.task('T3').map((lane) => w.models(lane.id)), [['sonnet']]);
});

test('a stopped task is retried on the default model [build-model#R2.S2]', async (t) => {
  const w = await world(t, { buildModel: 'haiku', names: ['Report'], runtime: new FakeRuntime(150) });
  await build(w);
  await w.until(() => w.task('T1').length === 1);
  await stop(w, w.task('T1')[0]!.id);
  await w.until(() => taskStatus(w, 'T1') === 'stopped');
  const { laneId } = await w.post(`/api/specs/${ID}/tasks/T1/retry`);
  await started(w, laneId);
  assert.deepEqual(w.task('T1').map((lane) => w.models(lane.id)), [['haiku'], ['fake-model']]);
});

test('a scenario sent back runs on the default model, and so does its fix when resumed [build-model#R2.S3, R4.S2]', async (t) => {
  const w = await world(t, { buildModel: 'sonnet', names: ['[red] Export'] });
  await build(w);
  await verified(w);
  const { laneId } = await w.post(`/api/specs/${ID}/scenarios/R1.S1/rebuild`);
  await stop(w, laneId);
  await w.post(`/api/lanes/${laneId}/resume`);
  await started(w, laneId, 2);
  assert.deepEqual(w.models(laneId), ['fake-model', 'fake-model']);
});

test('the spec writer, the planner and the verifier keep the default model [build-model#R3.S1]', async (t) => {
  const w = await world(t, { buildModel: 'haiku' });
  const { laneId } = await w.post('/api/specs', { request: 'Link report' });
  const asked = await waitFor(w.app.log, (event) => event.type === 'question.asked');
  assert.ok(asked.type === 'question.asked');
  await w.post(`/api/lanes/${laneId}/questions/${asked.data.questionId}`, { answer: 'retry once' });
  await w.until(() => w.spec()?.run === 1 && !w.spec().verifying);
  const ran = new Map(w.lanes().map((lane) => [lane.role, w.models(lane.id)]));
  assert.deepEqual(Object.fromEntries(ran), { spec: ['fake-model'], plan: ['fake-model'], build: ['haiku'], verify: ['fake-model'] });
});

test('the branch namer keeps the default model [build-model#R3.S2]', async (t) => {
  const origin = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-origin-')));
  t.after(() => rmSync(origin, { recursive: true, force: true }));
  const w = await world(t, {
    buildModel: 'haiku',
    names: ['Report'],
    pullRequests: async (args) => (args[0] === 'api' ? 'priya' : args[1] === 'list' ? '[]' : 'https://github.com/acme/web/pull/7'),
  });
  execFileSync('git', ['init', '-q', '--bare'], { cwd: origin });
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: w.repo.root });
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: w.repo.root, stdio: 'pipe' });
  await build(w);
  await waitFor(w.app.log, (event) => event.type === 'pr.opened', 15000);
  const namer = w.lanes().find((lane) => lane.role === 'name')!;
  assert.deepEqual(w.models(namer.id), ['fake-model']);
});

test('a resumed agent keeps its model when the server was restarted with another [build-model#R4.S1]', async (t) => {
  const w = await world(t, { buildModel: 'sonnet' });
  const { laneId } = await w.post('/api/lanes', { prompt: 'Add a line' });
  await stop(w, laneId);
  await w.restart({ buildModel: 'haiku' });
  await w.post(`/api/lanes/${laneId}/resume`);
  await started(w, laneId, 2);
  assert.deepEqual(w.models(laneId), ['sonnet', 'sonnet']);
});

test('an agent from before the choice was recorded is resumed with no model [build-model#R4.S3]', async (t) => {
  const requests: SessionRequest[] = [];
  const fake = new FakeRuntime();
  const w = await world(t, { buildModel: 'sonnet', runtime: { name: 'fake', run: (request) => (requests.push(request), fake.run(request)) } });
  const laneId = 'lane-1-old';
  w.app.log.append(laneId, { type: 'lane.created', data: { n: 1, title: 'Old', prompt: 'Old', worktree: w.repo.root, branch: 'main', baseRef: 'HEAD', runtime: 'fake' } });
  w.app.log.append(laneId, { type: 'session.started', data: { sessionId: 'old-session', model: 'old-model' } });
  w.app.log.append(laneId, { type: 'lane.finished', data: { outcome: 'stopped' } });
  await w.post(`/api/lanes/${laneId}/resume`);
  await started(w, laneId, 2);
  assert.equal(requests[0]!.model, undefined);
  assert.deepEqual(w.models(laneId), ['old-model', 'fake-model']);
});

test('a model the runtime refuses fails the task with its error, and starts no other agent [build-model#R7.S1]', async (t) => {
  const fake = new FakeRuntime();
  const runtime: Runtime = {
    name: 'fake',
    run: async (request) => (request.model === 'no-such-model' ? { ok: false, error: 'model not found: no-such-model' } : fake.run(request)),
  };
  const w = await world(t, { buildModel: 'no-such-model', names: ['Report'], runtime });
  await build(w);
  await w.until(() => taskStatus(w, 'T1') === 'failed');
  await w.app.settled();
  assert.deepEqual(w.task('T1').map((lane) => lane.error), ['model not found: no-such-model']);
  await w.post(`/api/specs/${ID}/tasks/T1/retry`);
  await verified(w);
  assert.equal(w.task('T1').length, 2);
});

const CLI = ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../src/server/cli.ts')];
const ENV = { ...process.env, FACTREE_RUNTIME: 'fake' };

/** Start the command, return its runtime line, and stop it. */
async function runtimeLine(cwd: string, ...args: string[]): Promise<string> {
  const child = spawn(process.execPath, [...CLI, '--no-open', ...args], { cwd, env: ENV });
  const ended = new Promise<void>((resolve) => child.once('close', () => resolve()));
  let output = '';
  const line = await new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const found = /^ *(runtime .*)\n/m.exec(output);
      if (found) resolve(found[1]!);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('close', () => reject(new Error(`no runtime line:\n${output}`)));
  }).finally(() => child.kill('SIGTERM'));
  await ended;
  return line;
}

test('the startup line names the build model: sonnet, the default, or the one given [build-model#R5.S1, R5.S2]', async (t) => {
  const repo = tempRepo();
  t.after(repo.cleanup);
  assert.match(await runtimeLine(repo.root), /^runtime fake .*build model sonnet$/);
  assert.match(await runtimeLine(repo.root, '--build-model', 'default'), /^runtime fake .*build model default$/);
  assert.match(await runtimeLine(repo.root, '--build-model', ' haiku '), /^runtime fake .*build model haiku$/);
});

test('the help lists the option, and a blank build model is refused [build-model#R5.S3, R6.S1]', (t) => {
  const repo = tempRepo();
  t.after(repo.cleanup);
  const run = (...args: string[]) => spawnSync(process.execPath, [...CLI, ...args], { cwd: repo.root, env: ENV, encoding: 'utf8', timeout: 20000 });
  assert.match(run('--help').stdout, /--build-model <m> .*default sonnet.*"default" means your\s+Claude Code default/);
  for (const blank of [' ', '']) {
    const refused = run('--no-open', '--build-model', blank);
    assert.equal(refused.stderr, 'factree: --build-model must name a model, or be "default".\n');
    assert.equal(refused.status, 1);
  }
  assert.equal(existsSync(path.join(repo.root, '.factree')), false, 'nothing was started');
});
