import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentName, emptyConversations, projectConversations, reduceConversations, type ConversationsState } from '../src/shared/conversation.ts';
import type { EventBody, FactoryEvent, LaneRole } from '../src/shared/events.ts';

type Step = [subject: string, body: EventBody];

const script = (...steps: Step[]): FactoryEvent[] => steps.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: 60_000 * (index + 1), laneId }) as FactoryEvent);

const created = (role: LaneRole, extra: { specId?: string; taskId?: string; said?: string } = {}): EventBody => ({
  type: 'lane.created',
  data: { n: 1, title: 't', prompt: 'p', worktree: '/w', branch: 'b', baseRef: 'abc', runtime: 'fake', role, ...extra },
});

const finished: EventBody = { type: 'lane.finished', data: { outcome: 'landed' } };

const loaded: EventBody = {
  type: 'spec.loaded',
  data: {
    specId: 'x', title: 'X', path: 'p', hash: 'h', text: '', behaviour: 'b', behaviourHash: 'bh', requirements: [], questions: [], flow: [], problems: [], blocker: null,
    scenarios: ['R1.S1', 'R1.S2'].map((id) => ({ id, name: id, requirement: 'R1', requirementId: 'R1', steps: [] })),
  },
};

const task = (id: string) => ({ id, name: id, covers: [], touches: [], dependsOn: [] });
const planned: EventBody = { type: 'spec.planned', data: { laneId: 'lane-2-bb', behaviourHash: 'bh', design: { approach: '', patterns: [], decisions: [] }, tasks: [task('T1'), task('T2')], problem: null } };
const verdict = (scenarioId: string, result: 'pass' | 'fail'): EventBody => ({ type: 'scenario.verdict', data: { scenarioId, verdict: result, method: 'm', detail: 'd' } });

const build: Step[] = [
  ['spec:x', loaded],
  ['spec:x', { type: 'spec.approved', data: { behaviourHash: 'bh', by: 'flow' } }],
  ['spec:x', planned],
  ['spec:x', { type: 'build.started', data: { buildNo: 1 } }],
  ['lane-3-c1', created('build', { specId: 'x', taskId: 'T1' })],
  ['lane-4-d2', created('build', { specId: 'x', taskId: 'T2' })],
  ['lane-4-d2', { type: 'permission.requested', data: { requestId: 'r', tool: 'Bash', summary: 'read ../lane-3-c1/a.ts and lane-99-ff' } }],
  ['lane-4-d2', finished],
  ['lane-4-d2', { type: 'task.combined', data: { taskId: 'T2' } }],
  ['lane-3-c1', finished],
  ['lane-3-c1', { type: 'task.combined', data: { taskId: 'T1' } }],
  ['lane-5-e3', created('verify', { specId: 'x' })],
  ['lane-5-e3', verdict('R1.S1', 'pass')],
  ['lane-5-e3', verdict('R1.S2', 'pass')],
  ['lane-5-e3', finished],
  ['spec:x', { type: 'pr.opened', data: { laneId: 'lane-3-c1', number: 7, url: 'u', branch: 'b', base: 'main', updated: false } }],
];

const words = (state: ConversationsState, specId = 'x'): string[] => (state.bySpec[specId] ?? []).map((line) => `${line.who} ${line.text}`);

test('R2.S1 a build in one place', () => {
  assert.deepEqual(words(projectConversations(script(...build))), [
    'spec approved',
    'plan plan ready with 2 tasks',
    'build build started',
    'T1 started',
    'T2 started',
    'T2 asks permission: read ../T1/a.ts and an agent',
    'T2 finished',
    'T1 finished',
    'build every task combined',
    'verify started',
    'verify finished',
    'verify every scenario proved',
    'build pull request #7 opened',
  ]);
});

test('R2.S2 no line holds a lane id', () => {
  const state = projectConversations(script(...build, ['spec:x', { type: 'parent.said', data: { text: 'lane-4-d2 is done' } }]));
  assert.ok(words(state).every((text) => !text.includes('lane-')));
  assert.equal(words(state).at(-1), 'parent T2 is done');
});

test('a verifier that proves only some says how many', () => {
  const state = projectConversations(script(['spec:x', loaded], ['v', created('verify', { specId: 'x' })], ['v', verdict('R1.S1', 'fail')], ['v', verdict('R1.S2', 'pass')], ['v', finished]));
  assert.equal(words(state).at(-1), 'verify 1 of 2 scenarios proved');
});

test('a plan that is not ready says why', () => {
  const state = projectConversations(script(['spec:x', { ...planned, data: { ...(planned as Extract<EventBody, { type: 'spec.planned' }>).data, problem: 'R1.S2 has no task' } }]));
  assert.deepEqual(words(state), ['plan plan not ready: R1.S2 has no task']);
});

test('a new spec starts with the person’s sentence, as soon as its writer has written it', () => {
  const state = projectConversations(
    script(['lane-1-aa', created('spec', { said: 'make retries use the default model' })], ['lane-1-aa', { type: 'question.asked', data: { questionId: 'q', text: 'Which?' } }], ['spec:x', loaded], ['lane-1-aa', { type: 'spec.drafted', data: { specId: 'x' } }], ['lane-1-aa', finished]),
  );
  assert.deepEqual(words(state), ['you make retries use the default model', 'spec started', 'spec asks: Which?', 'spec finished']);
  assert.deepEqual(state.unplaced, {});
});

test('a question waits silently while the parent considers it, and its answer says what settled it', () => {
  const events = script(
    ['spec:x', { type: 'conversation.said', data: { text: 'no aliases, anywhere' } }],
    ['lane-5-ab', created('build', { specId: 'x', taskId: 'T5' })],
    ['lane-5-ab', { type: 'question.asked', data: { questionId: 'q', text: 'keep the old flag as an alias?' } }],
    ['spec:x', { type: 'parent.considering', data: { laneId: 'lane-5-ab', questionId: 'q' } }],
    ['spec:x', { type: 'parent.answered', data: { to: 'T5', laneId: 'lane-5-ab', questionId: 'q', answer: 'no', from: 'message:1' } }],
    ['spec:x', { type: 'parent.answered', data: { to: 'T5', laneId: 'lane-5-ab', questionId: 'q2', answer: 'yes', from: 'R2' } }],
  );
  assert.deepEqual(projectConversations(events.slice(0, 4)).considering, { x: ['q'] });
  const state = projectConversations(events);
  assert.deepEqual(state.considering, {});
  const at = new Date(60_000);
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  assert.deepEqual(words(state).slice(-2), [`parent T5: no · answered from your message at ${time}`, 'parent T5: yes · answered from R2']);
});

test('a relayed message says whether it arrived, and opens the agent it was for', () => {
  const state = projectConversations(
    script(
      ['lane-3-c1', created('build', { specId: 'x', taskId: 'T3' })],
      ['spec:x', { type: 'parent.relayed', data: { to: 'T3', text: 'keep the flag', delivered: true } }],
      ['spec:x', { type: 'parent.relayed', data: { to: 'T3', text: 'rename it', delivered: false, reason: 'T3 has finished' } }],
      ['spec:x', { type: 'parent.stopped', data: { who: 'all' } }],
    ),
  );
  assert.deepEqual(words(state).slice(1), ['parent delivered to T3 · keep the flag', 'parent not delivered to T3: T3 has finished · rename it', 'parent stopped every agent']);
  assert.equal(state.bySpec.x![1]!.laneId, 'lane-3-c1');
});

test('R8.S1 a quiet build spends nothing on its parent; each call’s cost is counted', () => {
  const quiet = projectConversations(script(...build));
  assert.equal(quiet.spendUsd, 0);
  const spoken = projectConversations(
    script(['spec:x', { type: 'parent.considering', data: { laneId: 'l', questionId: 'q' } }], ['spec:x', { type: 'parent.ran', data: { costUsd: 0.25 } }], ['spec:x', { type: 'parent.ran', data: { costUsd: 0.5, error: 'interrupted' } }]),
  );
  assert.equal(spoken.spendUsd, 0.75);
  assert.deepEqual(spoken.considering, {});
  assert.deepEqual(words(spoken), ['parent could not reply: interrupted']);
});

test('R1.S3 a deleted spec’s conversation goes with it, and the same id starts empty', () => {
  const events = script(
    ...build,
    ['spec:x', { type: 'parent.considering', data: { laneId: 'lane-3-c1', questionId: 'q' } }],
    ['spec:x', { type: 'spec.deleted', data: { specId: 'x' } }],
    ['spec:x', { type: 'parent.said', data: { text: 'too late' } }],
    ['lane-3-c1', finished],
    ['spec:x', loaded],
  );
  const state = projectConversations(events);
  assert.deepEqual([state.bySpec, state.considering, state.owners], [{}, {}, {}]);
});

test('an event already folded changes nothing', () => {
  const [event] = script(['spec:x', { type: 'conversation.said', data: { text: 'hello' } }]);
  const once = reduceConversations(emptyConversations, event!);
  assert.equal(reduceConversations(once, event!), once);
});

test('an agent is named by its task, or else by what it does', () => {
  assert.deepEqual([agentName({ role: 'build', taskId: 'T3' }), agentName({ role: 'plan' })], ['T3', 'plan']);
});
