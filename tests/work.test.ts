import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBody, FactoryEvent, LaneRepo, RepoWork } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { cwdOf, treesOf, workOf } from '../src/shared/work.ts';

/** A lane as the log tells it, optionally combined into a build. */
const lane = (data: { branch?: string; baseRef?: string; repo?: string; repos?: LaneRepo[] }, work?: RepoWork[]) => {
  const story: EventBody[] = [
    { type: 'lane.created', data: { n: 1, title: 't', prompt: 'p', worktree: '/w/lane-1', branch: 'factree/lane-1', baseRef: 'abc', runtime: 'fake', ...data } },
    { type: 'task.combined', data: { taskId: 'T1', work } },
  ];
  return projectLine(story.map((body, index) => ({ ...body, seq: index + 1, ts: 0, laneId: 'lane-1' }) as FactoryEvent)).lanes[0]!;
};

const REPOS: LaneRepo[] = [
  { name: 'backend', branch: '', baseRef: 'b2', base: 'b1' },
  { name: 'frontend', branch: 'factree/lane-1', baseRef: 'f1' },
];

test('a lane in a single repo is one worktree with one branch', () => {
  const single = lane({});
  assert.deepEqual(treesOf(single), [{ repo: '', dir: '/w/lane-1', branch: 'factree/lane-1', baseRef: 'abc', base: '' }]);
  assert.deepEqual(workOf(single), [{ repo: '', branch: 'factree/lane-1', base: '' }]);
  assert.equal(cwdOf(single), '/w/lane-1');
});

test('a lane across repos has a worktree per repo, and work only where it has a branch', () => {
  const task = lane({ repo: 'frontend', baseRef: 'f1', repos: REPOS });
  assert.deepEqual(treesOf(task), [
    { repo: 'backend', dir: '/w/lane-1/backend', branch: '', baseRef: 'b2', base: 'b1' },
    { repo: 'frontend', dir: '/w/lane-1/frontend', branch: 'factree/lane-1', baseRef: 'f1', base: 'f1' },
  ]);
  assert.deepEqual(workOf(task), [{ repo: 'frontend', branch: 'factree/lane-1', base: 'f1' }]);
  assert.equal(cwdOf(task), '/w/lane-1/frontend');
});

test('what was combined is the work, whatever branches the lane has; a verifier has none', () => {
  const work = [{ repo: 'backend', branch: 'factree/lane-0', base: 'b1' }, { repo: 'frontend', branch: 'factree/lane-1', base: 'f1' }];
  assert.deepEqual(workOf(lane({ repo: 'frontend', repos: REPOS }, work)), work);
  const verifier = lane({ branch: '', baseRef: '', repos: REPOS.map((repo) => ({ ...repo, branch: '' })) });
  assert.deepEqual(workOf(verifier), []);
  assert.equal(cwdOf(verifier), '/w/lane-1');
});
