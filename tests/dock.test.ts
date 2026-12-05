import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { planCanResume } from '../src/shared/build.ts';
import { projectLine, type LaneView } from '../src/shared/lanes.ts';
import type { SpecView } from '../src/shared/specs.ts';
import { projectConversations } from '../src/shared/conversation.ts';
import { activityOf, homeWriters, latestWords, openedAgent, pickedUpIn, specWriterOf, stateWord, whoOf, writerLines } from '../src/web/dock.ts';
import { stepOf } from '../src/web/standing.ts';

type Role = LaneView['role'];
const created = (role: Role, extra: { specId?: string; taskId?: string; title?: string } = {}): EventBody => ({
  type: 'lane.created',
  data: { n: 1, title: extra.title ?? 't', prompt: 'p', worktree: '/w', branch: 'b', baseRef: 'a', runtime: 'fake', role, specId: extra.specId, taskId: extra.taskId, buildNo: extra.taskId ? 1 : undefined },
});
const finished = (outcome: 'landed' | 'failed' | 'stopped', error?: string): EventBody => ({ type: 'lane.finished', data: { outcome, error } });

/** Lanes folded from [lane id, event] pairs, as the UI folds them. */
const lanesOf = (story: [string, EventBody][]): LaneView[] =>
  projectLine(story.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: index, laneId }) as FactoryEvent)).lanes;
const only = (story: [string, EventBody][]): LaneView => lanesOf(story)[0]!;

test('who the docked agent is: its role, or its task [R1.S4, R2.S1, R2.S3]', () => {
  assert.equal(whoOf(only([['a', created('spec')]])), 'The spec writer');
  assert.equal(whoOf(only([['a', created('plan', { specId: 's' })]])), 'The planner');
  assert.equal(whoOf(only([['a', created('verify', { specId: 's' })]])), 'The verifier');
  assert.equal(whoOf(only([['a', created('name', { specId: 's' })]])), 'The branch namer');
  assert.equal(whoOf(only([['a', created('build', { specId: 's' })]])), 'The build');
  assert.equal(whoOf(only([['a', created('build', { specId: 's', taskId: 'T2' })]])), 'The agent for T2');
});

test('the state word: finished, stopped, failed, interrupted [R6.S2, R6.S3]', () => {
  const lane = only([['a', created('plan', { specId: 's' })]]);
  assert.equal(stateWord({ ...lane, state: 'running' }), 'running');
  assert.equal(stateWord({ ...lane, state: 'needs-you' }), 'needs you');
  assert.equal(stateWord({ ...lane, state: 'running', interrupted: true }), 'interrupted');
  assert.equal(stateWord(only([['a', created('plan')], ['a', finished('landed')]])), 'finished');
  assert.equal(stateWord(only([['a', created('verify')], ['a', finished('stopped')]])), 'stopped');
  assert.equal(stateWord(only([['a', created('spec')], ['a', finished('failed', 'no file')]])), 'failed');
});

test('the latest activity: what a live agent does, why a failed one failed, else nothing [R1.S4]', () => {
  const lane = only([['a', created('plan', { specId: 's' })]]);
  assert.equal(activityOf({ ...lane, state: 'running', log: 'Reading SpecShell.tsx' }), 'Reading SpecShell.tsx');
  assert.equal(activityOf(only([['a', created('plan')], ['a', finished('failed', 'It wrote no plan.')]])), 'It wrote no plan.');
  assert.equal(activityOf({ ...lane, state: 'failed', error: undefined }), '');
  assert.equal(activityOf(only([['a', created('plan')], ['a', finished('landed')]])), '');
});

test('the latest agent that wrote or changed the spec', () => {
  const spec = { id: 'alpha' } as SpecView;
  const lanes = lanesOf([
    ['w1', created('spec')],
    ['w1', { type: 'spec.drafted', data: { specId: 'alpha' } }],
    ['p1', created('plan', { specId: 'alpha' })],
    ['w2', created('spec', { specId: 'beta' })],
  ]);
  assert.equal(specWriterOf(spec, lanes)?.id, 'w1');
  const changed = lanesOf([['w1', created('spec')], ['c1', created('spec', { specId: 'alpha' })]]);
  assert.equal(specWriterOf(spec, changed)?.id, 'c1');
  assert.equal(specWriterOf({ id: 'gamma' } as SpecView, lanes), undefined);
});

test('the dock shows the conversation unless an agent of this spec is opened [spec-conversation#R1.S1, R7.S1]', () => {
  const spec = { id: 'alpha' } as SpecView;
  const lanes = lanesOf([
    ['w1', created('spec')],
    ['w1', { type: 'spec.drafted', data: { specId: 'alpha' } }],
    ['t3', created('build', { specId: 'alpha', taskId: 'T3' })],
    ['other', created('build', { specId: 'beta', taskId: 'T3' })],
  ]);
  assert.equal(openedAgent(spec, lanes, null), undefined);
  assert.equal(openedAgent(spec, lanes, 't3')?.id, 't3');
  assert.equal(openedAgent(spec, lanes, 'w1')?.id, 'w1');
  assert.equal(openedAgent(spec, lanes, 'other'), undefined);
  assert.equal(openedAgent(spec, lanes, 'gone'), undefined);
});

test("an opened session's box picks up only what the spec says it may: its latest planner", () => {
  const lanes = lanesOf([['p1', created('plan', { specId: 'alpha' })], ['t1', created('build', { specId: 'alpha', taskId: 'T1' })]]);
  const spec = { id: 'alpha', planLaneId: 'p1' } as SpecView;
  assert.equal(pickedUpIn(spec, lanes[1]!), undefined);
  assert.equal(pickedUpIn(spec, lanes[0]!), planCanResume(spec));
});

test("the closed bar says the conversation's latest line [spec-conversation#R1.S1]", () => {
  assert.equal(latestWords([]), '');
  const said = (who: string, text: string) => ({ seq: 1, ts: 0, kind: 'parent' as const, who, text });
  assert.equal(latestWords([said('you', 'hello'), said('parent', 'T1 finished.\nT2 is running.')]), 'parent: T1 finished. T2 is running.');
});

test('Home docks the specs being written, in the order started, and the last attempt if it failed [R8.S9]', () => {
  const two = lanesOf([['w1', created('spec', { title: 'Add CSV export' })], ['w2', created('spec', { title: 'Dark mode' })], ['c1', created('spec', { specId: 'alpha' })]]);
  assert.deepEqual(homeWriters(two).map((lane) => lane.title), ['Add CSV export', 'Dark mode']);

  const lastFailed = lanesOf([['w1', created('spec')], ['w1', finished('landed')], ['w2', created('spec')], ['w2', finished('failed', 'x')]]);
  assert.deepEqual(homeWriters(lastFailed).map((lane) => lane.id), ['w2']);

  const olderFailed = lanesOf([['w1', created('spec')], ['w1', finished('failed', 'x')], ['w2', created('spec')]]);
  assert.deepEqual(homeWriters(olderFailed).map((lane) => lane.id), ['w2']);
  assert.deepEqual(homeWriters(lanesOf([['w1', created('spec')], ['w1', finished('stopped')]])), []);
});

test('open or closed: closed at first, kept in the browser, and storage that refuses is ignored [R4.S1, R4.S6]', async () => {
  const kept = new Map<string, string>();
  let refuse = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (refuse) throw new Error('full');
        kept.set(key, value);
      },
    },
  });
  const { setDockOpen } = await import('../src/web/dockOpen.ts');
  assert.equal(kept.has('factree.dock.open'), false);
  setDockOpen(true);
  assert.equal(kept.get('factree.dock.open'), '1');
  setDockOpen(false);
  assert.equal(kept.get('factree.dock.open'), '0');
  refuse = true;
  assert.doesNotThrow(() => setDockOpen(true));
});

test('the branch namer is answered at Verify', () => {
  assert.equal(stepOf({ role: 'name' }), '/verify');
});

test('R1.S2 a spec being written has a conversation on Home that starts with the person’s sentence, before its writer finishes', () => {
  const said = 'make retries use the default model';
  const story: [string, EventBody][] = [
    ['lane-1-aa', { ...created('spec'), data: { ...(created('spec') as Extract<EventBody, { type: 'lane.created' }>).data, said } }],
    ['lane-1-aa', { type: 'question.asked', data: { questionId: 'q', text: 'What should happen when it fails?' } }],
  ];
  const events = story.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: index, laneId }) as FactoryEvent);
  const writer = homeWriters(projectLine(events).lanes)[0]!;
  const lines = writerLines(projectConversations(events), writer);
  assert.deepEqual(lines[0] && [lines[0].kind, lines[0].text], ['you', said]);
  assert.equal(lines.at(-1)?.text, 'asks: What should happen when it fails?');

  // Once it names its spec, the lines are that spec's; a writer that ended without one has none.
  const drafted = [...events, { type: 'spec.drafted', data: { specId: 'x' }, seq: 3, ts: 3, laneId: 'lane-1-aa' } as FactoryEvent];
  assert.equal(writerLines(projectConversations(drafted), projectLine(drafted).lanes[0]!)[0]?.text, said);
  const failed = [...events, { type: 'lane.finished', data: { outcome: 'failed' }, seq: 3, ts: 3, laneId: 'lane-1-aa' } as FactoryEvent];
  assert.deepEqual(writerLines(projectConversations(failed), projectLine(failed).lanes[0]!), []);
});
