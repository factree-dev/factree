// Reads a trial folder: one case per subfolder, or the reason that case cannot be run.

import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { git } from '../../git/repo.ts';
import { parseSpec } from '../../specs/parse.ts';

export interface TrialCase {
  name: string;
  dir: string;
  /** A mutant has a bug planted in it; a control is the commit unchanged. */
  kind: 'mutant' | 'control';
  commit: string;
  /** The scenarios the planted bug breaks. */
  breaks: string[];
  specText: string;
  /** The path of the case's `mutation.patch`. */
  patch: string | null;
}

export interface SkippedCase {
  name: string;
  skipped: string;
}

/** Where the trial writes, inside the trial folder: never a case. */
const RESULTS_DIR = 'results';

/** Every case of `folder`, sorted by name. `checkout` is the repo the cases' commits are looked up in. */
export async function readCases(folder: string, checkout: string): Promise<Array<TrialCase | SkippedCase>> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException): Dirent[] => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const names = entries.filter((entry) => entry.isDirectory() && entry.name !== RESULTS_DIR).map((entry) => entry.name);
  const cases: Array<TrialCase | SkippedCase> = [];
  for (const name of names.sort()) cases.push(await readCase(name, path.resolve(folder, name), checkout));
  return cases;
}

async function readCase(name: string, dir: string, checkout: string): Promise<TrialCase | SkippedCase> {
  const skip = (skipped: string): SkippedCase => ({ name, skipped });

  const manifest = parseManifest(await readOptional(path.join(dir, 'case.json')));
  if (!manifest) return skip('case.json is missing or not valid JSON');
  const { commit, breaks } = manifest;

  const specText = await readOptional(path.join(dir, 'spec.md'));
  const known = new Set(specText === null ? [] : parseSpec(specText).scenarios.map((scenario) => scenario.id));
  if (specText === null || known.size === 0) return skip('spec.md is missing or has no scenarios');
  const unknown = breaks.find((id) => !known.has(id));
  if (unknown !== undefined) return skip(`breaks names ${unknown}, which spec.md does not have`);

  const patchFile = path.join(dir, 'mutation.patch');
  const patch = (await stat(patchFile).catch(() => null))?.isFile() ? patchFile : null;
  if (breaks.length > 0 && patch === null) return skip('a mutant needs a mutation.patch');

  if (!(await hasCommit(checkout, commit))) return skip(`unknown commit ${commit}`);

  const kind = breaks.length > 0 || patch !== null ? 'mutant' : 'control';
  return { name, dir, kind, commit, breaks, specText, patch };
}

const readOptional = (file: string): Promise<string | null> => readFile(file, 'utf8').catch(() => null);

function parseManifest(text: string | null): { commit: string; breaks: string[] } | null {
  if (text === null) return null;
  try {
    const { commit, breaks } = JSON.parse(text) as { commit?: unknown; breaks?: unknown };
    if (typeof commit !== 'string' || commit === '') return null;
    if (!Array.isArray(breaks) || !breaks.every((id): id is string => typeof id === 'string')) return null;
    return { commit, breaks };
  } catch {
    return null;
  }
}

const hasCommit = (checkout: string, commit: string): Promise<boolean> =>
  git(checkout, 'cat-file', '-e', `${commit}^{commit}`).then(
    () => true,
    () => false,
  );
