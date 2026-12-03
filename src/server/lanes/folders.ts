// A lane's folder: one git worktree of the only repo, or in a multi-repo workspace one per repo, laid out like
// the root folder. Plans it, lays it out, commits in it, measures it and removes it, always over `treesOf`.

import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DiffStat, LaneRepo, LaneRole, RepoWork } from '../../shared/events.ts';
import { HOME_DIR } from '../../shared/home.ts';
import type { LaneView } from '../../shared/lanes.ts';
import { treesOf, type Tree } from '../../shared/work.ts';
import { addWorktree, commitAll, diffStat, git, headCommit } from '../git/repo.ts';
import type { Workspace } from '../git/workspace.ts';
import { LaneError } from './errors.ts';

const WORKTREES = 'worktrees';

/** Where the folder of a lane goes, in the factory's directory. */
export const folderPath = (home: string, laneId: string): string => path.join(home, WORKTREES, laneId);

/** What a lane's folder is laid out from. */
export interface FolderPlan {
  role: LaneRole;
  taskId?: string;
  /** In a multi-repo workspace: the one repo the lane may change. */
  repo?: string;
  /** The work to start from: a branch or commit of the only repo, or a branch per repo. */
  from?: string | RepoWork[];
}

/** Where one worktree of the folder starts. */
interface Start {
  repo: string;
  commit: string;
  base: string;
  /** Whether the lane has a branch of its own here. */
  branched: boolean;
}

export interface FolderStarts {
  multi: boolean;
  starts: Start[];
  /** The repos without which the lane cannot run. */
  needs: string[];
}

/** The fields of a lane that say what its folder holds. */
export type Folder = Pick<LaneView, 'worktree' | 'branch' | 'baseRef' | 'repo' | 'repos'>;

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

const commitOf = (repoRoot: string, ref: string): Promise<string> =>
  git(repoRoot, 'rev-parse', '--verify', `${ref}^{commit}`).catch(() => {
    throw new LaneError(`Cannot start from ${ref}: it no longer exists.`);
  });

/** Read where each worktree starts. `head` is the commit a lane of a single repo starts from when the plan names none. */
export async function findStarts(workspace: Workspace, plan: FolderPlan, head: () => Promise<string | null>): Promise<FolderStarts> {
  if (!workspace.multi) {
    const from = typeof plan.from === 'string' ? plan.from : plan.from?.[0]?.branch;
    const commit = from ? await commitOf(workspace.root, from) : await head();
    if (!commit) throw new LaneError('This repo has no commits yet. Make one, then start a lane.');
    return { multi: false, starts: [{ repo: '', commit, base: '', branched: true }], needs: [] };
  }

  // A branch namer reads nothing but its prompt, so its folder stays empty.
  if (plan.role === 'name') return { multi: true, starts: [], needs: [] };
  if (typeof plan.from === 'string') throw new LaneError(`Cannot start from ${plan.from}: it does not say in which repo.`);
  if (plan.taskId !== undefined && !plan.repo) throw new LaneError(`${plan.taskId} has no repo, so there is nowhere to build it.`);
  const from = plan.from ?? [];
  const needs = plan.repo ? [plan.repo] : from.map((work) => work.repo);
  const repos = await workspace.repos();
  mustHold(repos, needs);
  if (repos.length === 0) throw new LaneError('No repo in this folder has a commit yet. Make one, then start a lane.');
  const starts = await Promise.all(
    repos.map(async ({ name, root }): Promise<Start> => {
      const work = from.find((candidate) => candidate.repo === name);
      const commit = work ? await commitOf(root, work.branch) : await headCommit(root);
      if (!commit) throw new LaneError(`${name} has no commits.`);
      return { repo: name, commit, base: work?.base || commit, branched: plan.role === 'build' && (!plan.repo || plan.repo === name) };
    }),
  );
  return { multi: true, starts, needs };
}

function mustHold(repos: { name: string }[], needs: string[]): void {
  const gone = needs.find((name) => !repos.some((repo) => repo.name === name));
  if (gone !== undefined) throw new LaneError(`${gone} is no longer in the workspace`);
}

/** What the lane's folder will hold, as its `lane.created` event says it. */
export function folderOf({ multi, starts }: FolderStarts, worktree: string, laneBranch: string, repo?: string): Folder {
  if (!multi) return { worktree, branch: laneBranch, baseRef: starts[0]!.commit };
  const repos: LaneRepo[] = starts.map((start) => ({ name: start.repo, branch: start.branched ? laneBranch : '', baseRef: start.commit, base: start.base }));
  return {
    worktree,
    branch: repos.some((each) => each.branch !== '') ? laneBranch : '',
    baseRef: repos.find((each) => each.name === repo)?.baseRef ?? '',
    repo: repo || undefined,
    repos,
  };
}

/** Make the folder. The repos are read again: one may have gone while the lane waited for its slot. */
export async function layOut(workspace: Workspace, lane: Folder, role: LaneRole, needs: string[]): Promise<void> {
  const repos = await workspace.repos();
  mustHold(repos, needs);
  await mkdir(workspace.multi ? lane.worktree : path.dirname(lane.worktree), { recursive: true });
  for (const tree of treesOf(lane)) {
    const repo = repos.find((candidate) => candidate.name === tree.repo);
    if (repo) await addWorktree(repo.root, tree.dir, tree.branch, tree.baseRef);
  }
  if (workspace.multi && role !== 'name') await copyRootFiles(workspace.root, lane.worktree);
}

/** The root's own files, in no repo. Hidden ones stay behind, and links too: one could lead to a hidden file. */
async function copyRootFiles(root: string, folder: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('.')) await copyFile(path.join(root, entry.name), path.join(folder, entry.name));
  }
}

/** The worktrees the lane has a branch in: the only ones that hold work of its own. */
const workTrees = (lane: Folder): Tree[] => treesOf(lane).filter((tree) => tree.branch !== '');

/** Commit whatever the lane left uncommitted, in every repo it may change. One that cannot be committed stops no other. */
export async function commitFolder(lane: Folder, message: string): Promise<void> {
  for (const tree of workTrees(lane)) await commitAll(tree.dir, message).catch(() => false);
}

/** What the lane changed, with paths relative to its folder. `since` holds the commits to measure from, by repo, where that is not where it started. */
export async function measureFolder(lane: Folder, since: ReadonlyMap<string, string>): Promise<DiffStat & { paths: string[] }> {
  const sum = { files: 0, added: 0, removed: 0, paths: [] as string[] };
  for (const tree of workTrees(lane)) {
    // A repo that left the workspace before the folder was laid out has no worktree in it.
    if (tree.repo !== '' && !(await exists(tree.dir))) continue;
    const { files, added, removed, paths } = await diffStat(tree.dir, since.get(tree.repo) ?? tree.baseRef);
    sum.files += files;
    sum.added += added;
    sum.removed += removed;
    sum.paths.push(...paths.map((file) => path.posix.join(tree.repo, file)));
  }
  return sum;
}

/** Remove a lane's worktrees and branches from every repo, merged or not, and then its folder. A lane that ran in the checkout has none. */
export async function removeFolder(workspace: Workspace, lane: LaneView): Promise<void> {
  if (lane.worktree === workspace.root) return;
  const repos = await workspace.repos();
  const trees = treesOf(lane).flatMap((tree) => repos.filter((repo) => repo.name === tree.repo).map((repo) => ({ ...tree, root: repo.root })));
  for (const tree of trees) await git(tree.root, 'worktree', 'remove', '--force', tree.dir).catch(() => {});
  if (path.dirname(path.resolve(lane.worktree)) === path.join(workspace.root, HOME_DIR, WORKTREES)) await rm(lane.worktree, { recursive: true, force: true });
  // Pruned before the branches go: git keeps a branch that it thinks a worktree still has checked out.
  for (const repo of repos) await git(repo.root, 'worktree', 'prune').catch(() => {});
  for (const tree of trees) if (tree.branch !== '') await git(tree.root, 'branch', '-D', tree.branch).catch(() => {});
}
