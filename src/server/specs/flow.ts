// The flow keeps going until a person is really needed. A spec an agent wrote with nothing
// open is approved by the flow, and an approved spec with no plan gets a planner, with no key
// pressed. A spec written by hand waits for one key, which does both.

import { planIsReady } from '../../shared/build.ts';
import { isLive, projectLine } from '../../shared/lanes.ts';
import { isApproved, projectSpecs, type SpecView } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import type { Approvals } from './approvals.ts';
import type { Planner } from './planner.ts';
import type { SpecWatcher } from './watcher.ts';

/** Who approved a spec nobody had to approve. */
export const FLOW = 'flow · nothing open';

export class Flow {
  constructor(
    private readonly log: EventLog,
    private readonly specs: SpecWatcher,
    private readonly approvals: Approvals,
    private readonly planner: Planner,
  ) {}

  /** Carry on from every spec agent that finishes having reported its spec. Returns the unsubscribe. */
  watch(): () => void {
    return this.log.subscribe((event) => {
      if (event.type !== 'lane.finished' || event.data.outcome !== 'landed') return;
      const lane = projectLine(this.log.since(0)).lanes.find((candidate) => candidate.id === event.laneId);
      if (lane?.role !== 'spec' || !lane.draftedSpecId) return;
      this.afterSpecAgent(lane.draftedSpecId).catch((error: unknown) => console.error('factree: could not carry on from the spec:', error));
    });
  }

  /** A person's key on a draft: approve it in their name, then plan. Refused, saying why, when the spec is not ready. */
  async approve(specId: string, by: string): Promise<void> {
    this.approvals.approve(specId, by);
    await this.planIfNeeded(specId);
  }

  private async afterSpecAgent(specId: string): Promise<void> {
    await this.specs.scan(); // the agent's last edit may be newer than the last look at the file
    const spec = this.find(specId);
    if (!spec || spec.blocker !== null) return; // held back: its page says by what
    if (!isApproved(spec)) this.approvals.approve(spec.id, FLOW);
    await this.planIfNeeded(spec.id);
  }

  /** Start a planner unless the spec has a plan for what it now says, or any of its agents is still at work. */
  private async planIfNeeded(specId: string): Promise<void> {
    const spec = this.find(specId);
    if (!spec || !isApproved(spec) || planIsReady(spec)) return;
    if (projectLine(this.log.since(0)).lanes.some((lane) => lane.specId === spec.id && isLive(lane))) return;
    await this.planner.plan(spec.id);
  }

  private find(specId: string): SpecView | undefined {
    return projectSpecs(this.log.since(0)).specs.find((candidate) => candidate.id === specId);
  }
}
