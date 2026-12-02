import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { projectLine, type LaneView } from '../src/shared/lanes.ts';
import type { SpecView } from '../src/shared/specs.ts';
import { activityOf, homeWriters, NO_SESSION, noSessionForTask, specWriterOf, stateWord, verifyAgentOf, whoOf } from '../src/web/dock.ts';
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

test('a step with no agent says why [R3.S6]', () => {
  assert.equal(NO_SESSION.spec, 'No session: no agent has written or changed this spec from here.');
  assert.equal(NO_SESSION.plan, 'No session: no planner has run for this spec yet.');
  assert.equal(NO_SESSION.build, 'No session: no build agent has run for this spec yet.');
  assert.equal(NO_SESSION.verify, 'No session: no verifier has run for this spec yet.');
  assert.equal(noSessionForTask('T2'), 'No session: no agent has started for T2 yet.');
});

test('the Spec step docks the latest agent that wrote or changed the spec', () => {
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

test('the Verify step docks the branch namer while it runs, else the latest verifier', () => {
  const spec = { id: 'alpha', verifyLaneId: 'v2' } as SpecView;
  const story: [string, EventBody][] = [
    ['v1', created('verify', { specId: 'alpha' })],
    ['v2', created('verify', { specId: 'alpha' })],
    ['v2', finished('landed')],
    ['other', created('name', { specId: 'beta' })],
  ];
  assert.equal(verifyAgentOf(spec, lanesOf(story))?.id, 'v2');
  story.push(['n1', created('name', { specId: 'alpha' })]);
  assert.equal(verifyAgentOf(spec, lanesOf(story))?.id, 'n1');
  story.push(['n1', finished('landed')]);
  assert.equal(verifyAgentOf(spec, lanesOf(story))?.id, 'v2');
  assert.equal(verifyAgentOf({ id: 'gamma' } as SpecView, lanesOf(story)), undefined);
  assert.equal(stepOf({ role: 'name' }), '/verify');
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
