// The last step, by itself: when every scenario of a spec is proved, the build is pushed and a pull request
// opened in every repo it changed, all or none, linked in merge order. One repo's part is repo-pull-request.ts.
// Nothing is committed here: the branches hold the build and no spec file. Merging is the person's.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { specSubject, type PlanTask, type RepoWork } from '../../shared/events.ts';
import { projectLine, type LaneView } from '../../shared/lanes.ts';
import { mergeOrder } from '../../shared/merge-order.ts';
import { projectSpecs, score, type SpecView } from '../../shared/specs.ts';
import { workOf } from '../../shared/work.ts';
import type { EventLog } from '../eventlog/store.ts';
import { git } from '../git/repo.ts';
import type { Repo, Workspace } from '../git/workspace.ts';
import { parseSpec } from '../specs/parse.ts';
import { branchName } from './branch-name.ts';
import type { Namer } from './namer.ts';
import { withMergeOrder } from './pr-body.ts';
import { reasonOf, RepoPullRequest } from './repo-pull-request.ts';

/** Runs the GitHub CLI and returns what it printed. Swapped for a stub in tests. */
export type Gh = (args: string[], cwd: string) => Promise<string>;

const run = promisify(execFile);
export const gh: Gh = async (args, cwd) => (await run('gh', args, { cwd, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();

/** A pull request as the merge order lists it. */
type Listed = { repo: string; number: number; url: string };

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

  /**
   * Push the proved build and open a pull request in every repo it changed, or update the open ones. Nothing is
   * pushed before every one of those repos is known to be able to take one. Says why, in the log, when it cannot.
   */
  async open(specId: string): Promise<void> {
    const proved = this.proved(specId);
    if (!proved) return;
    const { spec, built } = proved;
    const { changed, gone } = await this.changedRepos(built);
    if (changed.length + gone.length === 0) return this.skip(specId, 'the build changed no repo');

    const checks = await Promise.all(changed.map(async (each) => ({ ...each, checked: await each.repo.check(spec) })));
    const ready = checks.flatMap(({ checked, ...each }) => ('problem' in checked ? [] : [{ ...each, checked }]));
    const problems = [...gone.map((name) => `${name} is no longer in the workspace`), ...checks.flatMap(({ checked }) => ('problem' in checked ? [checked.problem] : []))];
    if (problems.length > 0) return this.skip(specId, problems.join('; '));

    const named = await Promise.all(ready.map(async (each) => ({ ...each, wanted: each.checked.open ? '' : await this.nameFor(spec, built, each.repo.repo) })));
    // The agents took a while. Only the build that is still the proved one is offered.
    const now = this.proved(specId, spec.verifyLaneId);
    if (!now) return;

    const tasks = now.spec.build?.tasks ?? [];
    const opened: Listed[] = [];
    for (const { repo: name } of mergeOrder(tasks, named.map((each) => each.work.repo)).order) {
      const { repo, work, checked, wanted } = named.find((each) => each.work.repo === name)!;
      try {
        opened.push({ repo: name, ...(await repo.open(now.spec, built.id, work, checked, wanted)) });
      } catch (error) {
        this.skip(specId, reasonOf(error), name || undefined); // the others still open
      }
    }
    if (this.workspace.multi) await this.linkTogether(now.spec, opened, tasks);
  }

  /** The repos the build has commits in, and those that have left the workspace since. The only repo always counts. */
  private async changedRepos(built: LaneView): Promise<{ changed: { repo: RepoPullRequest; work: RepoWork }[]; gone: string[] }> {
    const repos = await this.workspace.repos();
    const changed: { repo: RepoPullRequest; work: RepoWork }[] = [];
    const gone: string[] = [];
    for (const work of workOf(built)) {
      const repo = repos.find((candidate) => candidate.name === work.repo);
      if (!repo) gone.push(work.repo);
      else if (!this.workspace.multi || Number(await git(repo.root, 'rev-list', '--count', `${work.base}..refs/heads/${work.branch}`)) > 0) changed.push({ repo: this.inRepo(repo), work });
    }
    return { changed, gone };
  }

  /** The branch name wanted in this repo, by its own rules and history. */
  private async nameFor(spec: SpecView, built: LaneView, repo: Repo): Promise<string> {
    const report = await this.namer.ask(spec, this.workspace.multi ? undefined : built.branch, repo);
    return branchName(repo.root, { id: spec.id, sources: sourcesOf(spec) }, report, this.cli);
  }

  /** Write the merge order into the description of each pull request: those just opened, and the spec's other open ones. */
  private async linkTogether(spec: SpecView, opened: Listed[], tasks: PlanTask[]): Promise<void> {
    const repos = new Map((await this.workspace.repos()).map((repo) => [repo.name, this.inRepo(repo)]));
    const others = await Promise.all(
      spec.prs
        .filter((pr) => !opened.some((each) => each.repo === pr.repo))
        .map(async ({ repo }): Promise<Listed[]> => {
          const open = await repos.get(repo)?.findOpen(spec).catch(() => undefined);
          return open ? [{ repo, number: open.number, url: open.url }] : [];
        }),
    );
    const all = [...opened, ...others.flat()];
    if (all.length < 2) return;
    for (const { repo, number } of all) {
      // The pull request is open whether or not its description can be changed; the next proved build tries again.
      await repos
        .get(repo)
        ?.describe(number, (body) => withMergeOrder(body, all, tasks))
        .catch((error: unknown) => console.error(`factree: could not write the merge order into ${repo} #${number}:`, reasonOf(error)));
    }
  }

  private readonly inRepo = (repo: Repo): RepoPullRequest => new RepoPullRequest(this.log, this.cli, repo);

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

  private skip(specId: string, reason: string, repo?: string): void {
    this.log.append(specSubject(specId), { type: 'pr.skipped', data: { reason, repo } });
  }
}

function sourcesOf(spec: SpecView): string[] {
  return [parseSpec(spec.text).frontMatter.sources ?? []].flat();
}
