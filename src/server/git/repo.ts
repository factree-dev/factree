// Git plumbing the factory needs: find the repo, make worktrees, measure diffs.

import { execFile } from 'node:child_process';
import { appendFile, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DiffStat } from '../../shared/events.ts';

const exec = promisify(execFile);

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

/** The repo's top-level directory, or null when `cwd` is not inside a git repo. */
export async function findRepoRoot(cwd: string): Promise<string | null> {
  try {
    return await git(cwd, 'rev-parse', '--show-toplevel');
  } catch {
    return null;
  }
}

/** HEAD's commit, or null in a repo with no commits yet (worktrees need one). */
export async function headCommit(root: string): Promise<string | null> {
  try {
    return await git(root, 'rev-parse', '--verify', 'HEAD');
  } catch {
    return null;
  }
}

/** Keep the factory's own directory out of `git status` without touching tracked files. */
export async function excludeLocally(root: string, pattern: string): Promise<void> {
  const file = path.resolve(root, await git(root, 'rev-parse', '--git-path', 'info/exclude'));
  const current = await readFile(file, 'utf8').catch(() => '');
  if (current.split('\n').includes(pattern)) return;
  await appendFile(file, `${current === '' || current.endsWith('\n') ? '' : '\n'}${pattern}\n`);
}

/** A new worktree on a new branch, or on none when `branch` is ''. */
export async function addWorktree(root: string, dir: string, branch: string, baseRef: string): Promise<void> {
  await git(root, 'worktree', 'add', ...(branch === '' ? ['--detach'] : ['-b', branch]), dir, baseRef);
}

/** Remove a lane's worktree and its branch. `force` drops the branch even when its work is merged nowhere. */
export async function removeWorktree(root: string, dir: string, branch: string, force: boolean): Promise<void> {
  await git(root, 'worktree', 'remove', '--force', dir).catch(() => {});
  await git(root, 'branch', force ? '-D' : '-d', branch).catch(() => {});
}

const UNTRACKED_SIZE_CAP = 1024 * 1024;

/** Everything the lane changed since `baseRef`: commits, uncommitted edits and new files. */
export async function diffStat(worktree: string, baseRef: string): Promise<DiffStat & { paths: string[] }> {
  const stat_ = { files: 0, added: 0, removed: 0, paths: [] as string[] };
  for (const row of lines(await git(worktree, 'diff', '--numstat', baseRef))) {
    const [added, removed, file] = row.split('\t');
    stat_.files += 1;
    if (file) stat_.paths.push(file);
    stat_.added += Number(added) || 0; // binary files report "-"
    stat_.removed += Number(removed) || 0;
  }
  for (const file of lines(await git(worktree, 'ls-files', '--others', '--exclude-standard'))) {
    stat_.files += 1;
    stat_.paths.push(file);
    stat_.added += await countLines(path.join(worktree, file));
  }
  return stat_;
}

/** Commit whatever the lane left uncommitted, so its branch holds all of its work. */
export async function commitAll(worktree: string, message: string): Promise<boolean> {
  if ((await git(worktree, 'status', '--porcelain')) === '') return false;
  await git(worktree, 'add', '-A');
  await git(worktree, 'commit', '-q', '-m', message);
  return true;
}

/** Bring `branch` into this worktree. False (and nothing changed) when it does not merge cleanly. */
export async function mergeInto(worktree: string, branch: string): Promise<boolean> {
  try {
    await git(worktree, 'merge', '--no-edit', '-q', branch);
    return true;
  } catch {
    await git(worktree, 'merge', '--abort').catch(() => {});
    return false;
  }
}

/**
 * Bring `branch` into this worktree. Returns the files that conflict (and changes nothing) when it does
 * not merge cleanly; an empty list when it did.
 */
export async function mergeOrConflicts(worktree: string, branch: string): Promise<string[]> {
  try {
    await git(worktree, 'merge', '--no-edit', '-q', branch);
    return [];
  } catch {
    const conflicts = lines(await git(worktree, 'diff', '--name-only', '--diff-filter=U').catch(() => ''));
    await git(worktree, 'merge', '--abort').catch(() => {});
    return conflicts.length > 0 ? conflicts : ['?'];
  }
}

const lines = (text: string): string[] => (text === '' ? [] : text.split('\n'));

async function countLines(file: string): Promise<number> {
  try {
    if ((await stat(file)).size > UNTRACKED_SIZE_CAP) return 0;
    const text = await readFile(file, 'utf8');
    if (text === '') return 0;
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  } catch {
    return 0;
  }
}
