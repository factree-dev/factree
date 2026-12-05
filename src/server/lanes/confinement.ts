// Where a lane's shell commands may write. The file tools are held by `beforeEdit`; this is what the
// operating system's sandbox is told, so a command cannot go where an edit could not.

import { execFile } from 'node:child_process';
import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Tree } from '../../shared/work.ts';
import { git } from '../git/repo.ts';

/** How many levels down, from the top of the checkout, entries that do not exist yet are protected too. */
const GUARDED_LEVELS = 2;

/** Whether this machine can confine shell commands: built in on macOS, bubblewrap on Linux, nothing elsewhere. */
let sandbox: Promise<boolean> | undefined;
export function sandboxAvailable(): Promise<boolean> {
  sandbox ??=
    process.platform === 'darwin'
      ? Promise.resolve(true)
      : process.platform === 'linux'
        ? promisify(execFile)('which', ['bwrap']).then(
            () => true,
            () => false,
          )
        : Promise.resolve(false);
  return sandbox;
}

/**
 * A worktree lane writes in its worktree (always), plus the repo's git directory so it can commit. A lane
 * working in the checkout writes only under its one folder: everything beside the way down to it is protected.
 */
export async function confinement(repoRoot: string, inPlace: string | undefined): Promise<{ writable: string[]; protected: string[] }> {
  if (!inPlace) return { writable: [path.resolve(repoRoot, await git(repoRoot, 'rev-parse', '--git-common-dir'))], protected: [] };
  return { writable: [], protected: await besideTheWay(repoRoot, inPlace) };
}

/**
 * The same for a lane's folder in a multi-repo workspace: the git directories of the repos it has a branch in, so
 * that it can commit there. A lane with a repo of its own runs inside it, and everything beside that repo is protected.
 */
export async function folderConfinement(folder: string, trees: Tree[], repo: string | undefined): Promise<{ writable: string[]; protected: string[] }> {
  // A repo that left the workspace before the folder was laid out has no worktree in it.
  const laidOut = new Set(await entriesOf(folder));
  const branched = trees.filter((tree) => tree.branch !== '' && laidOut.has(tree.repo));
  return {
    writable: await Promise.all(branched.map(async ({ dir }) => path.resolve(dir, await git(dir, 'rev-parse', '--git-common-dir')))),
    protected: repo ? await besideTheWay(folder, repo) : [],
  };
}

/** Everything beside the way from `top` down to the folder `way` below it. */
async function besideTheWay(top: string, way: string): Promise<string[]> {
  const beside: string[] = [];
  let folder = top;
  for (const [level, name] of path.normalize(way).split(path.sep).filter(Boolean).entries()) {
    for (const entry of await entriesOf(folder)) if (entry !== name) beside.push(path.join(folder, entry));
    // The listing misses what is created later. Only the macOS sandbox takes patterns for writes.
    if (process.platform === 'darwin' && level < GUARDED_LEVELS) beside.push(...everyOtherName(folder, name));
    folder = path.join(folder, name);
  }
  return beside;
}

/**
 * Why a lane of a multi-repo workspace may not change this file, or null when it may: below the root folder it
 * changes only the repos it has a branch in. What counts is where the write would land, so links are followed.
 */
export async function outsideItsRepos(root: string, trees: Tree[], file: string): Promise<string | null> {
  const branched = trees.filter((tree) => tree.branch !== '');
  const names = branched.map((tree) => tree.repo).join(', ');
  const target = await landing(file);
  if (target === null) return `${file} cannot be followed to where it leads. Change files in ${names} only.`;
  for (const tree of branched) if (isUnder(target, await realpath(tree.dir).catch(() => tree.dir))) return null;
  if (!isUnder(target, await realpath(root))) return null;
  return branched.length === 1
    ? `This session changes files in ${names} only, and ${file} is outside it. The rest is there to read.`
    : `This session changes files inside the repos of its own folder only (${names}), and ${file} is in none of them.`;
}

const isUnder = (target: string, folder: string): boolean => target.startsWith(folder + path.sep);

const LINKS_MAX = 40;

/** Where a write to `file` would land, whether or not it exists yet. Null when that cannot be told. */
async function landing(file: string, links = 0): Promise<string | null> {
  try {
    return await realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || links > LINKS_MAX) return null;
  }
  // A link to something that is not there yet: writing to it makes the thing it names.
  const isLink = await lstat(file).then((entry) => entry.isSymbolicLink(), () => false);
  const folder = await landing(path.dirname(file), links);
  if (folder === null) return null;
  return isLink ? landing(path.resolve(folder, await readlink(file)), links + 1) : path.join(folder, path.basename(file));
}

/** A folder that does not exist yet has nothing in it to protect. Any other failure must not pass for an empty one. */
const entriesOf = (folder: string): Promise<string[]> =>
  readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

/**
 * Sandbox patterns that together match every name in `folder` except `name`: the names that part from it at
 * each character, those that stop short of it, and those that run on past it. None may match `name` itself,
 * because a write that is denied stays denied whatever else allows it.
 */
export function everyOtherName(folder: string, name: string): string[] {
  const patterns = [path.join(folder, `${name}?*`)];
  for (let at = 0; at < name.length; at += 1) {
    const start = name.slice(0, at);
    if (start !== '' && start !== '.') patterns.push(path.join(folder, start));
    const others = anyCharacterBut(name.charAt(at));
    if (others) patterns.push(path.join(folder, `${start}${others}*`));
  }
  return patterns;
}

/**
 * A set of every printable ASCII character but this one and `/`, written as ranges. `[^x]` would not do: the sandbox
 * escapes the `^`, so it means "a caret or an x" and would match the very folder it has to spare. It also escapes
 * . ^ $ + { } ( ) | and \, so none of those may end a range. Leaving out a letter, a digit, `.` or `-` never
 * makes one do so; for any other character there is no set, and the listing alone protects. The `-` comes last:
 * macOS reads ` --0` as a space and the range from - to 0, which has the dot in it.
 */
function anyCharacterBut(char: string): string | null {
  if (!/^[A-Za-z0-9.-]$/.test(char)) return null;
  const ranges = [
    [' ', ','],
    ['.', '.'],
    ['0', '~'],
    ['-', '-'],
  ] as const;
  const code = char.charCodeAt(0);
  const set = ranges.flatMap(([from, to]) => {
    if (char < from || char > to) return [range(from, to)];
    return [range(from, String.fromCharCode(code - 1)), range(String.fromCharCode(code + 1), to)];
  });
  return `[${set.join('')}]`;
}

const range = (from: string, to: string): string => (from > to ? '' : from === to ? from : `${from}-${to}`);
