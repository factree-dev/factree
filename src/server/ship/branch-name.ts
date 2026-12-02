// Decides the name of a pull request's branch: a written rule first, then the style the merged pull requests
// share, then `<type>/<spec id>`. Whatever cannot be worked out falls through to the last; it never fails.

import { git } from '../git/repo.ts';
import { fillPattern, sharedPattern, ticketOf, type MergedBranch } from './branch-style.ts';
import type { NamingReport } from './namer.ts';
import type { Gh } from './pull-requests.ts';

/** How many of the most recently merged pull requests have a say, and how many are listed to find them. */
const COUNTED = 30;
const LISTED = 100;

export interface NamedSpec {
  id: string;
  /** The front matter's `sources`, where a ticket is looked for. */
  sources: string[];
}

/** The name wanted for the spec's branch, taken or not. `report` is null when the naming agent gave none. */
export async function branchName(repoRoot: string, spec: NamedSpec, report: NamingReport | null, cli: Gh): Promise<string> {
  if (!report) return `feat/${spec.id}`;
  const pattern = report.rules[0] ?? sharedPattern(await mergedBranches(repoRoot, cli), report.type);
  const name = pattern === null ? null : await fill(repoRoot, pattern, spec, cli);
  return name ?? `${report.type}/${spec.id}`;
}

async function fill(repoRoot: string, pattern: string, spec: NamedSpec, cli: Gh): Promise<string | null> {
  const user = pattern.includes('{user}') ? await cli(['api', 'user', '--jq', '.login'], repoRoot).catch(() => '') : '';
  const name = fillPattern(pattern, { id: spec.id, ticket: ticketOf(spec.sources), user: user.trim() || undefined });
  return name !== null && (await isValid(repoRoot, name)) ? name : null;
}

async function mergedBranches(repoRoot: string, cli: Gh): Promise<MergedBranch[]> {
  try {
    const printed = await cli(['pr', 'list', '--state', 'merged', '--limit', String(LISTED), '--json', 'headRefName,author,mergedAt'], repoRoot);
    const merged = JSON.parse(printed || '[]') as { headRefName: string; author: { login: string } | null; mergedAt: string }[];
    return merged
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
      .slice(0, COUNTED)
      .map(({ headRefName, author }) => ({ branch: headRefName, author: author?.login ?? '' }));
  } catch {
    return []; // no history to go by is no style, never no pull request
  }
}

const isValid = (repoRoot: string, name: string): Promise<boolean> =>
  name.startsWith('-')
    ? Promise.resolve(false)
    : git(repoRoot, 'check-ref-format', `refs/heads/${name}`).then(
        () => true,
        () => false,
      );
