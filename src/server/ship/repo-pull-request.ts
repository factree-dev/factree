// The pull request of one repo: whether the repo can take one, the open one to update, the push, and the opening.
// Nothing here touches a branch on `origin` that Factree did not push for the spec, or the person's own branch.

import { specSubject, type RepoWork } from '../../shared/events.ts';
import { pushedBranches } from '../../shared/pushed.ts';
import type { SpecView } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { git } from '../git/repo.ts';
import type { Repo } from '../git/workspace.ts';
import { freeBranch, isOwn, originHeads, type Heads } from './free-branch.ts';
import { prBody, prTitle } from './pr-body.ts';
import type { Gh } from './pull-requests.ts';

const PUSH_ATTEMPTS = 3;

export interface OpenPullRequest {
  number: number;
  url: string;
  branch: string;
}

/** What the checks found in a repo that can take a pull request. */
export interface Checked {
  /** The branch checked out there, which the pull request is opened against. */
  base: string;
  /** The spec's open pull request there, to be updated. */
  open?: OpenPullRequest;
}

export class RepoPullRequest {
  constructor(
    private readonly log: EventLog,
    private readonly cli: Gh,
    readonly repo: Repo,
  ) {}

  /** Whether the repo can take the pull request: what was found there, or why not, as part of a sentence. Never rejects. */
  async check(spec: SpecView): Promise<Checked | { problem: string }> {
    const { name, root } = this.repo;
    try {
      if (!(await git(root, 'remote').catch(() => '')).split('\n').includes('origin')) return { problem: `${name || 'this repo'} has no remote called origin` };
      const base = await git(root, 'branch', '--show-current');
      if (base === '') return { problem: `${name === '' ? 'your checkout is not on a branch' : `${name} is on no branch`}, so there is no base to open it against` };
      if ((await git(root, 'ls-remote', '--heads', 'origin', `refs/heads/${base}`)) === '') {
        return { problem: name === '' ? `origin has no branch ${base} to open it against; push ${base} first` : `origin of ${name} has no branch ${base} to open it against (push ${base} first)` };
      }
      return { base, open: await this.findOpen(spec) };
    } catch (error) {
      return { problem: name === '' ? reasonOf(error) : `${name} cannot be reached: ${reasonOf(error)}` };
    }
  }

  /** The spec's open pull request here and its branch, looked for on every branch Factree pushed for the spec. Rejects when `gh` cannot reach the repo. */
  async findOpen(spec: SpecView): Promise<OpenPullRequest | undefined> {
    const { name, root } = this.repo;
    const pushed = pushedBranches(this.log.since(0), spec.id, name);
    // The last name is asked for even where Factree never pushed it: a repo with no pushes yet must be reached too.
    for (const branch of new Set([...pushed.map((entry) => entry.branch), `factree/${spec.id}`])) {
      const listed = await this.cli(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url,isCrossRepository'], root);
      const open = (JSON.parse(listed || '[]') as { number: number; url: string; isCrossRepository?: boolean }[]).find((pr) => !pr.isCrossRepository);
      if (!open) continue;
      // The one this spec last had stays its own whatever was pushed to it since. Any other may be a person's, from
      // a name they reused: then what is on the branch decides, where the log says what Factree pushed there.
      const known = spec.prs.some((pr) => pr.repo === name && pr.number === open.number) || pushed.some((entry) => entry.branch === branch && entry.commit === undefined);
      if (known || (await isOwn(root, await originHeads(root), branch, pushed))) return { number: open.number, url: open.url, branch };
    }
    return undefined;
  }

  /** Push the repo's share of the build, and open its pull request from the `wanted` name or update the open one. */
  async open(spec: SpecView, builtLaneId: string, work: RepoWork, { base, open }: Checked, wanted: string): Promise<{ number: number; url: string }> {
    const { name, root } = this.repo;
    const branch = await this.push(spec.id, builtLaneId, work.branch, async (heads) => open?.branch ?? freeBranch(root, heads, wanted, pushedBranches(this.log.since(0), spec.id, name)));
    const pr = open ?? (await this.create(spec, base, branch));
    this.log.append(specSubject(spec.id), {
      type: 'pr.opened',
      data: { laneId: builtLaneId, number: pr.number, url: pr.url, branch, base, updated: open !== undefined, repo: name || undefined },
    });
    return { number: pr.number, url: pr.url };
  }

  /** Change the description of a pull request here. What `change` leaves alone stays as a person left it. */
  async describe(number: number, change: (body: string) => string): Promise<void> {
    const { body } = JSON.parse(await this.cli(['pr', 'view', String(number), '--json', 'body'], this.repo.root)) as { body: string };
    const changed = change(body);
    if (changed !== body) await this.cli(['pr', 'edit', String(number), '--body', changed], this.repo.root);
  }

  private async create(spec: SpecView, base: string, head: string): Promise<{ number: number; url: string }> {
    const printed = await this.cli(['pr', 'create', '--base', base, '--head', head, '--title', prTitle(spec), '--body', prBody(spec)], this.repo.root);
    const url = printed.split('\n').reverse().find((line) => /^https?:\/\//.test(line.trim()))?.trim() ?? '';
    return { url, number: Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0) };
  }

  /**
   * Push the build to the branch `choose` picks, and return that branch. The push replaces only what `choose` saw
   * on `origin`: when a branch appears or moves in between it is refused, and the choice is made again.
   */
  private async push(specId: string, laneId: string, from: string, choose: (heads: Heads) => Promise<string>): Promise<string> {
    const { name, root } = this.repo;
    const commit = await git(root, 'rev-parse', '--verify', `refs/heads/${from}^{commit}`);
    let refused: { lease: string; error: unknown } | undefined;
    for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
      const heads = await originHeads(root);
      const branch = await choose(heads);
      const lease = `refs/heads/${branch}:${heads.get(branch) ?? ''}`;
      if (lease === refused?.lease) break; // nothing moved on origin, so it was refused for another reason
      // Before the push: one that succeeds just before a crash must still be known as Factree's.
      this.log.append(specSubject(specId), { type: 'branch.pushing', data: { laneId, branch, commit, repo: name || undefined } });
      try {
        await git(root, 'push', `--force-with-lease=${lease}`, 'origin', `${commit}:refs/heads/${branch}`);
        return branch;
      } catch (error) {
        refused = { lease, error };
      }
    }
    throw refused?.error;
  }
}

export function reasonOf(error: unknown): string {
  const failure = error as { code?: string; stderr?: string; message?: string };
  if (failure.code === 'ENOENT') return 'the GitHub CLI (gh) is not installed';
  const text = (failure.stderr || failure.message || 'it failed').trim().split('\n').slice(-2).join(' ');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
