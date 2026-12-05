import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { EventLog } from '../src/server/eventlog/store.ts';
import { git } from '../src/server/git/repo.ts';
import { Inbox } from '../src/server/lanes/inbox.ts';
import { LaneService, RELAY_WAIT_MS } from '../src/server/lanes/service.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest, SessionResult } from '../src/server/runtime/runtime.ts';
import { SpecWriter } from '../src/server/specs/writer.ts';
import { projectConversations } from '../src/shared/conversation.ts';
import type { FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { tempRepo, waitFor } from './helpers.ts';

let repo: ReturnType<typeof tempRepo>;

before(() => {
  repo = tempRepo();
});
after(() => repo.cleanup());

const service = (runtime: Runtime) => {
  const log = new EventLog(':memory:');
  const lanes = new LaneService({ log, runtime, repoRoot: repo.root, home: path.join(repo.root, '.factree'), baseRef: () => git(repo.root, 'rev-parse', 'HEAD') });
  return { log, lanes };
};

/** A session that stays open until stopped or `end` is called, reading its messages only when told to. */
class OpenRuntime implements Runtime {
  readonly name = 'open';
  readonly heard: string[] = [];
  end: () => void = () => undefined;

  constructor(private readonly listens: boolean) {}

  run(request: SessionRequest): Promise<SessionResult> {
    request.emit({ type: 'session.started', data: { sessionId: 'open', model: 'none' } });
    if (this.listens) {
      void (async () => {
        for await (const text of request.human!.messages) this.heard.push(text);
      })();
    }
    return new Promise((resolve) => {
      this.end = () => resolve({ ok: true });
      request.signal.addEventListener('abort', () => resolve({ ok: false }), { once: true });
    });
  }
}

const started = (log: EventLog, laneId: string) => waitFor(log, (event) => event.laneId === laneId && event.type === 'session.started');
const said = (log: EventLog): FactoryEvent[] => log.since(0).filter((event) => event.type === 'user.said');
const feedOf = (log: EventLog, laneId: string) => projectLine(log.since(0)).lanes.find((lane) => lane.id === laneId)!.feed;

test('a message relayed to a running agent is delivered, and its session says who passed it on [spec-conversation#R3.S1]', async () => {
  const runtime = new OpenRuntime(true);
  const { log, lanes } = service(runtime);
  const laneId = await lanes.start('Build T3 · flags', { taskId: 'T3', specId: 'flags' });
  await started(log, laneId);

  assert.deepEqual(await lanes.relay(laneId, ' keep the old flag as an alias '), { delivered: true });
  assert.deepEqual(runtime.heard, ['keep the old flag as an alias']);
  const [event] = said(log);
  assert.ok(event?.type === 'user.said');
  assert.deepEqual(event.data, { text: 'keep the old flag as an alias', via: 'parent' });
  const line = feedOf(log, laneId).find((entry) => entry.kind === 'you');
  assert.equal(line?.text, 'relayed by the parent · keep the old flag as an alias');

  // What the person types straight into the session reads as theirs, as before.
  lanes.say(laneId, 'and tidy up');
  assert.equal(feedOf(log, laneId).at(-1)?.text, 'and tidy up');
  lanes.stopAll();
  await lanes.idle();
});

test('an agent that has finished gets nothing, and the reason names it [spec-conversation#R3.S2]', async () => {
  const runtime = new OpenRuntime(true);
  const { log, lanes } = service(runtime);
  const laneId = await lanes.start('Build T3 · flags', { taskId: 'T3', specId: 'flags' });
  await started(log, laneId);
  runtime.end();
  await lanes.ended(laneId);

  const before = log.since(0).length;
  assert.deepEqual(await lanes.relay(laneId, 'rename the flag'), { delivered: false, reason: 'T3 has finished' });
  assert.equal(log.since(0).length, before);
});

test('an agent that ends before taking the message has finished [spec-conversation#R3.S2]', async () => {
  const runtime = new OpenRuntime(false);
  const { log, lanes } = service(runtime);
  const laneId = await lanes.start('Build T3 · flags', { taskId: 'T3', specId: 'flags' });
  await started(log, laneId);

  const relayed = lanes.relay(laneId, 'rename the flag');
  runtime.end();
  assert.deepEqual(await relayed, { delivered: false, reason: 'T3 has finished' });
});

test('an agent that does not take the message in time is reported, and the message withdrawn [spec-conversation#R3.S2]', async (t) => {
  const runtime = new OpenRuntime(false);
  const { log, lanes } = service(runtime);
  const laneId = await lanes.start('Build T3 · flags', { taskId: 'T3', specId: 'flags' });
  await started(log, laneId);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const relayed = lanes.relay(laneId, 'rename the flag');
  t.mock.timers.tick(RELAY_WAIT_MS);
  assert.deepEqual(await relayed, { delivered: false, reason: 'T3 did not take it within 10 seconds' });
  t.mock.timers.reset();
  lanes.stopAll();
  await lanes.idle();
});

test('an offered message counts as taken only once the reader comes back for more', async () => {
  const inbox = new Inbox();
  const reader = inbox[Symbol.asyncIterator]();
  const first = reader.next();
  let taken: boolean | undefined;
  const offer = inbox.offer('one').then((yes) => (taken = yes));
  assert.equal((await first).value, 'one');
  assert.equal(taken, undefined);
  const second = reader.next();
  await offer;
  assert.equal(taken, true);

  // Handed to a reader that never returns: it went nowhere.
  const lost = inbox.offer('two');
  assert.equal((await second).value, 'two');
  inbox.close();
  assert.equal(await lost, false);
});

test('a withdrawn message is never read', async () => {
  const inbox = new Inbox();
  const patience = new AbortController();
  const offer = inbox.offer('late', patience.signal);
  inbox.push('kept');
  patience.abort();
  assert.equal(await offer, false);
  assert.equal((await inbox[Symbol.asyncIterator]().next()).value, 'kept');
  inbox.close();
  assert.equal(await inbox.offer('after the end'), false);
});

test('the words that started a spec writer are the first line of the conversation [spec-conversation#R1.S2]', async () => {
  const { log, lanes } = service(new FakeRuntime());
  const writer = new SpecWriter(log, lanes, repo.root);
  const laneId = await writer.write('  make retries use the default model ');
  const created = log.since(0).find((event) => event.type === 'lane.created');
  assert.ok(created?.type === 'lane.created');
  assert.equal(created.data.said, 'make retries use the default model');

  // The writer waits on its question, so it has not finished when the conversation is read.
  await waitFor(log, (event) => event.type === 'question.asked');
  const question = log.since(0).find((event) => event.type === 'question.asked');
  assert.ok(question?.type === 'question.asked');
  lanes.reply(laneId, question.data.questionId, 'show an error');
  const drafted = await waitFor(log, (event) => event.type === 'spec.drafted');
  const upToDraft = log.since(0).filter((event) => event.seq <= drafted.seq);
  assert.ok(!upToDraft.some((event) => event.type === 'lane.finished'));
  assert.ok(drafted.type === 'spec.drafted');
  const [first] = projectConversations(upToDraft).bySpec[drafted.data.specId]!;
  assert.deepEqual([first?.kind, first?.text], ['you', 'make retries use the default model']);
  await lanes.idle();
});
