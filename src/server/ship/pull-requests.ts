// The last step, by itself: when every scenario of a spec is proved, the build is pushed and a
// pull request opened for it. Nothing is committed here: the branch holds the build and no spec
// file. Nothing here touches a branch on `origin` that Factree did not push for the spec, or the
// person's own branch; merging the pull request is theirs.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { specSubject } from '../../shared/events.ts';
import { projectLine, type LaneView } from '../../shared/lanes.ts';
import { pushedBranches } from '../../shared/pushed.ts';
import { projectSpecs, score, type SpecView } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { git } from '../git/repo.ts';
import type { Workspace } from '../git/workspace.ts';
import { parseSpec } from '../specs/parse.ts';
import { branchName } from './branch-name.ts';
import { freeBranch, isOwn, originHeads, type Heads } from './free-branch.ts';
import type { Namer } from './namer.ts';
import { prBody, prTitle } from './pr-body.ts';

/** Runs the GitHub CLI and returns what it printed. Swapped for a stub in tests. */
export type Gh = (args: string[], cwd: string) => Promise<string>;

const run = promisify(execFile);
export const gh: Gh = async (args, cwd) => (await run('gh', args, { cwd, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();

const PUSH_ATTEMPTS = 3;

export class PullRequests {
  constructor(
    private readonly log: EventLog,
    private readonly workspace: Workspace,
    private readonly namer: Namer,
    private readonly cli: Gh = gh,
  ) {}

  /** Pull requests being opened right now. */
  private readonly opening = new Set<Promise<void>>();

  /** Resolves when nothing is being pushed or opened. For shutdown and tests. */
  async idle(): Promise<void> {
    while (this.opening.size > 0) await Promise.all(this.opening);
  }

  /** Open (or update) the pull request whenever a verifier finishes with every scenario proved. Returns the unsubscribe. */
  watch(): () => void {
    return this.log.subscribe((event) => {
      if (event.type !== 'lane.finished' || event.data.outcome !== 'landed') return;
      const lane = projectLine(this.log.since(0)).lanes.find((candidate) => candidate.id === event.laneId);
      if (lane?.role !== 'verify' || !lane.specId) return;
      const specId = lane.specId;
      const work: Promise<void> = this.open(specId)
        .catch((error: unknown) => this.skip(specId, reasonOf(error)))
        .finally(() => this.opening.delete(work));
      this.opening.add(work);
    });
  }

  /** Push the proved build and open its pull request, or update the open one. Says why, in the log, when it cannot. */
  async open(specId: string): Promise<void> {
    const proved = this.proved(specId);
    if (!proved) return;
    const { built } = proved;
    let { spec } = proved;
    if ((await git(this.workspace.root, 'remote').catch(() => '')).split('\n').indexOf('origin') === -1) return this.skip(specId, 'this repo has no remote called origin');
    const base = await git(this.workspace.root, 'branch', '--show-current');
    if (base === '') return this.skip(specId, 'your checkout is not on a branch, so there is no base to open it against');
    if ((await git(this.workspace.root, 'ls-remote', '--heads', 'origin', base)) === '') return this.skip(specId, `origin has no branch ${base} to open it against; push ${base} first`);

    const open = await this.openPullRequest(spec);
    let wanted = '';
    if (!open) {
      const report = await this.namer.ask(spec, built.branch, this.workspace.root);
      // The agent took a while. Only the build that is still the proved one is offered.
      const now = this.proved(specId, spec.verifyLaneId);
      if (!now) return;
      spec = now.spec;
      wanted = await branchName(this.workspace.root, { id: spec.id, sources: sourcesOf(spec) }, report, this.cli);
    }

    const head = await this.push(spec.id, built, async (heads) => open?.branch ?? freeBranch(this.workspace.root, heads, wanted, pushedBranches(this.log.since(0), spec.id)));
    let pr: { number: number; url: string } | undefined = open;
    if (!pr) {
      const printed = await this.cli(['pr', 'create', '--base', base, '--head', head, '--title', prTitle(spec), '--body', prBody(spec)], this.workspace.root);
      const url = printed.split('\n').reverse().find((line) => /^https?:\/\//.test(line.trim()))?.trim() ?? '';
      pr = { url, number: Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0) };
    }
    this.log.append(specSubject(spec.id), { type: 'pr.opened', data: { laneId: built.id, number: pr.number, url: pr.url, branch: head, base, updated: open !== undefined } });
  }

  /**
   * The spec and its build, when every scenario is proved and the build can still be offered. With `verifyLaneId`,
   * only while that verifier is the spec's newest.
   */
  private proved(specId: string, verifyLaneId?: string): { spec: SpecView; built: LaneView } | undefined {
    const events = this.log.since(0);
    const spec = projectSpecs(events).specs.find((candidate) => candidate.id === specId);
    if (!spec || (verifyLaneId !== undefined && spec.verifyLaneId !== verifyLaneId)) return undefined;
    const { passed, total } = score(spec);
    if (total === 0 || passed < total) return undefined; // not proved: nothing to offer for review

    const built = projectLine(events).lanes.find((lane) => lane.id === spec.verifiedLaneId);
    if (built?.closed === 'merged') this.skip(specId, 'the build was already merged into your branch here, so there is nothing left to review');
    if (built?.closed === 'discarded') this.skip(specId, 'the build was discarded');
    return built && !built.closed ? { spec, built } : undefined;
  }

  /** The spec's open pull request and its branch, looked for on every branch Factree pushed for the spec. */
  private async openPullRequest(spec: SpecView): Promise<{ number: number; url: string; branch: string } | undefined> {
    const pushed = pushedBranches(this.log.since(0), spec.id);
    for (const branch of new Set(pushed.map((entry) => entry.branch))) {
      const listed = await this.cli(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url,isCrossRepository'], this.workspace.root);
      const open = (JSON.parse(listed || '[]') as { number: number; url: string; isCrossRepository?: boolean }[]).find((pr) => !pr.isCrossRepository);
      if (!open) continue;
      // The one this spec last had stays its own whatever was pushed to it since. Any other may be a person's, from
      // a name they reused: then what is on the branch decides, where the log says what Factree pushed there.
      const known = open.number === spec.pr?.number || pushed.some((entry) => entry.branch === branch && entry.commit === undefined);
      if (known || (await isOwn(this.workspace.root, await originHeads(this.workspace.root), branch, pushed))) return { number: open.number, url: open.url, branch };
    }
    return undefined;
  }

  /**
   * Push the build to the branch `choose` picks, and return that branch. The push replaces only what `choose` saw
   * on `origin`: when a branch appears or moves in between it is refused, and the choice is made again.
   */
  private async push(specId: string, built: LaneView, choose: (heads: Heads) => Promise<string>): Promise<string> {
    const commit = await git(this.workspace.root, 'rev-parse', '--verify', `refs/heads/${built.branch}^{commit}`);
    let refused: { lease: string; error: unknown } | undefined;
    for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
      const heads = await originHeads(this.workspace.root);
      const branch = await choose(heads);
      const lease = `refs/heads/${branch}:${heads.get(branch) ?? ''}`;
      if (lease === refused?.lease) break; // nothing moved on origin, so it was refused for another reason
      // Before the push: one that succeeds just before a crash must still be known as Factree's.
      this.log.append(specSubject(specId), { type: 'branch.pushing', data: { laneId: built.id, branch, commit } });
      try {
        await git(this.workspace.root, 'push', `--force-with-lease=${lease}`, 'origin', `${commit}:refs/heads/${branch}`);
        return branch;
      } catch (error) {
        refused = { lease, error };
      }
    }
    throw refused?.error;
  }

  private skip(specId: string, reason: string): void {
    this.log.append(specSubject(specId), { type: 'pr.skipped', data: { reason } });
  }
}

function sourcesOf(spec: SpecView): string[] {
  return [parseSpec(spec.text).frontMatter.sources ?? []].flat();
}

function reasonOf(error: unknown): string {
  const failure = error as { code?: string; stderr?: string; message?: string };
  if (failure.code === 'ENOENT') return 'the GitHub CLI (gh) is not installed';
  const text = (failure.stderr || failure.message || 'it failed').trim().split('\n').slice(-2).join(' ');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
