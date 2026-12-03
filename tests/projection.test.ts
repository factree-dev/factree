import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBody, FactoryEvent, PlanTask } from '../src/shared/events.ts';
import { clock, emptyLine, projectLine, reduceLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { PlanTracker } from '../src/server/runtime/plan-tracker.ts';
import { describeTool, toolInput, toolOutput } from '../src/server/runtime/describe-tool.ts';
import { sessionEnv } from '../src/server/runtime/session-env.ts';

const created: EventBody = {
  type: 'lane.created',
  data: { n: 1, title: 'Add a thing', prompt: 'Add a thing', worktree: '/w', branch: 'factree/lane-1', baseRef: 'abc', runtime: 'fake' },
};

const script = (...bodies: EventBody[]): FactoryEvent[] =>
  bodies.map((body, index) => ({ ...body, seq: index + 1, ts: 1000 * (index + 1), laneId: 'lane-1' }) as FactoryEvent);

test('a lane runs, asks, and lands', () => {
  const events = script(
    created,
    { type: 'session.started', data: { sessionId: 's1', model: 'm' } },
    { type: 'tool.started', data: { toolUseId: 't1', tool: 'Edit', summary: 'editing a.ts' } },
    { type: 'plan.updated', data: { done: 1, total: 4 } },
    { type: 'diff.updated', data: { files: 1, added: 12, removed: 3 } },
    { type: 'permission.requested', data: { requestId: 'r1', tool: 'Bash', summary: 'Run npm test' } },
    { type: 'permission.resolved', data: { requestId: 'r1', allow: true } },
    { type: 'lane.finished', data: { outcome: 'landed', costUsd: 0.42 } },
  );

  const states = events.map((_, index) => projectLine(events.slice(0, index + 1)).lanes[0]!.state);
  assert.deepEqual(states, ['starting', 'running', 'running', 'running', 'running', 'needs-you', 'running', 'landed']);

  const lane = projectLine(events).lanes[0]!;
  assert.equal(lane.sessionId, 's1');
  assert.equal(lane.toolCount, 1);
  assert.deepEqual(lane.plan, { done: 1, total: 4 });
  assert.deepEqual(lane.diff, { files: 1, added: 12, removed: 3 });
  assert.deepEqual(lane.asks, []);
  assert.equal(lane.costUsd, 0.42);
  assert.equal(lane.log, 'built in 00:07');
  assert.equal(lane.endedAt, 8000);
});

test('a branch namer lands as such, and is not taken for the build of its spec', () => {
  const of = (role: 'build' | 'verify' | 'name', laneId: string): [string, EventBody][] => [
    [laneId, { type: 'lane.created', data: { ...(created as Extract<EventBody, { type: 'lane.created' }>).data, role, specId: 'x', verifies: role === 'verify' ? 'b1' : undefined } }],
    [laneId, { type: 'lane.finished', data: { outcome: 'landed' } }],
  ];
  const loaded: EventBody = {
    type: 'spec.loaded',
    data: { specId: 'x', title: 'X', path: 'p', hash: 'h', text: '', behaviour: 'b', behaviourHash: 'bh', requirements: [], scenarios: [], questions: [], flow: [], problems: [], blocker: null },
  };
  const story: [string, EventBody][] = [['spec:x', loaded], ...of('build', 'b1'), ...of('verify', 'v1'), ...of('name', 'n1')];
  const events = story.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: 1000 * index, laneId }) as FactoryEvent);
  const spec = projectSpecs(events).specs[0]!;
  assert.deepEqual([spec.buildLaneId, spec.buildLanded, spec.verifyLaneId, spec.verifiedLaneId, spec.run], ['b1', true, 'v1', 'b1', 1]);
  assert.equal(projectLine(events).lanes.at(-1)!.log, 'branch named in 00:01');
});

test('the log line follows tools, not chatter', () => {
  const lane = projectLine(
    script(
      created,
      { type: 'tool.started', data: { toolUseId: 't1', tool: 'Bash', summary: '$ npm test' } },
      { type: 'agent.said', data: { text: 'Tests pass.' } },
    ),
  ).lanes[0]!;
  assert.equal(lane.log, '$ npm test');
  assert.equal(lane.feed.at(-1)!.text, 'Tests pass.');
});

test('while the agent generates, the log line says so; an answer replaces the stale question line', () => {
  const asked = script(
    created,
    { type: 'session.started', data: { sessionId: 's', model: 'm' } },
    { type: 'question.asked', data: { questionId: 'q', text: 'Which?' } },
    { type: 'question.answered', data: { questionId: 'q', answer: 'this one' } },
  );
  const answered = projectLine(asked).lanes[0]!;
  assert.equal(answered.state, 'running');
  assert.equal(answered.log, 'answered · this one');

  const writing = projectLine([...asked, { type: 'agent.progress', data: { chars: 3210 }, seq: 5, ts: 5000, laneId: 'lane-1' }]).lanes[0]!;
  assert.equal(writing.log, 'thinking and writing · 3.2k characters so far');
  assert.equal(writing.feed.length, answered.feed.length, 'a heartbeat is not a line in the record');
});

test('replayed events are ignored, so reconnecting is safe', () => {
  const events = script(created, { type: 'tool.started', data: { toolUseId: 't1', tool: 'Read', summary: 'reading a' } });
  const once = projectLine(events);
  const twice = events.reduce(reduceLine, once);
  assert.equal(twice, once);
  assert.equal(reduceLine(emptyLine, events[0]!).lanes.length, 1);
});

test('a failed lane keeps its error', () => {
  const lane = projectLine(script(created, { type: 'lane.finished', data: { outcome: 'failed', error: 'boom\nstack' } })).lanes[0]!;
  assert.equal(lane.state, 'failed');
  assert.equal(lane.log, 'failed after 00:01 · boom');
});

test('toolInput and toolOutput give a person something to read', () => {
  assert.equal(toolInput('Bash', { command: 'npm test' }), 'npm test');
  assert.equal(toolInput('Edit', { file_path: '/w/a.ts', old_string: 'a\nb', new_string: 'c' }), '/w/a.ts\n- a\n- b\n+ c');
  assert.equal(toolInput('Write', { file_path: '/w/src/a.ts', content: 'x' }, '/w'), 'src/a.ts\nx');
  assert.equal(toolInput('Read', { file_path: '/w/a.ts' }), undefined);
  assert.equal(toolInput('Grep', { pattern: 'foo', path: 'src' }), 'pattern: foo\npath: src');
  assert.equal(toolOutput({ stdout: 'ok', stderr: '' }), 'ok');
  assert.equal(toolOutput([{ type: 'text', text: 'Recorded.' }]), 'Recorded.');
  assert.equal(toolOutput({ file: { content: 'line 1' } }), 'line 1');
  assert.equal(toolOutput(''), undefined);
  assert.ok(toolOutput('x'.repeat(9000))!.endsWith('5000 more characters'));
});

test('clock formats minutes and hours', () => {
  assert.equal(clock(0), '00:00');
  assert.equal(clock(402_000), '06:42');
  assert.equal(clock(3_723_000), '1:02:03');
});

test('PlanTracker counts TodoWrite lists and Task increments', () => {
  const todos = new PlanTracker();
  assert.deepEqual(
    todos.observe('TodoWrite', {
      todos: [
        { content: 'a', status: 'completed', activeForm: 'Doing a' },
        { content: 'b', status: 'in_progress', activeForm: 'Doing b' },
        { content: 'c', status: 'pending', activeForm: 'Doing c' },
      ],
    }),
    { done: 1, total: 3, active: 'Doing b' },
  );
  assert.equal(todos.observe('Read', { file_path: '/x' }), null);

  const tasks = new PlanTracker();
  tasks.observe('TaskCreate', { subject: 'a' });
  tasks.observe('TaskCreate', { subject: 'b' });
  assert.deepEqual(tasks.observe('TaskUpdate', { taskId: '1', status: 'completed' }), { done: 1, total: 2, active: undefined });
  assert.deepEqual(tasks.observe('TaskUpdate', { taskId: '2', status: 'deleted' }), { done: 1, total: 1, active: undefined });
});

test('describeTool writes one short line relative to the worktree', () => {
  assert.equal(describeTool('Edit', { file_path: '/w/src/a.ts' }, '/w'), 'editing src/a.ts');
  assert.equal(describeTool('Bash', { command: 'npm test\necho done' }, '/w'), '$ npm test');
  assert.equal(describeTool('Read', { file_path: '/etc/hosts' }, '/w'), 'reading /etc/hosts');
  assert.equal(describeTool('mcp__factree__report_scenario', {}, '/w'), 'report scenario');
  assert.equal(describeTool('Skill', {}, '/w'), 'Skill');
  assert.ok(describeTool('Bash', { command: 'x'.repeat(500) }, '/w').length <= 120);
});

test('lanes use the Claude login unless the API key is asked for', () => {
  const shell = { PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't' };
  const byDefault = sessionEnv(shell, false);
  assert.equal(byDefault.PATH, '/bin');
  assert.ok(!('ANTHROPIC_API_KEY' in byDefault) && !('ANTHROPIC_AUTH_TOKEN' in byDefault));
  assert.equal(sessionEnv(shell, true).ANTHROPIC_API_KEY, 'k');
  assert.equal(shell.ANTHROPIC_API_KEY, 'k', 'the server\'s own environment is untouched');
});

const loadedSpec: EventBody = {
  type: 'spec.loaded',
  data: { specId: 'x', title: 'X', path: 'p', hash: 'h', text: '', behaviour: 'b', behaviourHash: 'bh', requirements: [], scenarios: [{ id: 'R1.S1', name: 'n', requirement: 'R1', requirementId: 'R1', steps: [] }], questions: [], flow: [], problems: [], blocker: null },
};
const planTask = (id: string, repo?: string): PlanTask => ({ id, name: id, covers: ['R1.S1'], touches: [], dependsOn: [], repo });
const planned = (...tasks: PlanTask[]): EventBody => ({ type: 'spec.planned', data: { laneId: 'p1', behaviourHash: 'bh', design: { approach: '', patterns: [], decisions: [] }, tasks, problem: null } });
const told = (story: [string, EventBody][]): FactoryEvent[] => story.map(([laneId, body], index) => ({ ...body, seq: index + 1, ts: 1000 * index, laneId }) as FactoryEvent);
const opened = (number: number, repo?: string): [string, EventBody] => ['spec:x', { type: 'pr.opened', data: { laneId: 'b1', number, url: `u${number}`, branch: 'feat/x', base: 'main', updated: false, repo } }];
const skipped = (reason: string, repo?: string): [string, EventBody] => ['spec:x', { type: 'pr.skipped', data: { reason, repo } }];

test('a log from 0.20.0, with no repo in any event, folds to the same spec [multi-repo-workspace#R13.S2]', () => {
  const lane = (laneId: string, more: object): [string, EventBody] => [laneId, { type: 'lane.created', data: { ...(created as Extract<EventBody, { type: 'lane.created' }>).data, specId: 'x', ...more } }];
  const events = told([
    ['spec:x', loadedSpec],
    ['spec:x', planned({ id: 'T1', name: 'T1', covers: ['R1.S1'], touches: ['src/a.ts'], dependsOn: [] })],
    ['spec:x', { type: 'build.started', data: { buildNo: 1 } }],
    lane('b1', { role: 'build', taskId: 'T1', buildNo: 1 }),
    ['b1', { type: 'lane.finished', data: { outcome: 'landed' } }],
    ['b1', { type: 'task.combined', data: { taskId: 'T1' } }],
    lane('v1', { role: 'verify', verifies: 'b1' }),
    ['v1', { type: 'scenario.verdict', data: { scenarioId: 'R1.S1', verdict: 'pass', method: 'm', detail: 'd' } }],
    ['v1', { type: 'lane.finished', data: { outcome: 'landed' } }],
    opened(9),
  ]);
  const spec = projectSpecs(events).specs[0]!;
  assert.deepEqual([spec.build?.tasks[0]?.status, spec.buildLaneId, spec.buildLanded, spec.scenarios[0]?.status], ['built', 'b1', true, 'pass']);
  assert.deepEqual(spec.pr, { number: 9, url: 'u9', laneId: 'b1' });
  assert.deepEqual(spec.prs, [{ repo: '', number: 9, url: 'u9', laneId: 'b1' }]);
  assert.deepEqual([spec.prSkipped, spec.prFailures], [undefined, []]);
  const built = projectLine(events).lanes[0]!;
  assert.deepEqual([built.baseRef, built.repo, built.repos, built.work], ['abc', undefined, undefined, undefined]);
});

test('pull requests and failures are kept per repo', () => {
  const after = (...story: [string, EventBody][]) => {
    const { pr, prs, prSkipped, prFailures } = projectSpecs(told([['spec:x', loadedSpec], ...story])).specs[0]!;
    return { newest: pr?.number, prs: prs.map((each) => `${each.repo} #${each.number}`), skipped: prSkipped, failures: prFailures.map((each) => `${each.repo}: ${each.reason}`) };
  };
  assert.deepEqual(after(opened(12, 'backend'), skipped('refused', 'frontend')), { newest: 12, prs: ['backend #12'], skipped: undefined, failures: ['frontend: refused'] });
  assert.deepEqual(after(opened(12, 'backend'), skipped('refused', 'frontend'), opened(45, 'frontend'), opened(13, 'backend')), { newest: 13, prs: ['backend #13', 'frontend #45'], skipped: undefined, failures: [] });
  assert.deepEqual(after(skipped('refused', 'frontend'), skipped('no origin')).failures, []);
  assert.equal(after(skipped('no origin'), skipped('refused', 'frontend')).skipped, undefined);
});

test('a task that could not get an agent has failed, with the reason, in its own build only', () => {
  const failed = (buildNo: number): [string, EventBody] => ['spec:x', { type: 'task.failed', data: { taskId: 'T2', buildNo, reason: 'frontend is no longer in the workspace' } }];
  const tasks = (...story: [string, EventBody][]) => projectSpecs(told([['spec:x', loadedSpec], ['spec:x', planned(planTask('T1', 'backend'), planTask('T2', 'frontend'))], ['spec:x', { type: 'build.started', data: { buildNo: 2 } }], ...story])).specs[0]!.build!.tasks.map((task) => [task.repo, task.status, task.reason]);
  assert.deepEqual(tasks(failed(2)), [['backend', 'pending', undefined], ['frontend', 'failed', 'frontend is no longer in the workspace']]);
  assert.deepEqual(tasks(failed(1))[1], ['frontend', 'pending', undefined]);
});
