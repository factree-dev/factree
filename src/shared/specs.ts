// Projection: event log -> specs and their scoreboards. Pure, shared by server and UI.

import type { FactoryEvent, FlowStep, LaneOutcome, OpenQuestion, PlanDesign, PlanTask, Requirement, Scenario, SpecProblem } from './events.ts';

export type ScenarioStatus = 'unverified' | 'waiting' | 'checking' | 'pass' | 'fail';

export interface ScenarioView extends Scenario {
  status: ScenarioStatus;
  /** How the verifier proved it, in a few words ("e2e · 1.2s"). */
  method?: string;
  detail?: string;
  expected?: string;
  got?: string;
}

/** The plan a planner last wrote for this spec. */
export interface PlanView {
  /** The planner that wrote it. */
  laneId: string;
  /** The behaviour it was written for. The plan is out of date once the spec reads differently. */
  behaviourHash: string;
  design: PlanDesign;
  tasks: PlanTask[];
  /** Why build agents may not start from it; null when it is ready. */
  problem: string | null;
}

/** pending: no agent yet. landed: its agent finished and its work is being combined. built: its work is in the build. */
export type TaskStatus = 'pending' | 'building' | 'landed' | 'built' | 'failed' | 'stopped';

export interface TaskView extends PlanTask {
  status: TaskStatus;
  /** The newest agent for this task. */
  laneId?: string;
  /** Why it failed, when the factory knows ("does not combine with T1"). */
  reason?: string;
}

/** One build of a plan: its tasks, and the lane whose branch holds everything combined so far. */
export interface BuildView {
  no: number;
  tasks: TaskView[];
  headLaneId?: string;
}

export interface SpecView {
  id: string;
  title: string;
  path: string;
  hash: string;
  format?: number;
  text: string;
  purpose: string;
  scope: string;
  behaviour: string;
  behaviourHash: string;
  /** The behaviour a person last approved. The spec is approved while this matches `behaviourHash`. */
  approvedHash?: string;
  approvedBy?: string;
  requirements: Requirement[];
  questions: OpenQuestion[];
  flow: FlowStep[];
  problems: SpecProblem[];
  blocker: string | null;
  scenarios: ScenarioView[];
  plan?: PlanView;
  /** The newest planner, and how it ended (absent while it runs). */
  planLaneId?: string;
  planOutcome?: LaneOutcome;
  /** The newest build of a plan, task by task. */
  build?: BuildView;
  /**
   * The lane whose branch is this spec's build, and whether it has landed: the last task combined into a
   * finished build of a plan, or a single agent's fix sent back from Verify.
   */
  buildLaneId?: string;
  buildLanded: boolean;
  /** The newest verify lane, what it verified, and whether it is still going. */
  verifyLaneId?: string;
  verifiedLaneId?: string;
  /** The newest pull request opened for a proved build, or why none could be. */
  pr?: { number: number; url: string; laneId: string };
  prSkipped?: string;
  /** The newest pull request in each repo, and each repo whose own did not open the last time. The only repo is ''. */
  prs: { repo: string; number: number; url: string; laneId: string }[];
  prFailures: { repo: string; reason: string }[];
  verifying: boolean;
  /** How many verification runs there have been. */
  run: number;
  /**
   * The log position of the latest thing that happened to it: written or edited, approved, planned, an agent
   * of its started, asked the person a question or came to its end, its build merged. The list is ordered by it.
   */
  activity: number;
}

export interface SpecsState {
  seq: number;
  specs: SpecView[];
  /** Which spec each agent run belongs to, by lane id. */
  owners: Readonly<Record<string, string>>;
}

export const emptySpecs: SpecsState = { seq: 0, specs: [], owners: {} };

/** The list of specs: the one that last had something happen to it first. */
export const byActivity = (specs: SpecView[]): SpecView[] => [...specs].sort((a, b) => b.activity - a.activity);

export const isApproved = (spec: SpecView): boolean => spec.approvedHash !== undefined && spec.approvedHash === spec.behaviourHash;

export const score = (spec: SpecView): { passed: number; failed: number; total: number } => ({
  passed: spec.scenarios.filter((scenario) => scenario.status === 'pass').length,
  failed: spec.scenarios.filter((scenario) => scenario.status === 'fail').length,
  total: spec.scenarios.length,
});

/** The spec this event is activity on, if it is activity at all. An agent's ordinary work is not. */
function activityOn(owners: SpecsState['owners'], event: FactoryEvent): string | undefined {
  switch (event.type) {
    case 'spec.loaded':
      return event.data.specId;
    case 'pr.opened':
    case 'spec.approved':
    case 'spec.planned':
      return event.laneId.replace(/^spec:/, '');
    case 'lane.created':
      return event.data.specId;
    case 'lane.resumed':
    case 'question.asked':
    case 'lane.merged':
      return owners[event.laneId];
    case 'lane.finished':
      // An agent that came to its own end. One that was stopped, or cut off by a restart, did not finish anything.
      return event.data.outcome === 'landed' || event.data.outcome === 'failed' ? owners[event.laneId] : undefined;
    default:
      return undefined;
  }
}

export function reduceSpecs(state: SpecsState, event: FactoryEvent): SpecsState {
  if (event.seq <= state.seq) return state;
  if (event.type === 'spec.deleted') {
    const { specId } = event.data;
    return { seq: event.seq, specs: state.specs.filter((spec) => spec.id !== specId), owners: Object.fromEntries(Object.entries(state.owners).filter(([, owner]) => owner !== specId)) };
  }
  // A writer belongs to the spec it was started for, or else to the first one it wrote.
  const owned = event.type === 'lane.created' ? event.data.specId : event.type === 'spec.drafted' && !(event.laneId in state.owners) ? event.data.specId : undefined;
  const owners = owned === undefined ? state.owners : { ...state.owners, [event.laneId]: owned };
  const folded = reduceSpec(state, event);
  const active = activityOn(owners, event);
  return { seq: event.seq, owners, specs: active === undefined ? folded : folded.map((spec) => (spec.id === active ? { ...spec, activity: event.seq } : spec)) };
}

function reduceSpec(state: SpecsState, event: FactoryEvent): SpecView[] {
  const update = (match: (spec: SpecView) => boolean, change: (spec: SpecView) => SpecView): SpecView[] =>
    state.specs.map((spec) => (match(spec) ? change(spec) : spec));

  switch (event.type) {
    case 'spec.loaded': {
      const { specId, scenarios, ...rest } = event.data;
      const previous = state.specs.find((spec) => spec.id === specId);
      // Verdicts are about behaviour: they survive an edit to Decisions or Code, not one to a requirement.
      const kept = previous && previous.behaviourHash === rest.behaviourHash ? previous.scenarios : [];
      const loaded: SpecView = {
        ...(previous ?? { prs: [], prFailures: [], buildLanded: false, verifying: false, run: 0, activity: event.seq }),
        ...rest,
        // Events written before a field existed still fold into a complete view.
        purpose: rest.purpose ?? '',
        scope: rest.scope ?? '',
        requirements: rest.requirements ?? [],
        questions: rest.questions ?? [],
        flow: rest.flow ?? [],
        problems: rest.problems ?? [],
        blocker: rest.blocker ?? null,
        id: specId,
        scenarios: scenarios.map((scenario) => kept.find((old) => old.id === scenario.id) ?? { ...scenario, status: 'unverified' }),
      };
      return previous ? state.specs.map((spec) => (spec.id === specId ? loaded : spec)) : [...state.specs, loaded];
    }
    case 'pr.opened': {
      const { number, url, laneId, repo = '' } = event.data;
      return update(
        (spec) => `spec:${spec.id}` === event.laneId,
        (spec) => ({ ...spec, pr: { number, url, laneId }, prSkipped: undefined, prs: withRepo(spec.prs, { repo, number, url, laneId }), prFailures: spec.prFailures.filter((failure) => failure.repo !== repo) }),
      );
    }
    case 'pr.skipped': {
      const { reason, repo } = event.data;
      return update(
        (spec) => `spec:${spec.id}` === event.laneId,
        // One repo's failure means the others were tried: an earlier "none was opened" no longer holds.
        (spec) => (repo === undefined ? { ...spec, prSkipped: reason, prFailures: [] } : { ...spec, prSkipped: undefined, prFailures: withRepo(spec.prFailures, { repo, reason }) }),
      );
    }
    case 'spec.approved':
      return update(
        (spec) => `spec:${spec.id}` === event.laneId,
        (spec) => ({ ...spec, approvedHash: event.data.behaviourHash, approvedBy: event.data.by }),
      );
    case 'spec.planned':
      return update(
        (spec) => `spec:${spec.id}` === event.laneId,
        (spec) => ({ ...spec, plan: event.data }),
      );
    case 'build.started':
      return update(
        (spec) => `spec:${spec.id}` === event.laneId,
        (spec) => ({
          ...spec,
          build: { no: event.data.buildNo, tasks: (spec.plan?.tasks ?? []).map((task) => ({ ...task, status: 'pending' })) },
          buildLaneId: undefined,
          buildLanded: false,
        }),
      );
    case 'lane.created': {
      const { specId, role, verifies, taskId, buildNo } = event.data;
      // A spec writer and a branch namer are neither its plan, its build nor its proof.
      if (!specId || role === 'spec' || role === 'name') return state.specs;
      return update(
        (spec) => spec.id === specId,
        (spec) =>
          role === 'verify'
            ? { ...spec, verifyLaneId: event.laneId, verifiedLaneId: verifies, verifying: true, run: spec.run + 1, scenarios: spec.scenarios.map(waiting) }
            : role === 'plan'
              ? { ...spec, planLaneId: event.laneId, planOutcome: undefined }
              : taskId !== undefined
                ? spec.build && spec.build.no === buildNo
                  ? { ...spec, build: task(spec.build, (candidate) => candidate.id === taskId, { status: 'building', laneId: event.laneId, reason: undefined }) }
                  : spec
                : { ...spec, buildLaneId: event.laneId, buildLanded: false },
      );
    }
    case 'lane.resumed':
      return update(
        (spec) => spec.buildLaneId === event.laneId || spec.planLaneId === event.laneId,
        (spec) =>
          spec.planLaneId === event.laneId
            ? // The planner is at work again, and the plan it left is being rewritten.
              { ...spec, planOutcome: undefined, plan: spec.plan?.laneId === event.laneId ? undefined : spec.plan }
            : { ...spec, buildLanded: false },
      );
    case 'task.combined':
      return update(
        (spec) => ownsTask(spec, event.laneId),
        (spec) => {
          const build = { ...task(spec.build!, (candidate) => candidate.laneId === event.laneId, { status: 'built' }), headLaneId: event.laneId };
          // The build is whole once its last task is in: from here it is verified and merged as one.
          return build.tasks.every((candidate) => candidate.status === 'built') ? { ...spec, build, buildLaneId: event.laneId, buildLanded: true } : { ...spec, build };
        },
      );
    case 'task.rejected':
      return update(
        (spec) => ownsTask(spec, event.laneId),
        (spec) => ({ ...spec, build: task(spec.build!, (candidate) => candidate.laneId === event.laneId, { status: 'failed', reason: `does not combine with ${event.data.withTaskId}` }) }),
      );
    case 'task.failed':
      return update(
        (spec) => `spec:${spec.id}` === event.laneId && spec.build?.no === event.data.buildNo,
        (spec) => ({ ...spec, build: task(spec.build!, (candidate) => candidate.id === event.data.taskId, { status: 'failed', reason: event.data.reason }) }),
      );
    case 'scenario.checking':
      return update(
        (spec) => spec.verifyLaneId === event.laneId,
        (spec) => ({ ...spec, scenarios: spec.scenarios.map((s) => (s.id === event.data.scenarioId ? { ...s, status: 'checking' } : s)) }),
      );
    case 'scenario.verdict': {
      const { scenarioId, verdict, method, detail, expected, got } = event.data;
      return update(
        (spec) => spec.verifyLaneId === event.laneId,
        (spec) => ({ ...spec, scenarios: spec.scenarios.map((s) => (s.id === scenarioId ? { ...s, status: verdict, method, detail, expected, got } : s)) }),
      );
    }
    case 'lane.finished':
      return state.specs.map((spec) => {
          if (spec.verifyLaneId === event.laneId) {
            // Whatever the verifier did not rule on stays unproven.
            return { ...spec, verifying: false, scenarios: spec.scenarios.map((s) => (s.status === 'waiting' || s.status === 'checking' ? { ...s, status: 'unverified' } : s)) };
          }
          if (spec.planLaneId === event.laneId) return { ...spec, planOutcome: event.data.outcome };
          if (ownsTask(spec, event.laneId)) {
            const { outcome } = event.data;
            return { ...spec, build: task(spec.build!, (candidate) => candidate.laneId === event.laneId, { status: outcome === 'landed' ? 'landed' : outcome === 'failed' ? 'failed' : 'stopped' }) };
          }
          if (spec.buildLaneId === event.laneId) return { ...spec, buildLanded: event.data.outcome === 'landed' };
          return spec;
        });
    default:
      return state.specs;
  }
}

const ownsTask = (spec: SpecView, laneId: string): boolean => spec.build?.tasks.some((candidate) => candidate.laneId === laneId) ?? false;

const task = (build: BuildView, match: (task: TaskView) => boolean, change: Partial<TaskView>): BuildView => ({
  ...build,
  tasks: build.tasks.map((candidate) => (match(candidate) ? { ...candidate, ...change } : candidate)),
});

/** The list with this repo's entry put in its place, or added when it had none. */
const withRepo = <T extends { repo: string }>(entries: T[], entry: T): T[] =>
  entries.some((other) => other.repo === entry.repo) ? entries.map((other) => (other.repo === entry.repo ? entry : other)) : [...entries, entry];

const waiting = ({ id, name, requirement, requirementId, steps }: ScenarioView): ScenarioView => ({ id, name, requirement, requirementId, steps, status: 'waiting' });

export const projectSpecs = (events: Iterable<FactoryEvent>): SpecsState => {
  let state = emptySpecs;
  for (const event of events) state = reduceSpecs(state, event);
  return state;
};
