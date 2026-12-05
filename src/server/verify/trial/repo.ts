// The throwaway repo a case's verifier works in: the commit's files with the planted bug applied, as one
// commit with no history and no remote, so nothing in it says what was changed.

import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { git } from '../../git/repo.ts';
import type { TrialCase } from './cases.ts';

const exec = promisify(execFile);

export async function makeTrialRepo(checkout: string, trialCase: TrialCase): Promise<{ dir: string } | { skipped: string }> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), `factree-trial-${trialCase.name}-`)));
  try {
    await extract(checkout, trialCase.commit, dir);
    // Before the patch: inside a repo of its own, `git apply` cannot take its paths from a repo around it.
    await git(dir, 'init', '-q', '-b', 'main');
    if (trialCase.patch !== null) {
      const applies = await git(dir, 'apply', '--check', trialCase.patch).then(
        () => true,
        () => false,
      );
      if (!applies) {
        await removeTrialRepo(dir);
        return { skipped: `mutation.patch does not apply to ${trialCase.commit}` };
      }
      await git(dir, 'apply', trialCase.patch);
    }
    // Forced: a file the commit tracks despite its own .gitignore belongs to it too.
    await git(dir, 'add', '-A', '-f');
    const identity = ['-c', 'user.name=Factree', '-c', 'user.email=factree@localhost', '-c', 'commit.gpgsign=false'];
    await git(dir, ...identity, 'commit', '-q', '--no-verify', '-m', 'build');
    return { dir };
  } catch (error) {
    await removeTrialRepo(dir);
    throw error;
  }
}

export const removeTrialRepo = (dir: string): Promise<void> => rm(dir, { recursive: true, force: true });

/** The files of `commit`, and nothing else of the checkout. */
async function extract(checkout: string, commit: string, dir: string): Promise<void> {
  const archive = `${dir}.tar`;
  try {
    await git(checkout, 'archive', '--format=tar', '-o', archive, commit);
    await exec('tar', ['-xf', archive, '-C', dir]);
  } finally {
    await rm(archive, { force: true });
  }
}
