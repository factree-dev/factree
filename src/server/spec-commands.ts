// `factree check` and `factree approve`: what the factree:spec skill (or you) run from a terminal.

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { HOME_DIR, SPECS_DIR, specFile } from '../shared/home.ts';
import { excludeLocally, git } from './git/repo.ts';
import { parseSpec } from './specs/parse.ts';
import { approvalBlocker, validateSpec } from './specs/validate.ts';

/** Where a running server says how to reach it. */
export const serverFile = (repoRoot: string): string => path.join(repoRoot, HOME_DIR, 'server.json');

/** Validate one spec, or all of them. Returns the process exit code: 1 when any has an error. */
export async function checkSpecs(repoRoot: string, specId?: string): Promise<number> {
  const root = path.join(repoRoot, SPECS_DIR);
  // A spec may be written before Factree ever ran here: keep it out of `git status` all the same. Above several repos there is nothing to exclude.
  if (await stat(path.join(repoRoot, HOME_DIR)).catch(() => null)) await excludeLocally(repoRoot, `${HOME_DIR}/`).catch(() => {});
  const ids = specId ? [specId] : (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (ids.length === 0) {
    console.log(`No specs found. A spec lives at ${specFile('<capability>')}.`);
    return 0;
  }
  let failed = false;
  for (const id of ids) {
    const file = path.join(root, id, 'spec.md');
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) {
      console.log(`${id}: no spec.md at ${path.relative(repoRoot, file)}`);
      failed = true;
      continue;
    }
    const parsed = parseSpec(text);
    const problems = validateSpec(parsed, id);
    const blocker = approvalBlocker(parsed, problems);
    console.log(`${id}: ${parsed.requirements.length} requirements, ${parsed.scenarios.length} scenarios · ${blocker ? 'not ready' : 'ready to approve'}`);
    for (const problem of problems) console.log(`  ${problem.level === 'error' ? 'ERROR  ' : 'WARNING'} ${problem.message}`);
    if (blocker && !problems.some((problem) => problem.level === 'error')) console.log(`  BLOCKED ${blocker}`);
    failed ||= problems.some((problem) => problem.level === 'error');
  }
  return failed ? 1 : 0;
}

/** Record a person's approval with the running server. Returns the process exit code. */
export async function approveSpec(repoRoot: string, specId: string): Promise<number> {
  const server = await readFile(serverFile(repoRoot), 'utf8').then((text) => JSON.parse(text) as { port: number }, () => null);
  const by = await git(repoRoot, 'config', 'user.name').catch(() => '');
  try {
    if (!server) throw new Error('not running');
    const response = await fetch(`http://127.0.0.1:${server.port}/api/specs/${encodeURIComponent(specId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ by }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      console.error(`factree: ${body.error ?? `could not approve (${response.status})`}`);
      return 1;
    }
    console.log(`Approved ${specId}${by ? ` as ${by}` : ''}. Build it from The Line (B).`);
    return 0;
  } catch {
    console.error('factree: Factree is not running here. Start it with `npx factree`, then approve here or with A on The Line.');
    return 1;
  }
}
