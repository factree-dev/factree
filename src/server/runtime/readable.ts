// Folders beside a session's own that it may read without asking: for a task's agent, the other repos of its
// folder. Only the tools that read, and only what really lies there: links are followed first.

import { realpath } from 'node:fs/promises';
import path from 'node:path';

/** Whether this tool call only reads or searches inside one of the `readable` folders. */
export async function readsWithin(tool: string, input: Record<string, unknown>, cwd: string, readable: string[]): Promise<boolean> {
  const target = readTarget(tool, input, cwd);
  const real = target === null ? null : await realpath(target).catch(() => null);
  if (real === null) return false;
  const roots = await Promise.all(readable.map((root) => realpath(root).catch(() => null)));
  return roots.some((root) => root !== null && (real === root || real.startsWith(root + path.sep)));
}

/** The file or folder the call reads from, or null when that cannot be told for certain. */
function readTarget(tool: string, input: Record<string, unknown>, cwd: string): string | null {
  if (tool === 'Read') return resolve(cwd, input.file_path);
  if (tool !== 'Grep' && tool !== 'Glob') return null;
  const start = input.path === undefined ? cwd : resolve(cwd, input.path);
  // Grep's pattern is text to find; its `glob` only narrows down the files below the start.
  if (tool === 'Grep' || start === null) return start;
  if (typeof input.pattern !== 'string') return null;
  // The part before the first wildcard names a folder; what follows must not climb out of it again.
  const segments = input.pattern.split('/');
  const wildcard = segments.findIndex((segment) => /[*?[\]{}()!\\]/.test(segment));
  if (wildcard === -1) return resolve(start, input.pattern);
  if (segments.slice(wildcard).join('/').includes('..')) return null;
  const fixed = segments.slice(0, wildcard).join('/');
  return resolve(start, fixed === '' ? (wildcard === 0 ? '.' : '/') : fixed);
}

/** A home folder (`~`) is left to the person: the tools expand it, and this does not. */
const resolve = (from: string, value: unknown): string | null => (typeof value !== 'string' || value.startsWith('~') ? null : path.resolve(from, value));
