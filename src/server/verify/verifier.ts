// Verify: a fresh session proves each scenario of a spec against a landed lane's work.
// Fresh by construction: a new session in a new worktree, briefed only by the spec, with
// the build's worktree, the specs folder (it holds the design), the event log and Claude's session
// transcripts fenced off.

import { homedir } from 'node:os';
import path from 'node:path';
import { isBuilt } from '../../shared/build.ts';
import { isLive, projectLine } from '../../shared/lanes.ts';
import { projectSpecs } from '../../shared/specs.ts';
import { workOf } from '../../shared/work.ts';
import type { EventLog } from '../eventlog/store.ts';
import { LaneError } from '../lanes/errors.ts';
import type { LaneService } from '../lanes/service.ts';
import { specKey } from '../specs/parse.ts';
import { verifierPrompt } from './prompt.ts';
import { reportTool } from './report-tool.ts';

export class Verifier {
  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    /** The factory's directory (`.factree`): the event log and the specs live there. */
    private readonly home: string,
  ) {}

  /**
   * Verify every build of a spec as it lands: a single agent's fix when its lane lands, and a build of
   * a plan once, when its last task has been combined, never on a task of its own. Returns the unsubscribe.
   */
  watch(): () => void {
    const start = (laneId: string) => this.verify(laneId).catch((error: unknown) => console.error('factree: could not start the verifier:', error));
    return this.log.subscribe((event) => {
      if (event.type === 'task.combined') {
        const whole = projectSpecs(this.log.since(0)).specs.some((spec) => spec.build !== undefined && isBuilt(spec.build) && spec.build.headLaneId === event.laneId);
        if (whole) start(event.laneId);
      }
      if (event.type !== 'lane.finished' || event.data.outcome !== 'landed') return;
      const lane = projectLine(this.log.since(0)).lanes.find((candidate) => candidate.id === event.laneId);
      if (lane?.role === 'build' && lane.specId && lane.taskId === undefined) start(lane.id);
    });
  }

  /** Start a verify lane for a landed build lane. Returns the verify lane's id. */
  async verify(buildLaneId: string): Promise<string> {
    const events = this.log.since(0);
    const { lanes } = projectLine(events);
    const built = lanes.find((lane) => lane.id === buildLaneId);
    if (!built || built.role !== 'build' || built.state !== 'landed') throw new LaneError('Only a landed build lane can be verified.');
    const spec = projectSpecs(events).specs.find((candidate) => candidate.id === built.specId);
    if (built.taskId !== undefined && !(spec?.build && isBuilt(spec.build) && spec.build.headLaneId === built.id)) throw new LaneError('That is one task of a build. The verifier runs on the whole build, when its last task has landed.');
    if (built.closed === 'discarded') throw new LaneError('That lane was discarded; there is nothing to verify.');
    if (!spec) throw new LaneError('That lane was not built from a spec, so there are no scenarios to prove.');
    if (spec.scenarios.length === 0) throw new LaneError(`${spec.path} has no scenarios to prove.`);
    if (lanes.some((lane) => lane.id === spec.verifyLaneId && isLive(lane))) throw new LaneError('That spec is already being verified.');

    let verifyLaneId = '';
    const ids = spec.scenarios.map((scenario) => scenario.id);
    const report = reportTool(ids, (ruling) => {
      if (ruling.status === 'checking') this.log.append(verifyLaneId, { type: 'scenario.checking', data: { scenarioId: ruling.scenarioId } });
      else {
        const { status, ...data } = ruling;
        this.log.append(verifyLaneId, { type: 'scenario.verdict', data: { ...data, verdict: status } });
      }
    });

    verifyLaneId = await this.lanes.start(verifierPrompt({ title: spec.title, behaviour: spec.behaviour, scenarios: spec.scenarios }), {
      role: 'verify',
      title: `Verify ${specKey(spec.id)} · run ${spec.run + 1}`,
      specId: spec.id,
      verifies: built.id,
      // The whole build, in every repo it has work in.
      from: workOf(built),
      tools: [report],
      // Every build agent's worktree is fenced off, not only the one whose branch holds the combined build.
      offLimits: [
        ...new Set(lanes.filter((lane) => lane.role === 'build' && lane.specId === spec.id).map((lane) => lane.worktree)),
        path.join(this.home, 'specs'),
        // The log holds each plan's design, and its newest events sit in the files beside it.
        ...['events.db', 'events.db-wal', 'events.db-shm'].map((file) => path.join(this.home, file)),
        path.join(homedir(), '.claude', 'projects'),
      ],
    });
    return verifyLaneId;
  }
}
