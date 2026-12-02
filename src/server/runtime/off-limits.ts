// Keeps a session out of places it must not look: used to stop a verifier from
// reading how the code was written.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const PATH_FIELDS = ['file_path', 'path', 'notebook_path'];

/** The reason to refuse this tool call, or null when it stays clear of every off-limits path. */
export function trespass(input: unknown, cwd: string, offLimits: string[]): string | null {
  if (offLimits.length === 0) return null;
  const fields = (input ?? {}) as Record<string, unknown>;
  for (const field of PATH_FIELDS) {
    const value = fields[field];
    if (typeof value !== 'string') continue;
    const hit = rootHolding(resolve(cwd, value), offLimits);
    if (hit) return refusal(hit);
  }
  for (const folder of searchedFolders(fields, cwd)) {
    const hit = rootHolding(folder, offLimits) ?? rootUnder(folder, offLimits);
    if (hit) return refusal(hit);
  }
  // Shell commands and search patterns cannot be resolved reliably; refuse any that name an off-limits path.
  for (const field of ['command', 'pattern']) {
    const value = fields[field];
    if (typeof value !== 'string') continue;
    const hit = offLimits.find((root) => value.includes(root));
    if (hit) return refusal(hit);
  }
  return null;
}

/** Where a search starts: its `path` (or else `cwd`), and the folder its pattern climbs to from there. */
function searchedFolders({ path: from, pattern }: Record<string, unknown>, cwd: string): string[] {
  if (typeof from !== 'string' && typeof pattern !== 'string') return [];
  const start = typeof from === 'string' ? resolve(cwd, from) : cwd;
  if (typeof pattern !== 'string') return [start];
  // The part before the first wildcard names a folder for certain. A pattern may also be a regular expression
  // (`/api/.*`), so one that names no folder at all, such as `/`, says nothing.
  const segments = pattern.split('/');
  const wildcard = segments.findIndex((segment) => /[*?[\]{}]/.test(segment));
  const fixed = (wildcard === -1 ? segments : segments.slice(0, wildcard)).join('/');
  return fixed === '' || fixed === '/' ? [start] : [start, resolve(start, fixed)];
}

const resolve = (from: string, value: string): string => path.resolve(from, value.replace(/^~(?=\/|$)/, homedir()));

const within = (target: string, root: string): boolean => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** The off-limits path that `target` is in, if any. */
const rootHolding = (target: string, offLimits: string[]): string | undefined => offLimits.find((root) => within(target, root) || within(real(target), real(root)));

/** An off-limits path somewhere below `folder`, if any: a search of the folder would read it. */
const rootUnder = (folder: string, offLimits: string[]): string | undefined => offLimits.find((root) => within(root, folder) || within(real(root), real(folder)));

/** The path with links followed and in the case it has on disk, so neither is a way around the fence. */
function real(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target; // not there, so there is nothing to read
  }
}

const refusal = (root: string): string => `${root} is off limits to this session. Work only from the spec and the running app.`;
