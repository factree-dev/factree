// Where a lane's work is, repo by repo: its folders, its branches and where they started. Pure, shared by
// server and UI. A lane in a single repo has one entry, with the repo name ''.

import type { RepoWork } from './events.ts';
import type { LaneView } from './lanes.ts';

type Placed = Pick<LaneView, 'worktree' | 'branch' | 'baseRef' | 'repo' | 'repos' | 'work'>;

/** One git worktree of a lane's folder. */
export interface Tree {
  repo: string;
  dir: string;
  /** `''` for a detached worktree. */
  branch: string;
  baseRef: string;
  /** The commit the whole build started from in this repo; `''` in a single repo, where nothing needs it. */
  base: string;
}

/** Every git worktree in the lane's folder. */
export const treesOf = (lane: Placed): Tree[] =>
  lane.repos === undefined
    ? [{ repo: '', dir: lane.worktree, branch: lane.branch, baseRef: lane.baseRef, base: '' }]
    : lane.repos.map(({ name, branch, baseRef, base }) => ({ repo: name, dir: `${lane.worktree}/${name}`, branch, baseRef, base: base ?? baseRef }));

/** The branches that hold the work of the build this lane heads: what was combined, or else the lane's own. */
export const workOf = (lane: Placed): RepoWork[] =>
  lane.work ?? (lane.repos === undefined ? [{ repo: '', branch: lane.branch, base: '' }] : treesOf(lane).flatMap(({ repo, branch, base }) => (branch === '' ? [] : [{ repo, branch, base }])));

/** Where the lane's session runs: inside its task's repo, when it has one. */
export const cwdOf = (lane: Pick<LaneView, 'worktree' | 'repo'>): string => (lane.repo ? `${lane.worktree}/${lane.repo}` : lane.worktree);
