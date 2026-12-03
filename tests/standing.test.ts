import assert from 'node:assert/strict';
import { test } from 'node:test';
import { specFile } from '../src/shared/home.ts';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { branchesOf, isOffered, nextMove, pullRequests, specHold, unopened } from '../src/web/standing.ts';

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

/** A proved spec whose plan has T1 in frontend depending on T2 in backend (or no repos), then these events on it. */
const provedWith = (after: EventBody[], repos = true) => {
  const task = (id: string, repo: string, dependsOn: string[]) => ({ id, name: id, covers: ['R1.S1'], touches: [], dependsOn, ...(repos ? { repo } : {}) });
  const steps: [string, EventBody][] = [
    ['spec:export', loaded],
    ['spec:export', { type: 'spec.approved', data: { behaviourHash: 'bh', by: 'me' } }],
    ['spec:export', { type: 'spec.planned', data: { laneId: 'p1', behaviourHash: 'bh', design: { approach: '', patterns: [], decisions: [] }, tasks: [task('T1', 'frontend', ['T2']), task('T2', 'backend', [])], problem: null } }],
    ['spec:export', { type: 'build.started', data: { buildNo: 1 } } as EventBody],
    ['b1', lane('build')],
    ['b1', { type: 'lane.finished', data: { outcome: 'landed' } }],
    ['v1', lane('verify', 'b1')],
    ['v1', { type: 'scenario.verdict', data: { scenarioId: 'R1.S1', verdict: 'pass', method: 'm', detail: 'd' } }],
    ['v1', { type: 'lane.finished', data: { outcome: 'landed' } }],
    ...after.map((body): [string, EventBody] => ['spec:export', body]),
  ];
  const events = steps.map(([subject, body], index) => ({ ...body, seq: index + 1, ts: index, laneId: subject }) as FactoryEvent);
  const spec = projectSpecs(events).specs[0]!;
  return { spec, hint: nextMove(spec, projectLine(events).lanes).hint };
};
const pr = (number: number, repo?: string): EventBody => ({ type: 'pr.opened', data: { laneId: 'b1', number, url: `https://github.com/o/r/pull/${number}`, branch: 'x', base: 'main', updated: false, ...(repo ? { repo } : {}) } });

test('pull requests in several repos are named with their repo, in merge order [multi-repo-workspace#R12.S1]', () => {
  const { spec, hint } = provedWith([pr(45, 'frontend'), pr(12, 'backend')]);
  assert.deepEqual(pullRequests(spec).lines.map(({ name, after }) => ({ name, after })), [{ name: 'backend #12', after: [] }, { name: 'frontend #45', after: ['backend #12'] }]);
  assert.deepEqual(unopened(spec), []);
  assert.equal(hint, '2 PRs');
});

test('a push refused in one repo keeps the other pull request and says why [multi-repo-workspace#R9.S4]', () => {
  const { spec, hint } = provedWith([pr(12, 'backend'), { type: 'pr.skipped', data: { repo: 'frontend', reason: 'the push was refused' } }]);
  assert.deepEqual(pullRequests(spec).lines.map((line) => line.name), ['backend #12']);
  assert.deepEqual(unopened(spec), ['The pull request in frontend did not open: the push was refused.']);
  assert.equal(hint, 'PR backend #12 · 1 failed');
});

test('when none could open, older pull requests do not pass for this build\'s [multi-repo-workspace#R9.S1]', () => {
  const skipped: EventBody = { type: 'pr.skipped', data: { reason: 'infra has no remote called origin' } };
  assert.equal(isOffered(provedWith([skipped]).spec), false);
  const { spec, hint } = provedWith([pr(12, 'backend'), skipped]);
  assert.equal(isOffered(spec), false);
  assert.equal(hint, 'proved · no PR');
});

test('one repo reads as before: the number alone [multi-repo-workspace#R13.S1, R13.S2]', () => {
  const { spec, hint } = provedWith([pr(9)], false);
  assert.deepEqual(pullRequests(spec), { lines: [{ name: '#9', url: 'https://github.com/o/r/pull/9', after: [] }], together: [] });
  assert.equal(hint, 'PR #9');
  assert.equal(isOffered(provedWith([pr(9), { type: 'pr.skipped', data: { reason: 'x' } }], false).spec), true);
});

test('where a build\'s work is: a branch, or the branch in each repo [multi-repo-workspace#R12.S1, R13.S1]', () => {
  const [single] = projectLine([{ ...lane('build'), seq: 1, ts: 1, laneId: 'b1' } as FactoryEvent]).lanes;
  assert.equal(branchesOf(single!), 'b');
  const repos = ['backend', 'frontend', 'infra'].map((name) => ({ name, branch: '', baseRef: 'a' }));
  const work = [{ repo: 'backend', branch: 'factree/l1', base: 'a' }, { repo: 'frontend', branch: 'factree/l2', base: 'a' }];
  assert.equal(branchesOf({ ...single!, repos, work }), 'factree/l1 in backend and factree/l2 in frontend');
  assert.equal(branchesOf({ ...single!, repos: repos.map((repo) => ({ ...repo, branch: 'factree/l3' })) }), 'factree/l3 in backend, frontend and infra');
});
