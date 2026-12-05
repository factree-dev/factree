// The words the session dock and the pages around it share: who an agent is, how its state reads, what the bar
// says of a conversation, and which agents a dock can show. Pure: no I/O, no clock.
import { planCanResume } from '../shared/build.ts';
import type { ConversationLine, ConversationsState } from '../shared/conversation.ts';
import { isLive, lanesOfSpec, type LaneView } from '../shared/lanes.ts';
import type { SpecView } from '../shared/specs.ts';
import { labelOf } from './tone.ts';

const WHO: Record<LaneView['role'], string> = { spec: 'The spec writer', plan: 'The planner', build: 'The build', verify: 'The verifier', name: 'The branch namer' };

/** "The agent for T2" for a task's agent, else the name of its role. */
export const whoOf = (lane: LaneView): string => (lane.taskId ? `The agent for ${lane.taskId}` : WHO[lane.role]);

/** The state as the dock reads it: an agent that is done has "finished", one cut short is "interrupted". */
export const stateWord = (lane: LaneView): string => (lane.state === 'landed' ? 'finished' : lane.interrupted ? 'interrupted' : labelOf[lane.state]);

/** The latest activity, for the closed bar: what a live agent is doing, or why a failed one failed. */
export const activityOf = (lane: LaneView): string => (isLive(lane) ? lane.log : lane.state === 'failed' ? (lane.error ?? '') : '');

/** The conversation's latest line in one line, for the closed bar. */
export const latestWords = (lines: ConversationLine[]): string => {
  const last = lines.at(-1);
  return last ? `${last.who}: ${last.text.replace(/\s+/g, ' ')}` : '';
};

/** The agent opened from the conversation, if it is still one of this spec's. Else the dock shows the conversation. */
export const openedAgent = (spec: SpecView, lanes: LaneView[], laneId: string | null): LaneView | undefined =>
  laneId === null ? undefined : lanesOfSpec(lanes, spec.id).find((lane) => lane.id === laneId);

/**
 * Whether the message box of an opened session picks its run back up, where the spec knows better than the session:
 * its latest planner. Undefined leaves it to the session.
 */
export const pickedUpIn = (spec: SpecView, lane: LaneView): boolean | undefined => (lane.id === spec.planLaneId ? planCanResume(spec) : undefined);

/** The latest agent that wrote or changed the spec. */
export const specWriterOf = (spec: SpecView, lanes: LaneView[]): LaneView | undefined =>
  lanes.findLast((lane) => lane.role === 'spec' && (lane.specId === spec.id || lane.draftedSpecId === spec.id));

/** Home's agents, in the order they started: specs being written that have no file yet, and the last attempt if it failed. */
export const homeWriters = (lanes: LaneView[]): LaneView[] => {
  const writers = lanes.filter((lane) => lane.role === 'spec' && !lane.specId);
  const last = writers.at(-1);
  return writers.filter((lane) => isLive(lane) || (lane === last && lane.state === 'failed'));
};

/**
 * The conversation of a spec still being written, from the person's sentence on: the writer's own lines until it
 * names its spec, then that spec's. Empty for a writer that ended without one.
 */
export const writerLines = (conversations: ConversationsState, lane: LaneView): ConversationLine[] =>
  conversations.unplaced[lane.id] ?? (lane.draftedSpecId === undefined ? undefined : conversations.bySpec[lane.draftedSpecId]) ?? [];
