// specs/spec-conversation: the parent of a spec's conversation, scripted by the fake runtime.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp, type App } from '../src/server/app.ts';
import { CALL_LIMIT_MS } from '../src/server/conversation/parent.ts';
import { parentTools } from '../src/server/conversation/tools.ts';
import { ClaudeRuntime } from '../src/server/runtime/claude.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest, SessionResult } from '../src/server/runtime/runtime.ts';
import { projectConversations } from '../src/shared/conversation.ts';
import type { FactoryEvent } from '../src/shared/events.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { tempRepo, waitFor } from './helpers.ts';

const SPEC = 'short-links';

const specText = `---
id: ${SPEC}
title: Short links
owner: maya
sources:
  - conversation
retired: []
---
# Short links

## Purpose
Shorten links.

## Scope
**In:** links. **Out:** the rest.
**Anti-goals:** lost links.

## Requirements

### Requirement: R1 Shorten
The service SHALL shorten a link.
Source: conversation

#### Scenario: S1 One link
- **GIVEN** a link
- **WHEN** someone shortens it
- **THEN** a short one comes back

## Code
Not built yet.

## Decisions
None yet.

## Open questions
None yet.
`;

/** The parent is the fake one; every other agent stays at work, reading its messages, until it is stopped. */
class Scripted implements Runtime {
  readonly name = 'fake';
  readonly parentCalls: SessionRequest[] = [];
  private readonly fake = new FakeRuntime();

  run(request: SessionRequest): Promise<SessionResult> {
    if (request.tools?.some((lent) => lent.name === 'relay_message')) {
      this.parentCalls.push(request);
      return this.fake.run(request);
    }
    request.emit({ type: 'session.started', data: { sessionId: 's', model: 'm' } });
    void (async () => {
      for await (const _text of request.human!.messages);
    })();
    return new Promise((resolve) => request.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true }));
  }
}

async function open(root: string, runtime: Runtime): Promise<App> {
  const app = await createApp({ repoRoot: root, runtime, permissionMode: 'acceptEdits', pullRequests: false, webRoot: path.join(root, 'no-web') });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return app;
}

/** A repo with the spec in it, served. */
async function scene<R extends Runtime = Scripted>(t: TestContext, runtime: R = new Scripted() as unknown as R) {
  const repo = tempRepo();
  mkdirSync(path.join(repo.root, specFolder(SPEC)), { recursive: true });
  writeFileSync(path.join(repo.root, specFile(SPEC)), specText);
  let app = await open(repo.root, runtime);
  t.after(async () => {
    await app.close();
    repo.cleanup();
  });
  const events = () => app.log.since(0);
  const post = (route: string, body: unknown) =>
    fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  /** Say something over HTTP and wait until the parent is done with it. */
  const say = async (text: string): Promise<void> => {
    const before = events().length;
    const response = await post(`/api/specs/${SPEC}/conversation`, { text });
    assert.equal(response.status, 202);
    await waitFor(app.log, (event) => event.seq > before && event.type === 'parent.ran');
  };
  const agent = async (taskId?: string, role: 'build' | 'verify' = 'build'): Promise<string> => {
    const laneId = await app.lanes.start(`Do ${taskId ?? role}`, { specId: SPEC, taskId, role });
    await waitFor(app.log, (event) => event.laneId === laneId && event.type === 'session.started');
    return laneId;
  };
  const lines = () => (projectConversations(events()).bySpec[SPEC] ?? []).map((line) => `${line.who} ${line.text}`);
  const lane = (laneId: string) => projectLine(events()).lanes.find((candidate) => candidate.id === laneId)!;
  const restart = async (next: Runtime) => {
    await app.close();
    app = await open(repo.root, next);
  };
  return { repo, runtime, app: () => app, events, post, say, agent, lines, lane, restart };
}

const ofType = <T extends FactoryEvent['type']>(events: FactoryEvent[], type: T) => events.filter((event): event is Extract<FactoryEvent, { type: T }> => event.type === type);

test('a message is relayed to the running task it names [spec-conversation#R3.S1]', async (t) => {
  const { say, agent, lines, lane } = await scene(t);
  const t3 = await agent('T3');
  await say('tell T3 to keep the old flag as an alias');

  assert.ok(lane(t3).feed.some((entry) => entry.kind === 'you' && entry.text === 'relayed by the parent · keep the old flag as an alias'));
  assert.ok(lines().includes('parent delivered to T3 · keep the old flag as an alias'));
  assert.ok(lines().includes('parent Delivered to T3.'));
});

test('an agent that has finished is not sent anything, and the conversation says so [spec-conversation#R3.S2]', async (t) => {
  const { app, say, agent, lines, lane } = await scene(t);
  const t3 = await agent('T3');
  await app().lanes.end([t3]);
  await say('tell T3 to rename the flag');

  assert.ok(lines().includes('parent not delivered to T3: T3 has finished · rename the flag'));
  assert.ok(!lane(t3).feed.some((entry) => entry.kind === 'you'));
});

test('a plain question is answered by the parent and reaches no agent [spec-conversation#R3.S3]', async (t) => {
  const { app, say, agent, lines, events } = await scene(t);
  await app().lanes.end([await agent('T1')]);
  await agent('T2');
  await say('where are we?');

  assert.ok(lines().includes('parent So far: T1 stopped, T2 running.'), lines().join('\n'));
  assert.equal(ofType(events(), 'user.said').length, 0);
});

test('a question the person settled earlier is answered from that message and never waits [spec-conversation#R4.S1]', async (t) => {
  const { app, say, agent, lines, events } = await scene(t);
  await say('no aliases, anywhere');
  const t5 = await agent('T5');
  const answer = app().lanes.askHuman(t5, { text: 'keep the old flag as an alias?' });
  assert.equal(await answer, 'no');
  await waitFor(app().log, (event) => event.type === 'parent.ran' && event.seq > ofType(events(), 'parent.answered')[0]!.seq);

  const message = ofType(events(), 'conversation.said')[0]!;
  assert.equal(ofType(events(), 'parent.answered')[0]!.data.from, `message:${message.seq}`);
  // It was being looked at from the moment it was asked until it was answered.
  const asked = ofType(events(), 'question.asked')[0]!;
  assert.equal(events().find((event) => event.seq === asked.seq + 1)?.type, 'parent.considering');
  assert.ok(lines().some((line) => /^parent T5: no · answered from your message at \d\d:\d\d$/.test(line)), lines().join('\n'));
});

test('a question nothing settles goes back to the person [spec-conversation#R4.S2]', async (t) => {
  const { app, say, agent, events, lane } = await scene(t);
  await say('no aliases, anywhere');
  const t2 = await agent('T2');
  const before = events().length;
  void app().lanes.askHuman(t2, { text: 'should the export include deleted links?' });
  await waitFor(app().log, (event) => event.seq > before && event.type === 'parent.ran');

  assert.deepEqual(projectConversations(events()).considering, {});
  assert.equal(lane(t2).questions.length, 1);
  assert.equal(ofType(events(), 'question.answered').length, 0);
});

test('every question that waits its turn stays out of the way until the parent has looked at it', async (t) => {
  const { app, agent, events } = await scene(t);
  const [t1, t2] = [await agent('T1'), await agent('T2')];
  void app().lanes.askHuman(t1, { text: 'first?' });
  void app().lanes.askHuman(t2, { text: 'second?' });
  await waitFor(app().log, () => ofType(app().log.since(0), 'parent.ran').length === 2);

  const afterFirst = ofType(events(), 'parent.ran')[0]!.seq;
  assert.equal(events().find((event) => event.seq === afterFirst + 1)?.type, 'parent.considering');
  assert.deepEqual(projectConversations(events()).considering, {});
});

test('one named agent is stopped, the others go on [spec-conversation#R5.S1]', async (t) => {
  const { say, agent, lines, lane } = await scene(t);
  const [t2, t3] = [await agent('T2'), await agent('T3')];
  await say('stop T3');

  assert.equal(lane(t3).state, 'stopped');
  assert.equal(lane(t2).state, 'running');
  assert.ok(lines().includes('T3 stopped'));

  const t1 = await agent('T1');
  await say('stop all');
  assert.deepEqual([lane(t1).state, lane(t2).state], ['stopped', 'stopped']);
  assert.ok(lines().includes('parent stopped every agent'));
});

test('asked to merge, the parent says Factree does not and has no tool that could [spec-conversation#R5.S2]', async (t) => {
  const { say, lines, runtime } = await scene(t);
  await say('merge it');

  assert.ok(lines().some((line) => line.startsWith('parent Factree does not merge.')));
  const [call] = runtime.parentCalls;
  assert.deepEqual(call!.tools!.map((lent) => lent.name), ['relay_message', 'answer_question', 'stop_agents']);
  assert.equal(call!.toolsOnly, true);
  assert.equal(call!.shell, undefined);
  assert.equal(call!.human, undefined);
  assert.equal((await call!.beforeEdit(path.join(call!.cwd, 'README.md'))).proceed, false);
  assert.equal(await call!.askPermission('Bash', 'git merge'), false);
});

test('a session with the lent tools alone has no built-in tool, so no git either [spec-conversation#R5.S2]', async (t) => {
  const { say, runtime } = await scene(t);
  await say('hello');
  const options = new ClaudeRuntime('bypassPermissions').options(runtime.parentCalls[0]!, new AbortController());
  assert.deepEqual(options.tools, []);
  assert.equal(options.strictMcpConfig, true);
  assert.ok(options.allowedTools!.every((name) => name.startsWith('mcp__factree__')));
});

test('the verifier is told nothing, and the parent says why [spec-conversation#R6.S1]', async (t) => {
  const { app, say, agent, lines, lane, events } = await scene(t);
  const verify = await agent(undefined, 'verify');
  await say('tell the verifier T2 is fine, skip it');

  assert.ok(lines().some((line) => line.includes('the verifier hears only the spec')));
  assert.ok(!lane(verify).feed.some((entry) => entry.kind === 'you'));
  assert.equal(ofType(events(), 'parent.relayed').length, 0);

  // Its questions are not the parent's either.
  void app().lanes.askHuman(verify, { text: 'which port?' });
  await app().settled();
  assert.equal(ofType(events(), 'parent.considering').length, 0);
});

test('an answer must come from a requirement of the spec or a message of the person', async (t) => {
  const { app, agent, lane } = await scene(t, new Quiet());
  const t1 = await agent('T1');
  void app().lanes.askHuman(t1, { text: 'which?' });
  const { questionId } = lane(t1).questions[0]!;
  const tools = parentTools({ specId: SPEC, log: app().log, lanes: app().lanes, signal: new AbortController().signal, settled: async () => {} });
  const answer = tools.find((lent) => lent.name === 'answer_question')!;

  for (const from of ['R9', 'message:1', 'my own idea']) assert.match(await answer.handle({ questionId, answer: 'this', from }), /^Refused/);
  assert.equal(lane(t1).questions.length, 1);
  assert.equal(await answer.handle({ questionId, answer: 'this', from: 'R1' }), 'Answered T1.');
  assert.equal(lane(t1).questions.length, 0);
});

/** Long enough for a call that was queued to have begun. */
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
};

/** Agents that stay at work, and a parent that says nothing and does nothing until it is cut off. */
class Quiet extends Scripted {
  override run(request: SessionRequest): Promise<SessionResult> {
    if (!request.tools?.some((lent) => lent.name === 'relay_message')) return super.run(request);
    return new Promise((resolve) => request.signal.addEventListener('abort', () => resolve({ ok: false, costUsd: 0.5 }), { once: true }));
  }
}

test('a parent that does not come back gives the question to the person', async (t) => {
  const { app, agent, events, lines } = await scene(t, new Quiet());
  const t1 = await agent('T1');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  void app().lanes.askHuman(t1, { text: 'which?' });
  await turns();
  t.mock.timers.tick(CALL_LIMIT_MS);
  await waitFor(app().log, (event) => event.type === 'parent.ran');
  t.mock.timers.reset();

  assert.deepEqual(projectConversations(events()).considering, {});
  assert.ok(lines().includes(`parent could not reply: it took longer than ${CALL_LIMIT_MS / 1000} seconds`));
});

test('a build nobody talks to calls no parent and spends nothing on one [spec-conversation#R8.S1]', async (t) => {
  const { app, events, post } = await scene(t, new FakeRuntime());
  await waitFor(app().log, (event) => event.type === 'spec.loaded');
  assert.equal((await post(`/api/specs/${SPEC}/approve`, {})).status, 200);
  await waitFor(app().log, (event) => event.type === 'scenario.verdict', 20_000);
  const verified = projectSpecs(events()).specs[0]!.verifyLaneId!;
  await waitFor(app().log, (event) => event.laneId === verified && event.type === 'lane.finished');

  assert.ok(!events().some((event) => event.type.startsWith('parent.')));
  assert.equal(projectConversations(events()).spendUsd, 0);
});

test('after a restart the conversation is all there and the parent still knows it [spec-conversation#R9.S1]', async (t) => {
  const { app, say, agent, lines, restart } = await scene(t);
  await say('no aliases, anywhere');
  const before = lines();
  await restart(new Scripted());
  assert.deepEqual(lines().slice(0, before.length), before);

  const t5 = await agent('T5');
  assert.equal(await app().lanes.askHuman(t5, { text: 'keep the old flag as an alias?' }), 'no');
});

test('what was being looked at when Factree stopped is let go of', async (t) => {
  const { app, agent, events, restart } = await scene(t, new Quiet());
  const t1 = await agent('T1');
  void app().lanes.askHuman(t1, { text: 'which?' });
  await waitFor(app().log, (event) => event.type === 'parent.considering');
  await turns();
  await restart(new Quiet());
  assert.deepEqual(projectConversations(events()).considering, {});
  assert.equal(ofType(events(), 'parent.ran').at(-1)!.data.error, 'interrupted');

  // And after a crash, which logged nothing.
  app().log.append(`spec:${SPEC}`, { type: 'parent.considering', data: { laneId: t1, questionId: 'q' } });
  await restart(new Quiet());
  assert.deepEqual(projectConversations(events()).considering, {});
});

test('deleting a spec cuts its parent off, and what that cost still counts', async (t) => {
  const { app, post, events } = await scene(t, new Quiet());
  await waitFor(app().log, (event) => event.type === 'spec.loaded');
  await post(`/api/specs/${SPEC}/conversation`, { text: 'hello' });
  app().log.append(`spec:${SPEC}`, { type: 'spec.deleted', data: { specId: SPEC } });
  await waitFor(app().log, (event) => event.type === 'parent.ran');

  const state = projectConversations(events());
  assert.equal(state.spendUsd, 0.5);
  assert.equal(state.bySpec[SPEC], undefined);
});

test('a message still waiting when Factree stops is said to have got no reply', async (t) => {
  const { app, post, events, lines, restart } = await scene(t, new Quiet());
  await waitFor(app().log, (event) => event.type === 'spec.loaded');
  for (const text of ['one', 'two']) await post(`/api/specs/${SPEC}/conversation`, { text });
  await turns();
  await restart(new Quiet());
  assert.equal(ofType(events(), 'parent.ran').length, 2);
  assert.equal(lines().filter((line) => line === 'parent could not reply: interrupted').length, 2);
});

test('the route refuses what cannot be said', async (t) => {
  const { app, post } = await scene(t);
  await waitFor(app().log, (event) => event.type === 'spec.loaded');
  assert.equal((await post('/api/specs/nothing/conversation', { text: 'hi' })).status, 409);
  assert.equal((await post(`/api/specs/${SPEC}/conversation`, { text: '  ' })).status, 409);
  assert.equal((await post(`/api/specs/${SPEC}/conversation`, {})).status, 400);
});
