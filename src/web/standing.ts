// Where a spec stands at each of its four steps: the one place that turns the factory's state
// into the colours, words and links that connect Spec, Plan, Build and Verify on screen.

import { isBuilding, isBuilt, isPlanning, planFailed, planIsCurrent, tally, turns } from '../shared/build.ts';
import { isLive, lanesOfSpec, type LaneView } from '../shared/lanes.ts';
import { isApproved, score, type BuildView, type SpecView, type TaskView } from '../shared/specs.ts';

export interface StationStanding {
  key: string;
  name: string;
  /** What is true here right now, in a few words. */
  text: string;
  color: string;
  href: string;
}

const LIME = 'var(--lime)';
const AMBER = 'var(--amber)';
const RED = 'var(--red)';
const BLUE = 'var(--blue)';
const OFF = 'var(--line)';

type Words = [text: string, color: string];

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The Plan step: who is planning, or what the plan they left is good for. */
export function planStanding(spec: SpecView, lanes: LaneView[]): Words {
  const planner = lanes.find((lane) => lane.id === spec.planLaneId);
  if (isPlanning(spec)) {
    if (planner?.state === 'needs-you') return ['planning · needs you', AMBER];
    if (planner?.state === 'queued') return ['planning · queued', AMBER];
    return ['planning…', BLUE];
  }
  if (planFailed(spec)) return [`plan ${spec.planOutcome === 'failed' ? 'failed' : 'stopped'}`, RED];
  if (!spec.plan) return [isApproved(spec) ? 'ready to plan' : 'waits for approval', OFF];
  if (!planIsCurrent(spec)) return ['plan out of date', AMBER];
  if (spec.plan.problem !== null) return [`plan not ready · ${spec.plan.problem}`, RED];
  return [`planned · ${plural(spec.plan.tasks.length, 'task', 'tasks')}`, LIME];
}

/** A single agent building the whole thing: a fix sent back from Verify, or a build from before plans. */
export const soloOf = (spec: SpecView, lanes: LaneView[]): LaneView | undefined => lanes.find((lane) => lane.id === spec.buildLaneId && lane.taskId === undefined);

/** The lanes of a build's tasks. */
export const taskLanes = (build: BuildView, lanes: LaneView[]): LaneView[] => build.tasks.flatMap((task) => lanes.find((lane) => lane.id === task.laneId) ?? []);

/** The lane whose branch is the whole build, once every task is in it. */
export const wholeBuild = (spec: SpecView, lanes: LaneView[]): LaneView | undefined => (spec.build && isBuilt(spec.build) ? lanes.find((lane) => lane.id === spec.build!.headLaneId) : undefined);

/** "2 of 4 built · 1 failed". */
function progress(build: BuildView): string {
  const { built, total, failed, stopped } = tally(build);
  return [`${built} of ${total} built`, failed > 0 && `${failed} failed`, stopped > 0 && `${stopped} stopped`].filter(Boolean).join(' · ');
}

/** The Build step: one agent's fix if that is the newest build, else the plan's build task by task. */
export function buildStanding(spec: SpecView, lanes: LaneView[]): Words {
  const solo = soloOf(spec, lanes);
  if (solo) {
    if (isLive(solo)) return solo.state === 'needs-you' ? ['building · needs you', AMBER] : solo.state === 'paused' || solo.state === 'queued' ? [`building · ${solo.state}`, AMBER] : ['building…', BLUE];
    return solo.state === 'landed' ? [`built${solo.closed ? ` · ${solo.closed}` : ''}`, LIME] : [`build ${solo.state}`, RED];
  }
  const build = spec.build;
  if (isPlanning(spec) || !build) return [!isPlanning(spec) && planIsCurrent(spec) && spec.plan?.problem === null && isApproved(spec) ? 'ready to build' : 'waits for a plan', OFF];
  const { total, failed, stopped } = tally(build);
  if (isBuilt(build)) {
    const closed = wholeBuild(spec, lanes)?.closed;
    return [`built · ${total} of ${total} tasks${closed ? ` · ${closed}` : ''}`, LIME];
  }
  if (isBuilding(build)) {
    const asking = taskLanes(build, lanes).some((lane) => lane.state === 'needs-you' || lane.state === 'paused');
    return asking ? ['building · needs you', AMBER] : [`building · ${progress(build)}`, BLUE];
  }
  return [progress(build), failed > 0 ? RED : stopped > 0 ? AMBER : OFF];
}

/** What a task's row reads, and its colour. */
export function taskStanding(build: BuildView, task: TaskView, lanes: LaneView[]): Words {
  const lane = lanes.find((candidate) => candidate.id === task.laneId);
  switch (task.status) {
    case 'built':
      return ['built', LIME];
    case 'failed':
      return [task.reason ? `failed · ${task.reason}` : 'failed', RED];
    case 'stopped':
      return ['stopped', AMBER];
    case 'building':
    case 'landed':
      if (lane?.state === 'needs-you') return ['building · needs you', AMBER];
      if (lane?.state === 'paused' || lane?.state === 'queued') return [`building · ${lane.state}`, AMBER];
      return ['building…', BLUE];
    default: {
      const waitsFor = turns(build).find((turn) => turn.task.id === task.id)?.waitsFor;
      return [waitsFor ? `waits for ${waitsFor}` : 'starting…', OFF];
    }
  }
}

export function standing(spec: SpecView, lanes: LaneView[]): StationStanding[] {
  const id = encodeURIComponent(spec.id);
  const { passed, failed, total } = score(spec);
  const approved = isApproved(spec);
  const proved = total > 0 && passed === total;

  const specText = approved ? `approved${spec.approvedBy ? ` by ${spec.approvedBy}` : ''}` : spec.blocker ? 'draft · not ready' : 'draft · press B to build';
  const [planText, planColor] = planStanding(spec, lanes);
  const [buildText, buildColor] = buildStanding(spec, lanes);
  const [verifyText, verifyColor] = spec.verifying
    ? [`proving ${Math.min(total, passed + failed + 1)} of ${total}…`, BLUE]
    : failed > 0
      ? [`${passed}/${total} · ${failed} red`, RED]
      : proved
        ? [`${passed}/${total} proved${spec.pr ? ` · PR #${spec.pr.number}` : ''}`, LIME]
        : spec.run > 0
          ? [`${passed}/${total} proved`, AMBER]
          : ['runs when the build lands', OFF];

  const writing = lanes.find((lane) => lane.role === 'spec' && lane.specId === spec.id && isLive(lane));
  return [
    { key: '1', name: 'Spec', text: writing ? 'being changed…' : specText, color: writing ? BLUE : approved ? LIME : AMBER, href: `#/spec/${id}` },
    { key: '2', name: 'Plan', text: planText, color: planColor, href: `#/spec/${id}/plan` },
    { key: '3', name: 'Build', text: buildText, color: buildColor, href: `#/spec/${id}/build` },
    { key: '4', name: 'Verify', text: verifyText, color: verifyColor, href: `#/spec/${id}/verify` },
  ];
}

/** Where a spec stands, in the words of the furthest step anything has happened at: "draft · press B to build", "planned · 3 tasks". */
export function whereItStands(spec: SpecView, lanes: LaneView[]): string {
  const stations = standing(spec, lanes);
  return (stations.findLast((station) => station.color !== OFF) ?? stations[0]!).text;
}

export type SpecHold = { kind: 'key' } | { kind: 'not-ready'; blocker: string };

/**
 * What the spec itself waits on a person for: its one key when it was saved by hand and nothing is open, or
 * whatever holds it back. Nothing once it is approved, and nothing while a spec writer is still at it: the
 * flow approves or holds the spec when that agent finishes.
 */
export function specHold(spec: SpecView, lanes: LaneView[]): SpecHold | null {
  if (isApproved(spec)) return null;
  if (lanesOfSpec(lanes, spec.id).some((lane) => lane.role === 'spec' && isLive(lane))) return null;
  return spec.blocker ? { kind: 'not-ready', blocker: spec.blocker } : { kind: 'key' };
}

export type Group = 'you' | 'working' | 'done';

export interface Move {
  /** Whose turn it is: yours, the agents', or nobody's. */
  group: Group;
  /** What happens next, in a word or two. */
  hint: string;
  /** Where that happens. */
  href: string;
}

/** The step of a spec's page where a lane's work shows. */
export const stepOf = (lane: Pick<LaneView, 'role'>): string => (lane.role === 'build' ? '/build' : lane.role === 'verify' || lane.role === 'name' ? '/verify' : lane.role === 'plan' ? '/plan' : '');

/** Whose move a spec is waiting on, and what the move is. Anything not running and not finished is yours. */
export function nextMove(spec: SpecView, lanes: LaneView[]): Move {
  const base = `#/spec/${encodeURIComponent(spec.id)}`;
  const own = lanes.filter((lane) => lane.specId === spec.id);
  const asking = own.find((lane) => lane.state === 'needs-you' || lane.state === 'paused');
  if (asking) return { group: 'you', hint: asking.questions.length > 0 ? 'answer' : asking.state === 'paused' ? 'paused' : 'allow?', href: `${base}${stepOf(asking)}` };
  if (own.some((lane) => lane.role === 'spec' && isLive(lane))) return { group: 'working', hint: 'changing', href: base };
  if (isPlanning(spec)) return { group: 'working', hint: 'planning', href: `${base}/plan` };

  const solo = soloOf(spec, lanes);
  const build = solo ? undefined : spec.build;
  if ((solo && isLive(solo)) || (build && isBuilding(build))) return { group: 'working', hint: 'building', href: `${base}/build` };
  if (spec.verifying) return { group: 'working', hint: 'verifying', href: `${base}/verify` };

  if (!isApproved(spec)) return { group: 'you', hint: spec.blocker ? 'fix spec' : 'build', href: base };
  if (solo && solo.state !== 'landed') return { group: 'you', hint: `build ${solo.state}`, href: `${base}/build` };
  if (!solo) {
    if (planFailed(spec)) return { group: 'you', hint: `plan ${spec.planOutcome === 'failed' ? 'failed' : 'stopped'}`, href: `${base}/plan` };
    if (!build) {
      if (spec.plan && planIsCurrent(spec) && spec.plan.problem !== null) return { group: 'you', hint: 'plan not ready', href: `${base}/plan` };
      return { group: 'you', hint: 'build', href: `${base}/build` };
    }
    if (!isBuilt(build)) {
      const { failed, stopped } = tally(build);
      return { group: 'you', hint: failed > 0 ? `${failed} failed` : `${stopped} stopped`, href: `${base}/build` };
    }
  }

  const { passed, failed, total } = score(spec);
  if (failed > 0) return { group: 'you', hint: `${failed} red`, href: `${base}/verify` };
  if (total === 0 || passed < total) return { group: 'you', hint: 'verify', href: `${base}/verify` };
  const verified = lanes.find((lane) => lane.id === spec.verifiedLaneId);
  // Proved and up for review: what is left happens on GitHub.
  if (verified && !verified.closed && spec.pr) return { group: 'done', hint: `PR #${spec.pr.number}`, href: `${base}/verify` };
  // Proved with no pull request: nothing here can clear it. The Build step names the branch that holds it.
  if (verified && !verified.closed) return { group: 'done', hint: 'proved · no PR', href: `${base}/build` };
  return { group: 'done', hint: verified?.closed ?? 'proved', href: base };
}
