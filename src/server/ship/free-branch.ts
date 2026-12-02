// Finds a branch name on `origin` that may be pushed to: one that nobody has, or one that is this spec's own.
// A branch is the spec's own by what is on it, not by its name: a person may have reused the name since.

import type { PushedBranch } from '../../shared/pushed.ts';
import { git } from '../git/repo.ts';

/** The branches on `origin` and the commit each is at. */
export type Heads = ReadonlyMap<string, string>;

export async function originHeads(repoRoot: string): Promise<Heads> {
  const listed = await git(repoRoot, 'ls-remote', '--heads', 'origin');
  return new Map(
    listed
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [commit, ref] = line.split('\t') as [string, string];
        return [ref.replace(/^refs\/heads\//, ''), commit];
      }),
  );
}

/** The wanted name, or the first of `-2`, `-3`… that may be pushed to. */
export async function freeBranch(repoRoot: string, heads: Heads, wanted: string, pushed: PushedBranch[]): Promise<string> {
  const name = besideParents(heads, wanted);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    if (isFree(heads, candidate) || (await isOwn(repoRoot, heads, candidate, pushed))) return candidate;
  }
}

/** Whether the branch on `origin` is at a commit Factree pushed there for this spec, or at work added on top of one. */
export async function isOwn(repoRoot: string, heads: Heads, branch: string, pushed: PushedBranch[]): Promise<boolean> {
  const commit = heads.get(branch);
  const ours = new Set(pushed.flatMap((entry) => (entry.branch === branch && entry.commit !== undefined ? [entry.commit] : [])));
  if (commit === undefined || ours.size === 0) return false;
  if (ours.has(commit)) return true;
  try {
    // An empty refmap and no FETCH_HEAD: the commits arrive, and no ref of the person's repo moves.
    await git(repoRoot, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', `refs/heads/${branch}`);
    // First parents only: a person's new branch, started from a main that has our commit merged in, is not ours.
    return (await git(repoRoot, 'rev-list', '--first-parent', commit)).split('\n').some((ancestor) => ours.has(ancestor));
  } catch {
    return false; // unknown is not ours
  }
}

/** Git keeps no `feat/x` beside a branch `feat`: such a `/` becomes a `-`. */
function besideParents(heads: Heads, name: string): string {
  for (let slash = name.indexOf('/'); slash !== -1; slash = name.indexOf('/', slash + 1)) {
    if (heads.has(name.slice(0, slash))) return besideParents(heads, `${name.slice(0, slash)}-${name.slice(slash + 1)}`);
  }
  return name;
}

const isFree = (heads: Heads, name: string): boolean => !heads.has(name) && ![...heads.keys()].some((head) => head.startsWith(`${name}/`));
