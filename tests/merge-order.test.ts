import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withMergeOrder } from '../src/server/ship/pr-body.ts';
import type { PlanTask } from '../src/shared/events.ts';
import { mergeOrder } from '../src/shared/merge-order.ts';

const task = (id: string, repo: string, ...dependsOn: string[]): PlanTask => ({ id, name: id, covers: [], touches: [], dependsOn, repo });
const names = (tasks: PlanTask[], repos: string[]) => mergeOrder(tasks, repos).order.map((entry) => entry.repo);

const backend = { repo: 'backend', number: 12, url: 'https://github.com/agent/backend/pull/12' };
const frontend = { repo: 'frontend', number: 45, url: 'https://github.com/agent/frontend/pull/45' };
const infra = { repo: 'infra', number: 7, url: 'https://github.com/agent/infra/pull/7' };

test('a repo comes after the repos its tasks depend on', () => {
  assert.deepEqual(mergeOrder([task('T1', 'frontend', 'T2'), task('T2', 'backend')], ['frontend', 'backend']), {
    order: [
      { repo: 'backend', after: [] },
      { repo: 'frontend', after: ['backend'] },
    ],
    circles: [],
  });
});

test('otherwise the lowest task number decides, as a number, and repos with no task come last by name', () => {
  assert.deepEqual(names([task('T10', 'a'), task('T2', 'b'), task('T11', 'b')], ['z', 'y', 'a', 'b']), ['b', 'a', 'y', 'z']);
});

test('a dependency through a repo with no pull request still counts', () => {
  const tasks = [task('T1', 'frontend', 'T2'), task('T2', 'infra', 'T3'), task('T3', 'backend')];
  assert.deepEqual(mergeOrder(tasks, ['frontend', 'backend']).order, [
    { repo: 'backend', after: [] },
    { repo: 'frontend', after: ['backend'] },
  ]);
});

test('a circle comes after what any of its repos depends on, and before what depends on it [multi-repo-workspace#R10.S2]', () => {
  const tasks = [task('T1', 'backend'), task('T2', 'frontend', 'T1', 'T5'), task('T3', 'backend', 'T2'), task('T4', 'docs', 'T3'), task('T5', 'infra')];
  const { order, circles } = mergeOrder(tasks, ['backend', 'docs', 'frontend', 'infra']);
  assert.deepEqual(order.map((entry) => entry.repo), ['infra', 'backend', 'frontend', 'docs']);
  assert.deepEqual(circles, [['backend', 'frontend']]);
});

test('the description lists every pull request in merge order', () => {
  const body = withMergeOrder('Why.', [frontend, backend], [task('T1', 'frontend', 'T2'), task('T2', 'backend')]);
  assert.match(body, /^Why\.\n\n/);
  assert.ok(body.includes(`## Merge in this order\n\n1. [backend #12](${backend.url})\n2. [frontend #45](${frontend.url}), after backend\n`));
});

test('repos that depend on each other are said to be merged together [multi-repo-workspace#R10.S2]', () => {
  const tasks = [task('T1', 'backend'), task('T2', 'frontend', 'T1'), task('T3', 'backend', 'T2')];
  const body = withMergeOrder('Why.', [frontend, backend], tasks);
  assert.ok(body.includes(`1. [backend #12](${backend.url})\n2. [frontend #45](${frontend.url})\n`));
  assert.ok(body.includes('\n\nbackend and frontend depend on each other: merge them together\n'));
});

test('one pull request leaves the description as it is [multi-repo-workspace#R10.S3]', () => {
  assert.equal(withMergeOrder('Why.\n', [backend], [task('T1', 'backend')]), 'Why.\n');
});

test('a later section replaces the one before and keeps what a person wrote around it', () => {
  const tasks = [task('T1', 'backend'), task('T2', 'frontend'), task('T3', 'infra')];
  const first = withMergeOrder('Why.', [backend, frontend], tasks);
  const second = withMergeOrder(`${first}\r\n\r\nMine: $& stays.`, [backend, frontend, infra], tasks);
  assert.equal(second.split('## Merge in this order').length, 2);
  assert.ok(second.startsWith('Why.\n\n') && second.endsWith('\r\n\r\nMine: $& stays.'));
  assert.ok(second.includes(`3. [infra #7](${infra.url})`));
  assert.equal(withMergeOrder(second, [backend, frontend, infra], tasks), second);
});

test('a marker left alone never takes a person\'s text with it', () => {
  const tasks = [task('T1', 'backend'), task('T2', 'frontend')];
  const once = withMergeOrder('<!-- factree:merge-order -->\nMine.', [backend, frontend], tasks);
  const twice = withMergeOrder(once, [backend, frontend], tasks);
  assert.ok(twice.includes('Mine.'));
  assert.equal(twice, once);
});
