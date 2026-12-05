import assert from 'node:assert/strict';
import { test } from 'node:test';
import { specFile } from '../src/shared/home.ts';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { countWords, waitingOf, waitingOfSpec, withoutConsidered, type Waiting } from '../src/web/waiting.ts';

type Role = 'spec' | 'plan' | 'build' | 'verify';
type Step = [subject: string, event: EventBody];

const created = (role: Role, specId: string): EventBody => ({
  type: 'lane.created',
  data: { n: 1, title: 't', prompt: 'p', worktree: '/w', branch: 'b', baseRef: 'a', runtime: 'fake', role, specId },
});
const loaded = (specId: string, blocker: string | null = null, behaviourHash = 'bh'): Step => [
  `spec:${specId}`,
  {
    type: 'spec.loaded',
    data: {
      specId, title: specId, path: specFile(specId), hash: behaviourHash, text: '', behaviour: 'b', behaviourHash,
      requirements: [{ id: 'R1', name: 'r', statement: 's', blockedBy: [] }],
      scenarios: [{ id: 'R1.S1', name: 'one', requirement: 'r', requirementId: 'R1', steps: [] }],
      questions: [], flow: [], problems: [], blocker,
    },
  },
];
const approved = (specId: string): Step => [`spec:${specId}`, { type: 'spec.approved', data: { behaviourHash: 'bh', by: 'me' } }];
const asks = (questionId: string): EventBody => ({ type: 'question.asked', data: { questionId, text: questionId } });
const wants = (requestId: string): EventBody => ({ type: 'permission.requested', data: { requestId, tool: 'Bash', summary: 'npm install' } });
const collides = (collisionId: string, held: boolean): EventBody => ({ type: 'collision.detected', data: { collisionId, file: 'src/a.ts', withLaneId: 'other', held } });

/** The factory after these steps, each one second after the last. */
const after = (steps: Step[]) => {
  const events = steps.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: (index + 1) * 1000, laneId }) as FactoryEvent);
  return { lanes: projectLine(events).lanes, specs: projectSpecs(events).specs };
};
const ids = (waiting: Waiting[]): string[] => waiting.map((item) => item.id);
const ofSpec = (steps: Step[], specId: string): string[] => {
  const { lanes, specs } = after(steps);
  return ids(waitingOfSpec(specs.find((spec) => spec.id === specId)!, lanes));
};

test('questions, then permissions, then held collisions, each oldest first [R1.S11, R3.S3]', () => {
  const { lanes } = after([
    ['planner', created('plan', 's')],
    ['writer', created('spec', 's')],
    ['planner', wants('a2')],
    ['planner', collides('c1', true)],
    ['planner', collides('c2', false)],
    ['writer', asks('q1')],
    ['planner', asks('q2')],
    ['writer', asks('q3')],
    ['writer', wants('a3')],
  ]);
  const waiting = waitingOf(lanes);
  assert.deepEqual(ids(waiting), ['q:q1', 'q:q2', 'q:q3', 'a:a2', 'a:a3', 'c:c1']);
  assert.deepEqual(waiting.slice(0, 2).map((item) => item.kind === 'question' && [item.lane.id, item.question.since]), [['writer', 6000], ['planner', 7000]]);
});

test('what started at the same time keeps the order of the lanes', () => {
  const { lanes } = after([['a', created('plan', 's')], ['b', created('build', 's')], ['b', asks('q1')], ['a', asks('q2')]]);
  const level = lanes.map((lane) => ({ ...lane, questions: lane.questions.map((question) => ({ ...question, since: 1 })) }));
  assert.deepEqual(ids(waitingOf(level)), ['q:q2', 'q:q1']);
});

test('what was answered no longer waits', () => {
  const { lanes } = after([['a', created('plan', 's')], ['a', asks('q1')], ['a', { type: 'question.answered', data: { questionId: 'q1', answer: 'Yes' } }]]);
  assert.deepEqual(waitingOf(lanes), []);
});

test("another spec's agent does not wait here [R1.S13]", () => {
  const steps: Step[] = [loaded('alpha'), approved('alpha'), loaded('beta'), approved('beta'), ['p', created('plan', 'alpha')], ['p', asks('q1')]];
  assert.deepEqual(ofSpec(steps, 'alpha'), ['q:q1']);
  assert.deepEqual(ofSpec(steps, 'beta'), []);
});

test("the spec's own hold comes last, and its id does not follow the file's content", () => {
  assert.deepEqual(ofSpec([loaded('s')], 's'), ['h:s:key:none']);
  assert.deepEqual(ofSpec([loaded('s', null, 'other')], 's'), ['h:s:key:none']);
  assert.deepEqual(ofSpec([loaded('s', 'R1 is blocked by Q1')], 's'), ['h:s:not-ready:none']);
  assert.deepEqual(ofSpec([loaded('s'), approved('s'), ['p', created('plan', 's')], ['p', asks('q1')], loaded('s', null, 'other')], 's'), ['q:q1', 'h:s:key:bh']);
});

test('how many wait, in words [R3.S3]', () => {
  assert.deepEqual([0, 1, 3].map(countWords), ['', '1 needs you', '3 need you']);
});

test('a question the parent is considering does not wait, and its agent asks nothing of the person [spec-conversation#R4.S1]', () => {
  const { lanes } = after([['t5', created('build', 's')], ['t5', asks('q1')]]);
  const seen = withoutConsidered(lanes, { s: ['q1'] });
  assert.deepEqual(waitingOf(seen), []);
  assert.equal(seen[0]!.state, 'running');
  assert.equal(lanes[0]!.state, 'needs-you');
});

test('left to the person it waits as before, and so does whatever else the agent asks [spec-conversation#R4.S2]', () => {
  const { lanes } = after([['t2', created('build', 's')], ['t2', asks('q1')]]);
  assert.deepEqual(ids(waitingOf(withoutConsidered(lanes, {}))), ['q:q1']);
  assert.equal(withoutConsidered(lanes, {})[0]!.state, 'needs-you');
  const more = after([['t2', created('build', 's')], ['t2', asks('q1')], ['t2', wants('a1')]]).lanes;
  const seen = withoutConsidered(more, { s: ['q1'] });
  assert.deepEqual(ids(waitingOf(seen)), ['a:a1']);
  assert.equal(seen[0]!.state, 'needs-you');
});
