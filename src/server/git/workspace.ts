// What a factory serves: one git repo, or a root folder with git repos directly below it.
// Which repos belong is read from the disk on each call, so one that appears or goes is seen.

import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { HOME_DIR } from '../../shared/home.ts';
import { findRepoRoot, headCommit } from './repo.ts';

export interface Repo {
  /** The folder's name below the root. `''` is the only repo, when the workspace is one repo. */
  name: string;
  root: string;
}

export interface Workspace {
  /** The folder served: the repo itself, or the folder above the repos. `.factree/` is in it. */
  root: string;
  multi: boolean;
  /** The repos that belong, by name. */
  repos(): Promise<Repo[]>;
  /** Folders that look like a repo and do not belong, by name, each with why. */
  leftOut(): Promise<{ name: string; why: string }[]>;
}

export const NO_WORKSPACE = 'No git repository here or in a folder directly below. Run factree from a repo, or from a folder that holds repos.';

/** The workspace for someone standing in `cwd`, or null when there is no git repo there or directly below. */
export async function findWorkspace(cwd: string): Promise<Workspace | null> {
  const repoRoot = await findRepoRoot(cwd);
  if (repoRoot) return singleRepo(repoRoot);
  const root = await realpath(cwd);
  return (await look(root)).some((folder) => folder.ownGit) ? manyRepos(root) : null;
}

export const singleRepo = (root: string): Workspace => ({
  root,
  multi: false,
  repos: async () => [{ name: '', root }],
  leftOut: async () => [],
});

const manyRepos = (root: string): Workspace => ({
  root,
  multi: true,
  repos: async () => (await look(root)).filter((folder) => folder.why === null).map(({ name }) => ({ name, root: path.join(root, name) })),
  leftOut: async () => (await look(root)).flatMap(({ name, why }) => (why === null ? [] : [{ name, why }])),
});

interface Folder {
  name: string;
  /** Its `.git` is a directory of its own. */
  ownGit: boolean;
  /** Why it does not belong; null when it does. */
  why: string | null;
}

/** Every folder directly below `root` that has a `.git`, in name order. Links are not followed. */
async function look(root: string): Promise<Folder[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory() && entry.name !== HOME_DIR).map((entry) => entry.name);
  const folders = await Promise.all(names.sort().map((name) => inspect(root, name)));
  return folders.filter((folder) => folder !== null);
}

async function inspect(root: string, name: string): Promise<Folder | null> {
  const folder = path.join(root, name);
  const entry = await lstat(path.join(folder, '.git')).catch(() => null);
  if (!entry) return null;
  if (entry.isDirectory()) return { name, ownGit: true, why: (await headCommit(folder)) === null ? 'it has no commits yet' : null };
  return { name, ownGit: false, why: entry.isFile() && (await isWorktree(folder)) ? 'it is a worktree of another repo' : 'its git directory is elsewhere' };
}

/** A worktree's git directory says where the one it shares is; that of a submodule or a moved git directory does not. */
async function isWorktree(folder: string): Promise<boolean> {
  const gitDir = /^gitdir: (.+)$/m.exec(await readFile(path.join(folder, '.git'), 'utf8').catch(() => ''))?.[1];
  return gitDir !== undefined && (await stat(path.resolve(folder, gitDir, 'commondir')).catch(() => null)) !== null;
}
