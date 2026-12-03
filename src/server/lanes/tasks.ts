// A build of a plan: one lane per task, started when the plan's order allows, each on top of the
// work already landed. As a task lands, the build so far is merged into its branch, so the newest
// combined lane's branch always holds the whole build: that one branch is verified and merged.

import { specSubject } from '../../shared/events.ts';
import { planIsReady, turns } from '../../shared/build.ts';
import { isLive, projectLine, type LaneView } from '../../shared/lanes.ts';
import { projectSpecs, type BuildView, type SpecView, type TaskView } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { mergeOrConflicts } from '../git/repo.ts';
import { LaneError } from './errors.ts';
import type { LaneService } from './service.ts';

/** What one task's agent is told. `again` when an earlier agent for the task failed or was stopped. */
export type TaskBrief = (spec: SpecView, task: TaskView, again: boolean) => string;

export class TaskBuilds {
  /** One thing at a time: combining a landed task and choosing what starts next must not interleave. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    private readonly brief: TaskBrief,
    /** The model of a task's first agent. Absent: the person's Claude Code default. */
    private readonly buildModel?: string,
  ) {}

  /** Follow every task lane to its end: combine what landed, then start what was waiting for it. Returns the unsubscribe. */
  watch(): () => void {
    return this.log.subscribe((event) => {
      if (event.type !== 'lane.finished') return;
      const spec = projectSpecs(this.log.since(0)).specs.find((candidate) => candidate.build?.tasks.some((task) => task.laneId === event.laneId));
      if (!spec) return;
      const landed = event.data.outcome === 'landed';
      this.enqueue(async () => {
        if (landed) await this.combine(spec.id, event.laneId);
        await this.advance(spec.id);
      }).catch((error: unknown) => console.error('factree: could not continue the build:', error));
    });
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
      return this.start(spec, spec.build, task, lanes, true);
    });
  }

  /** Resolves when nothing is being combined or started. For shutdown and tests. */
  async idle(): Promise<void> {
    await this.queue.catch(() => {});
  }

  /** Start every task whose turn it is. */
  private async advance(specId: string): Promise<void> {
    const { spec, lanes } = this.read(specId);
    if (!spec.build || headOf(spec.build, lanes)?.closed) return;
    for (const turn of turns(spec.build)) if (turn.start) await this.start(spec, spec.build, turn.task, lanes, false);
  }

  private start(spec: SpecView, build: BuildView, task: TaskView, lanes: LaneView[], again: boolean): Promise<string> {
    return this.lanes.start(this.brief(spec, task, again), {
      title: `${task.id} · ${task.name}`,
      specId: spec.id,
      taskId: task.id,
      buildNo: build.no,
      // On top of everything combined so far; the first tasks start from the user's HEAD.
      from: headOf(build, lanes)?.branch,
      // A second attempt does not repeat the weakness of the first: it runs on the person's default.
      model: again ? undefined : this.buildModel,
    });
  }

  /** A task's lane landed: bring the build so far into its branch, which then is the build. */
  private async combine(specId: string, laneId: string): Promise<void> {
    const { spec, lanes } = this.read(specId);
    const build = spec.build;
    const task = build?.tasks.find((candidate) => candidate.laneId === laneId);
    const lane = lanes.find((candidate) => candidate.id === laneId);
    if (!build || !task || !lane || task.status !== 'landed') return;
    const head = headOf(build, lanes);
    const conflicts = head ? await mergeOrConflicts(lane.worktree, head.branch).catch(() => ['?']) : [];
    if (conflicts.length === 0) {
      this.log.append(laneId, { type: 'task.combined', data: { taskId: task.id } });
      return;
    }
    // Blame the first task already in the build that changed a file the two could not agree on.
    const built = build.tasks.filter((candidate) => candidate.status === 'built');
    const changedBy = (candidate: TaskView) => lanes.find((other) => other.id === candidate.laneId)?.changed ?? [];
    const other = built.find((candidate) => changedBy(candidate).some((file) => conflicts.includes(file))) ?? built.find((candidate) => candidate.laneId === head?.id) ?? built[0];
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

/** The lane whose branch holds everything combined so far. */
const headOf = (build: BuildView, lanes: LaneView[]): LaneView | undefined => lanes.find((lane) => lane.id === build.headLaneId);
