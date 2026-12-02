import assert from 'node:assert/strict';
import { test } from 'node:test';
import { specFile } from '../src/shared/home.ts';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { nextMove, specHold } from '../src/web/standing.ts';

const loaded: EventBody = {
  type: 'spec.loaded',
  data: {
    specId: 'export', title: 'Export', path: specFile('export'), hash: 'h', text: '', behaviour: 'b', behaviourHash: 'bh',
    requirements: [{ id: 'R1', name: 'r', statement: 's', blockedBy: [] }],
    scenarios: [{ id: 'R1.S1', name: 'one', requirement: 'r', requirementId: 'R1', steps: [] }],
    questions: [], flow: [], problems: [], blocker: null,
  },
};
const lane = (role: 'build' | 'verify', verifies?: string): EventBody => ({
  type: 'lane.created',
  data: { n: 1, title: 't', prompt: 'p', worktree: '/w', branch: 'b', baseRef: 'a', runtime: 'fake', role, specId: 'export', verifies },
});

/** Each step is [subject, event]; the move is read after every one. */
const story: [string, EventBody, string][] = [
  ['spec:export', loaded, 'you build'],
  ['spec:export', { type: 'spec.approved', data: { behaviourHash: 'bh', by: 'me' } }, 'you build'],
  ['b1', lane('build'), 'working building'],
  ['b1', { type: 'permission.requested', data: { requestId: 'r', tool: 'Bash', summary: 'x' } }, 'you allow?'],
  ['b1', { type: 'permission.resolved', data: { requestId: 'r', allow: true } }, 'working building'],
  ['b1', { type: 'lane.finished', data: { outcome: 'landed' } }, 'you verify'],
  ['v1', lane('verify', 'b1'), 'working verifying'],
  ['v1', { type: 'scenario.verdict', data: { scenarioId: 'R1.S1', verdict: 'fail', method: 'm', detail: 'd' } }, 'working verifying'],
  ['v1', { type: 'lane.finished', data: { outcome: 'landed' } }, 'you 1 red'],
  ['v2', lane('verify', 'b1'), 'working verifying'],
  ['v2', { type: 'scenario.verdict', data: { scenarioId: 'R1.S1', verdict: 'pass', method: 'm', detail: 'd' } }, 'working verifying'],
  ['v2', { type: 'lane.finished', data: { outcome: 'landed' } }, 'done proved · no PR'],
  // A log written while Factree could still merge: the fold reads it as before.
  ['b1', { type: 'lane.merged', data: { into: 'main' } }, 'done merged'],
];

test('whose move a spec is waiting on, from draft to merged', () => {
  const events: FactoryEvent[] = [];
  for (const [subject, body, expected] of story) {
    events.push({ ...body, seq: events.length + 1, ts: events.length, laneId: subject } as FactoryEvent);
    const move = nextMove(projectSpecs(events).specs[0]!, projectLine(events).lanes);
    assert.equal(`${move.group} ${move.hint}`, expected, `after ${body.type}`);
  }
});

/** What `specHold` says after these events, each on its subject. */
const holdAfter = (steps: [string, EventBody][]) => {
  const events = steps.map(([subject, body], index) => ({ ...body, seq: index + 1, ts: index, laneId: subject }) as FactoryEvent);
  return specHold(projectSpecs(events).specs[0]!, projectLine(events).lanes);
};
const blocked: EventBody = { type: 'spec.loaded', data: { ...(loaded as Extract<EventBody, { type: 'spec.loaded' }>).data, blocker: 'R1 is blocked by Q1' } };
const writer: EventBody = {
  type: 'lane.created',
  data: { n: 2, title: 't', prompt: 'p', worktree: '/w', branch: 'b', baseRef: 'a', runtime: 'fake', role: 'spec', specId: 'export' },
};

test('a spec saved by hand waits for its one key (R3.S1)', () => {
  assert.deepEqual(holdAfter([['spec:export', loaded]]), { kind: 'key' });
});

test('a spec with something open is not ready, and says what holds it back (R3.S4)', () => {
  assert.deepEqual(holdAfter([['spec:export', blocked]]), { kind: 'not-ready', blocker: 'R1 is blocked by Q1' });
});

test('an approved spec holds nothing (R3.S2, R3.S5)', () => {
  assert.equal(holdAfter([['spec:export', loaded], ['spec:export', { type: 'spec.approved', data: { behaviourHash: 'bh', by: 'me' } }]]), null);
});

test('no card while a spec writer is still at the spec, and one again when it stops short', () => {
  assert.equal(holdAfter([['spec:export', loaded], ['w1', writer]]), null);
  assert.equal(holdAfter([['spec:export', blocked], ['w1', writer]]), null);
  assert.deepEqual(holdAfter([['spec:export', loaded], ['w1', writer], ['w1', { type: 'lane.finished', data: { outcome: 'failed' } }]]), { kind: 'key' });
});
