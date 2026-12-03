// Build from a spec: plan it, or build from the plan it has; retry one task; resume a session that
// stopped short; or send a failed scenario back to build.

import { isPlanning, planIsReady } from '../../shared/build.ts';
import { isLive, projectLine } from '../../shared/lanes.ts';
import { isApproved, projectSpecs, type SpecView } from '../../shared/specs.ts';
import { workOf } from '../../shared/work.ts';
import type { EventLog } from '../eventlog/store.ts';
import { LaneError } from '../lanes/errors.ts';
import type { LaneService } from '../lanes/service.ts';
import type { TaskBuilds } from '../lanes/tasks.ts';
import type { Approvals } from './approvals.ts';
import type { Planner } from './planner.ts';

export class SpecBuilds {
  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    private readonly planner: Planner,
    private readonly tasks: TaskBuilds,
    private readonly approvals: Approvals,
    /** Whose key it is when a person builds a draft: the repo's git user. */
    private readonly person: string,
  ) {}

  /** A ready plan needs nobody's approval: its build starts by itself. Returns the unsubscribe. */
  watch(): () => void {
    return this.log.subscribe((event) => {
      if (event.type !== 'spec.planned' || event.data.problem !== null) return;
      const spec = projectSpecs(this.log.since(0)).specs.find((candidate) => `spec:${candidate.id}` === event.laneId);
      if (spec && planIsReady(spec)) this.tasks.begin(spec.id).catch((error: unknown) => console.error('factree: could not start the build:', error));
    });
  }

  /**
   * Build a spec. A draft that is ready is approved here, in the name of the person whose key this is; one that
   * is not ready is refused, saying what holds it back. Then: from its plan when it has one written for the spec as it now reads,
   * and otherwise by starting a planner, whose ready plan then builds by itself.
   */
  async build(specId: string): Promise<{ planning: boolean }> {
    const spec = this.approved(specId);
    if (isPlanning(spec)) throw new LaneError(`${spec.id} is already being planned.`);
    if (projectLine(this.log.since(0)).lanes.some((lane) => lane.specId === spec.id && lane.role === 'build' && isLive(lane))) throw new LaneError(`${spec.id} is already being built.`);
    if (!planIsReady(spec)) {
      await this.planner.plan(spec.id);
      return { planning: true };
    }
    await this.tasks.begin(spec.id);
    return { planning: false };
  }

  /** Pick a session that stopped short back up. A planner needs its tools again, so the planner resumes its own. */
  resume(laneId: string, text?: string): Promise<void> {
    const lane = projectLine(this.log.since(0)).lanes.find((candidate) => candidate.id === laneId);
    return lane?.role === 'plan' ? this.planner.resume(laneId, text) : this.lanes.resume(laneId, text);
  }

  /** Start a new agent for one failed or stopped task of the spec's build. */
  retry(specId: string, taskId: string): Promise<string> {
    return this.tasks.retry(specId, taskId);
  }

  /** A scenario came back red: start a lane, on top of the verified work, to make it hold. It may change every repo. */
  sendBack(specId: string, scenarioId: string): Promise<string> {
    const spec = this.approved(specId);
    const scenario = spec.scenarios.find((candidate) => candidate.id === scenarioId);
    if (!scenario) throw new LaneError('No such scenario.');
    if (scenario.status !== 'fail') throw new LaneError(`${scenarioId} is not failing.`);
    const verified = projectLine(this.log.since(0)).lanes.find((lane) => lane.id === spec.verifiedLaneId);
    if (!verified || verified.closed === 'discarded') throw new LaneError('The work that was verified is gone. Build the spec again.');

    const prompt = [
      `Fix ${scenario.id} · ${scenario.name}`,
      '',
      `Scenario ${scenario.id} of this spec failed independent verification. Make it hold without weakening the spec or breaking the other scenarios; the verifier will run again when you land.`,
      '',
      scenario.expected ? `Expected: ${scenario.expected}` : '',
      scenario.got ? `Got: ${scenario.got}` : '',
      scenario.detail ? `What the verifier did:\n${scenario.detail}` : '',
      '',
      `The spec (${spec.path}):`,
      '',
      spec.text,
    ]
      .filter((line, index, all) => line !== '' || all[index - 1] !== '')
      .join('\n');
    // A merged lane's branch is gone, but its work is in the user's branch: start from there.
    return this.lanes.start(prompt, { specId: spec.id, from: verified.closed === 'merged' ? undefined : workOf(verified) });
  }

  /** The spec, approved: a ready draft is approved by this key; a draft with something open is refused. */
  private approved(specId: string): SpecView {
    const spec = this.spec(specId);
    if (isApproved(spec)) return spec;
    if (spec.blocker !== null) throw new LaneError(`${spec.id} is not ready: ${spec.blocker}`);
    this.approvals.approve(spec.id, this.person);
    return this.spec(specId);
  }

  private spec(specId: string): SpecView {
    const spec = projectSpecs(this.log.since(0)).specs.find((candidate) => candidate.id === specId);
    if (!spec) throw new LaneError('No such spec.');
    return spec;
  }
}
