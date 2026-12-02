// The words the session dock and the pages around it share: who an agent is, how its state reads,
// what the bar says when a step has no agent, and which agent a page docks. Pure: no I/O, no clock.
import { isLive, type LaneView } from '../shared/lanes.ts';
import type { SpecView } from '../shared/specs.ts';
import { labelOf } from './tone.ts';

const WHO: Record<LaneView['role'], string> = { spec: 'The spec writer', plan: 'The planner', build: 'The build', verify: 'The verifier', name: 'The branch namer' };

/** "The agent for T2" for a task's agent, else the name of its role. */
export const whoOf = (lane: LaneView): string => (lane.taskId ? `The agent for ${lane.taskId}` : WHO[lane.role]);

/** The state as the dock reads it: an agent that is done has "finished", one cut short is "interrupted". */
export const stateWord = (lane: LaneView): string => (lane.state === 'landed' ? 'finished' : lane.interrupted ? 'interrupted' : labelOf[lane.state]);

/** The latest activity, for the closed bar: what a live agent is doing, or why a failed one failed. */
export const activityOf = (lane: LaneView): string => (isLive(lane) ? lane.log : lane.state === 'failed' ? (lane.error ?? '') : '');

/** What the bar says on a step that has no agent. */
export const NO_SESSION: Record<'spec' | 'plan' | 'build' | 'verify', string> = {
  spec: 'No session: no agent has written or changed this spec from here.',
  plan: 'No session: no planner has run for this spec yet.',
  build: 'No session: no build agent has run for this spec yet.',
  verify: 'No session: no verifier has run for this spec yet.',
};

/** What the bar says for a task of a build whose agent has not started. */
export const noSessionForTask = (taskId: string): string => `No session: no agent has started for ${taskId} yet.`;

/** The Spec step's agent: the latest one that wrote or changed the spec. */
export const specWriterOf = (spec: SpecView, lanes: LaneView[]): LaneView | undefined =>
  lanes.findLast((lane) => lane.role === 'spec' && (lane.specId === spec.id || lane.draftedSpecId === spec.id));

/** The Verify step's agent: the one naming the pull request's branch while it runs, else the latest verifier. */
export const verifyAgentOf = (spec: SpecView, lanes: LaneView[]): LaneView | undefined =>
  lanes.findLast((lane) => lane.role === 'name' && lane.specId === spec.id && isLive(lane)) ?? lanes.find((lane) => lane.id === spec.verifyLaneId);

/** Home's agents, in the order they started: specs being written that have no file yet, and the last attempt if it failed. */
export const homeWriters = (lanes: LaneView[]): LaneView[] => {
  const writers = lanes.filter((lane) => lane.role === 'spec' && !lane.specId);
  const last = writers.at(-1);
  return writers.filter((lane) => isLive(lane) || (lane === last && lane.state === 'failed'));
};
