// Where a spec's plan and its build stand, and which tasks may start now. Pure, shared by
// server and UI: the scheduler starts exactly what the page says is not waiting.

import { isApproved, type BuildView, type SpecView, type TaskView } from './specs.ts';

/** A planner is at work: running, or finished with its plan not yet read. */
export const isPlanning = (spec: SpecView): boolean =>
  spec.planLaneId !== undefined && (spec.planOutcome === undefined || (spec.planOutcome === 'landed' && spec.plan?.laneId !== spec.planLaneId));

/** The newest planner ended without leaving a plan. */
export const planFailed = (spec: SpecView): boolean =>
  spec.planLaneId !== undefined && spec.planOutcome !== undefined && spec.planOutcome !== 'landed' && spec.plan?.laneId !== spec.planLaneId;

/** The plan was written for the spec as it now reads. */
export const planIsCurrent = (spec: SpecView): boolean => spec.plan !== undefined && spec.plan.behaviourHash === spec.behaviourHash;

/** Build agents may start: an approved spec with a current plan that has no gap. */
export const planIsReady = (spec: SpecView): boolean => isApproved(spec) && planIsCurrent(spec) && spec.plan!.problem === null;

/**
 * The newest planner stopped short and can be picked back up: it failed, was stopped, or left a plan
 * build agents may not start from.
 */
export const planCanResume = (spec: SpecView): boolean => isApproved(spec) && spec.planLaneId !== undefined && !isPlanning(spec) && !planIsReady(spec);

const isBusy = (task: TaskView): boolean => task.status === 'building' || task.status === 'landed';

export interface TaskTurn {
  task: TaskView;
  /** Start an agent for it now. */
  start: boolean;
  /** The task it waits for, when it waits. */
  waitsFor?: string;
}

/**
 * Each task that has no agent yet, in plan order: start it, or say what it waits for. A task waits for
 * every task it depends on to be built, and for any running task that lists a file it also lists.
 */
export function turns(build: BuildView): TaskTurn[] {
  const busy = build.tasks.filter(isBusy);
  const result: TaskTurn[] = [];
  for (const task of build.tasks) {
    if (task.status !== 'pending') continue;
    const dependency = task.dependsOn.find((id) => build.tasks.find((other) => other.id === id)?.status !== 'built');
    const files = new Set(task.touches.map(normal));
    const holder = busy.find((other) => other.touches.some((file) => files.has(normal(file))));
    const waitsFor = dependency ?? holder?.id;
    result.push({ task, start: waitsFor === undefined, waitsFor });
    if (waitsFor === undefined) busy.push(task);
  }
  return result;
}

const normal = (file: string): string => file.replace(/^\.\//, '');

export interface Tally {
  total: number;
  built: number;
  failed: number;
  stopped: number;
  /** Tasks with an agent at work, or work being combined. */
  busy: number;
}

export const tally = (build: BuildView): Tally => ({
  total: build.tasks.length,
  built: build.tasks.filter((task) => task.status === 'built').length,
  failed: build.tasks.filter((task) => task.status === 'failed').length,
  stopped: build.tasks.filter((task) => task.status === 'stopped').length,
  busy: build.tasks.filter(isBusy).length,
});

/** Agents are at work on it, or about to be: nothing has gone wrong that only a person can clear. */
export const isBuilding = (build: BuildView): boolean => {
  const { busy } = tally(build);
  return busy > 0 || turns(build).some((turn) => turn.start);
};

export const isBuilt = (build: BuildView): boolean => build.tasks.length > 0 && build.tasks.every((task) => task.status === 'built');
