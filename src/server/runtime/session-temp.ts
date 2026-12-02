// The temp folder Claude Code gives sandboxed commands. Shell commands can already read and
// write it, so reading a file there with the Read tool needs no asking either.

import { realpath } from 'node:fs/promises';
import path from 'node:path';

const uid = process.getuid?.() ?? 0;

/** Both spellings, because macOS's /tmp is a link to /private/tmp. */
export const SESSION_TEMP = [`/tmp/claude-${uid}`, `/private/tmp/claude-${uid}`];

/** Whether this tool call only reads a file that really is in the temp folder: links are followed first. */
export async function readsSessionTemp(tool: string, input: Record<string, unknown>, roots: string[] = SESSION_TEMP): Promise<boolean> {
  if (tool !== 'Read' || typeof input.file_path !== 'string') return false;
  const target = await realpath(input.file_path).catch(() => null);
  return target !== null && roots.some((root) => target.startsWith(root + path.sep));
}
