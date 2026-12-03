import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { pushedBranches } from '../src/shared/pushed.ts';

const pushing = (branch: string, commit: string): EventBody => ({ type: 'branch.pushing', data: { laneId: 'b1', branch, commit } });
const opened = (branch: string): EventBody => ({ type: 'pr.opened', data: { laneId: 'b1', number: 7, url: 'u', branch, base: 'main', updated: false } });
const pushed = (bodies: EventBody[], subject = 'spec:x') =>
  pushedBranches(bodies.map((body, index) => ({ ...body, seq: index + 1, ts: index, laneId: subject }) as FactoryEvent), 'x');

test('the branch every spec once had is its own, with or without a logged pull request [R5.S2]', () => {
  assert.deepEqual(pushed([]), [{ branch: 'factree/x' }]);
  assert.deepEqual(pushed([opened('factree/x')]), [{ branch: 'factree/x' }]);
});

test('each push is kept with its commit, newest first, and its pull request adds nothing [R4.S3]', () => {
  assert.deepEqual(pushed([pushing('feat/x', 'c1'), opened('feat/x'), pushing('feat/x-2', 'c2'), pushing('feat/x', 'c3')]), [
    { branch: 'feat/x', commit: 'c3' },
    { branch: 'feat/x-2', commit: 'c2' },
    { branch: 'feat/x', commit: 'c1' },
    { branch: 'factree/x' },
  ]);
});

test('a push whose pull request never opened still counts; a branch known only by its pull request has no commit', () => {
  assert.deepEqual(pushed([pushing('feat/x', 'c1')])[0], { branch: 'feat/x', commit: 'c1' });
  assert.deepEqual(pushed([opened('topic/x')]), [{ branch: 'topic/x' }, { branch: 'factree/x' }]);
  assert.deepEqual(pushed([opened('topic/x'), pushing('topic/x', 'c1')]), [{ branch: 'topic/x', commit: 'c1' }, { branch: 'factree/x' }]);
});

test('another spec\'s pushes are not its own', () => {
  assert.deepEqual(pushed([pushing('feat/y', 'c1'), { type: 'spec.deleted', data: { specId: 'y' } }], 'spec:y'), [{ branch: 'factree/x' }]);
});

test('a deleted spec leaves nothing to a new one with the same id', () => {
  const gone: EventBody[] = [pushing('feat/x', 'c1'), { type: 'spec.deleted', data: { specId: 'x' } }];
  assert.deepEqual(pushed(gone), []);
  assert.deepEqual(pushed([...gone, pushing('feat/x-2', 'c2')]), [{ branch: 'feat/x-2', commit: 'c2' }]);
});

test('each repo of a multi-repo workspace has its own pushes, and no branch it never pushed [multi-repo-workspace#R8.S3]', () => {
  const events = [
    { type: 'branch.pushing', data: { laneId: 'b1', branch: 'feat/x', commit: 'c1', repo: 'backend' } },
    { type: 'branch.pushing', data: { laneId: 'b1', branch: 'feat/x', commit: 'c2', repo: 'frontend' } },
    { type: 'pr.opened', data: { laneId: 'b1', number: 7, url: 'u', branch: 'topic/x', base: 'main', updated: false, repo: 'frontend' } },
  ].map((body, index) => ({ ...body, seq: index + 1, ts: index, laneId: 'spec:x' }) as FactoryEvent);
  assert.deepEqual(pushedBranches(events, 'x', 'backend'), [{ branch: 'feat/x', commit: 'c1' }]);
  assert.deepEqual(pushedBranches(events, 'x', 'frontend'), [{ branch: 'topic/x' }, { branch: 'feat/x', commit: 'c2' }]);
  assert.deepEqual(pushedBranches(events, 'x', 'infra'), []);
  assert.deepEqual(pushedBranches(events, 'x'), [{ branch: 'factree/x' }], 'the only repo is none of them');
});
