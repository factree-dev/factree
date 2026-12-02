// Where a lane's shell commands may write. The file tools are held by `beforeEdit`; this is what the
// operating system's sandbox is told, so a command cannot go where an edit could not.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { git } from '../git/repo.ts';

/** How many levels down, from the top of the checkout, entries that do not exist yet are protected too. */
const GUARDED_LEVELS = 2;

/**
 * A worktree lane writes in its worktree (always), plus the repo's git directory so it can commit. A lane
 * working in the checkout writes only under its one folder: everything beside the way down to it is protected.
 */
export async function confinement(repoRoot: string, inPlace: string | undefined): Promise<{ writable: string[]; protected: string[] }> {
  if (!inPlace) return { writable: [path.resolve(repoRoot, await git(repoRoot, 'rev-parse', '--git-common-dir'))], protected: [] };
  const beside: string[] = [];
  let folder = repoRoot;
  for (const [level, name] of path.normalize(inPlace).split(path.sep).filter(Boolean).entries()) {
    for (const entry of await entriesOf(folder)) if (entry !== name) beside.push(path.join(folder, entry));
    // The listing misses what is created later. Only the macOS sandbox takes patterns for writes.
    if (process.platform === 'darwin' && level < GUARDED_LEVELS) beside.push(...everyOtherName(folder, name));
    folder = path.join(folder, name);
  }
  return { writable: [], protected: beside };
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
