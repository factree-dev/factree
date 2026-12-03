// A build of a plan: one lane per task, started when the plan's order allows, each on top of the
// work already landed. As a task lands, the build so far in its repo is merged into its branch, so the newest
// combined lane always says where the whole build is, one branch per repo: that work is verified as one.

import path from 'node:path';
import { specSubject, type RepoWork } from '../../shared/events.ts';
import { planIsReady, turns } from '../../shared/build.ts';
import { isLive, projectLine, type LaneView } from '../../shared/lanes.ts';
import { projectSpecs, type BuildView, type SpecView, type TaskView } from '../../shared/specs.ts';
import { cwdOf, workOf } from '../../shared/work.ts';
import type { EventLog } from '../eventlog/store.ts';
import { mergeOrConflicts } from '../git/repo.ts';
import type { Workspace } from '../git/workspace.ts';
import { LaneError } from './errors.ts';
import type { LaneService } from './service.ts';

/** What one task's agent is told. `again` when an earlier agent for the task failed or was stopped. */
export type TaskBrief = (spec: SpecView, task: TaskView, again: boolean) => string;

export class TaskBuilds {
  /** One thing at a time: combining a landed task and choosing what starts next must not interleave. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Factree is shutting down: no task may get an agent any more. What waits starts after the restart. */
  private closing = false;

  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    private readonly brief: TaskBrief,
    private readonly workspace: Workspace,
    /** The model of a task's first agent. Absent: the person's Claude Code default. */
    private readonly buildModel?: string,
  ) {}

  /**
   * Follow every task lane to its end: combine what landed, then start what was waiting for it. Returns the
   * unsubscribe, for shutdown: from then on no task gets an agent.
   */
  watch(): () => void {
    const unsubscribe = this.log.subscribe((event) => {
      if (event.type !== 'lane.finished') return;
      const spec = projectSpecs(this.log.since(0)).specs.find((candidate) => candidate.build?.tasks.some((task) => task.laneId === event.laneId));
      if (!spec) return;
      const landed = event.data.outcome === 'landed';
      this.enqueue(async () => {
        if (landed) await this.combine(spec.id, event.laneId);
        await this.advance(spec.id);
      }).catch((error: unknown) => console.error('factree: could not continue the build:', error));
    });
    return () => {
      this.closing = true;
      unsubscribe();
    };
  }

  /** After a restart: combine work that landed just before it, and start whatever that frees. */
  async resume(): Promise<void> {
    for (const spec of projectSpecs(this.log.since(0)).specs) {
      if (!spec.build) continue;
      await this.enqueue(async () => {
        for (const task of spec.build!.tasks) if (task.status === 'landed' && task.laneId) await this.combine(spec.id, task.laneId);
        await this.advance(spec.id);
      }).catch((error: unknown) => console.error('factree: could not continue the build:', error));
    }
  }

  /** Start a new build of the spec's plan: an agent for every task that waits for nothing. */
  async begin(specId: string): Promise<void> {
    await this.enqueue(async () => {
      const { spec, lanes } = this.read(specId);
      if (!planIsReady(spec)) throw new LaneError(`${spec.id} has no ready plan to build from.`);
      if (lanes.some((lane) => lane.specId === spec.id && lane.role === 'build' && isLive(lane))) throw new LaneError(`${spec.id} is already being built.`);
      this.log.append(specSubject(spec.id), { type: 'build.started', data: { buildNo: (spec.build?.no ?? 0) + 1 } });
      await this.advance(spec.id);
    });
  }

  /** Start a new agent for one failed or stopped task, on top of the build so far. Returns its lane's id. */
  retry(specId: string, taskId: string): Promise<string> {
    return this.enqueue(async () => {
      const { spec, lanes } = this.read(specId);
      const task = spec.build?.tasks.find((candidate) => candidate.id === taskId);
      if (!spec.build || !task) throw new LaneError('No such task.');
      if (task.status !== 'failed' && task.status !== 'stopped') throw new LaneError(`${task.id} is not failed or stopped.`);
      if (headOf(spec.build, lanes)?.closed) throw new LaneError('This build was merged or discarded. Build again.');
      return this.start(spec, spec.build, task, lanes, task.laneId !== undefined);
    });
  }

  /** Resolves when nothing is being combined or started. For shutdown and tests. */
  async idle(): Promise<void> {
    await this.queue.catch(() => {});
  }

  /**
   * Start every task whose turn it is. One that cannot get an agent fails, and the others go on: what may start is
   * read again after each, because a task that waited for a file of the failed one no longer waits.
   */
  private async advance(specId: string): Promise<void> {
    while (!this.closing) {
      const { spec, lanes } = this.read(specId);
      const { build } = spec;
      if (!build || headOf(build, lanes)?.closed) return;
      const next = turns(build).find((turn) => turn.start)?.task;
      if (!next) return;
      await this.start(spec, build, next, lanes, false).catch((error: unknown) => this.fail(spec, build, next, error instanceof Error ? error.message : String(error)));
    }
  }

  private fail(spec: SpecView, build: BuildView, task: TaskView, reason: string): void {
    this.log.append(specSubject(spec.id), { type: 'task.failed', data: { taskId: task.id, buildNo: build.no, reason } });
  }

  private async start(spec: SpecView, build: BuildView, task: TaskView, lanes: LaneView[], again: boolean): Promise<string> {
    const head = headOf(build, lanes);
    const laneId = await this.lanes.start(this.brief(spec, task, again), {
      title: `${task.id} · ${task.name}`,
      specId: spec.id,
      taskId: task.id,
      buildNo: build.no,
      repo: task.repo,
      // On top of everything combined so far, in every repo; the first tasks start from the user's HEAD.
      from: head && workOf(head),
      // A second attempt does not repeat the weakness of the first: it runs on the person's default.
      model: again ? undefined : this.buildModel,
    });
    // The shutdown began while it was starting, and may have stopped the other lanes before this one existed.
    if (this.closing) await this.lanes.end([laneId]);
    return laneId;
  }

  /** A task's lane landed: bring the build so far in its repo into its branch, which then is the build there. */
  private async combine(specId: string, laneId: string): Promise<void> {
    const { spec, lanes } = this.read(specId);
    const build = spec.build;
    const task = build?.tasks.find((candidate) => candidate.laneId === laneId);
    const lane = lanes.find((candidate) => candidate.id === laneId);
    if (!build || !task || !lane || task.status !== 'landed') return;
    const repo = lane.repo ?? '';
    // Its work went with the repo: what is left of it here can be neither merged nor verified.
    if (!(await this.workspace.repos()).some((each) => each.name === repo)) return this.fail(spec, build, task, `${repo} is no longer in the workspace`);

    const head = headOf(build, lanes);
    const soFar = head ? workOf(head) : [];
    const branch = soFar.find((work) => work.repo === repo)?.branch;
    const conflicts = branch ? (await mergeOrConflicts(cwdOf(lane), branch).catch(() => ['?'])).map((file) => path.posix.join(repo, file)) : [];
    if (conflicts.length === 0) {
      this.log.append(laneId, { type: 'task.combined', data: { taskId: task.id, work: this.workspace.multi ? withWorkOf(lane, soFar) : undefined } });
      return;
    }
    // Blame the first task already in the build that changed a file the two could not agree on.
    const built = build.tasks.filter((candidate) => candidate.status === 'built' && candidate.repo === task.repo);
    const laneOf = (candidate: TaskView) => lanes.find((other) => other.id === candidate.laneId);
    const other = built.find((candidate) => laneOf(candidate)?.changed.some((file) => conflicts.includes(file))) ?? built.find((candidate) => laneOf(candidate)?.branch === branch) ?? built[0];
    this.log.append(laneId, { type: 'task.rejected', data: { taskId: task.id, withTaskId: other?.id ?? 'the build' } });
  }

  private read(specId: string): { spec: SpecView; lanes: LaneView[] } {
    const events = this.log.since(0);
    const spec = projectSpecs(events).specs.find((candidate) => candidate.id === specId);
    if (!spec) throw new LaneError('No such spec.');
    return { spec, lanes: projectLine(events).lanes };
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => {});
    return result;
  }
}

/**
 * Where the build's work is once this lane's is in it: its own branch in its repo, and the others as they were.
 * What the build started from in a repo stays what it was for the first task there.
 */
const withWorkOf = (lane: LaneView, soFar: RepoWork[]): RepoWork[] => {
  const own = workOf(lane).map((work) => ({ ...work, base: soFar.find((earlier) => earlier.repo === work.repo)?.base ?? work.base }));
  return [...soFar.filter((earlier) => !own.some((work) => work.repo === earlier.repo)), ...own];
};

/** The lane that was combined last, in any repo: it says where everything combined so far is. */
const headOf = (build: BuildView, lanes: LaneView[]): LaneView | undefined => lanes.find((lane) => lane.id === build.headLaneId);
