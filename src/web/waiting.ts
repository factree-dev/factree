// What waits on a person, one entry per card of the session dock, in the order the dock shows them.
// Pure: no I/O, no clock.
import type { ConversationsState } from '../shared/conversation.ts';
import { lanesOfSpec, type Collision, type LaneView, type PendingAsk, type PendingQuestion } from '../shared/lanes.ts';
import type { SpecView } from '../shared/specs.ts';
import { specHold, type SpecHold } from './standing.ts';

/** One thing that waits. The id is the same for as long as the same thing waits. */
export type Waiting = { id: string } & (
  | { kind: 'question'; lane: LaneView; question: PendingQuestion }
  | { kind: 'permission'; lane: LaneView; ask: PendingAsk }
  | { kind: 'collision'; lane: LaneView; collision: Collision }
  | { kind: 'hold'; specId: string; hold: SpecHold }
);

/**
 * The agents as the person should see them while a parent considers a question: without it. An agent that then
 * asks nothing else is not waiting on the person. The question is back as soon as the parent leaves it to them.
 */
export function withoutConsidered(lanes: LaneView[], considering: ConversationsState['considering']): LaneView[] {
  const open = new Set(Object.values(considering).flat());
  if (open.size === 0) return lanes;
  return lanes.map((lane) => {
    const questions = lane.questions.filter((question) => !open.has(question.questionId));
    if (questions.length === lane.questions.length) return lane;
    const asking = questions.length > 0 || lane.asks.length > 0 || lane.interrupted;
    if (lane.state !== 'needs-you' || asking) return { ...lane, questions };
    return { ...lane, questions, state: lane.collisions.some((collision) => collision.held) ? 'paused' : 'running' };
  });
}

/** Oldest first; what started at the same time stays in the order of the lanes. */
const oldestFirst = <T extends { since?: number }>(lanes: LaneView[], itemsOf: (lane: LaneView) => T[]): { lane: LaneView; item: T }[] =>
  lanes.flatMap((lane) => itemsOf(lane).map((item) => ({ lane, item }))).sort((a, b) => (a.item.since ?? 0) - (b.item.since ?? 0));

/** What these agents wait for: questions, then permissions, then the collisions that hold one of them. */
export const waitingOf = (lanes: LaneView[]): Waiting[] => [
  ...oldestFirst(lanes, (lane) => lane.questions).map(({ lane, item }): Waiting => ({ id: `q:${item.questionId}`, kind: 'question', lane, question: item })),
  ...oldestFirst(lanes, (lane) => lane.asks).map(({ lane, item }): Waiting => ({ id: `a:${item.requestId}`, kind: 'permission', lane, ask: item })),
  ...oldestFirst(lanes, (lane) => lane.collisions.filter((collision) => collision.held)).map(
    ({ lane, item }): Waiting => ({ id: `c:${item.collisionId}`, kind: 'collision', lane, collision: item }),
  ),
];

/** How the ids of one spec's own holds begin. */
export const holdIdsOf = (specId: string): string => `h:${specId}:`;

/**
 * Everything a spec waits for: its own agents, then the spec itself. A hold's id leaves out the file's content,
 * so saving a draft again is not a new thing that waits.
 */
export function waitingOfSpec(spec: SpecView, lanes: LaneView[]): Waiting[] {
  const own = waitingOf(lanesOfSpec(lanes, spec.id));
  const hold = specHold(spec, lanes);
  return hold ? [...own, { id: `${holdIdsOf(spec.id)}${hold.kind}:${spec.approvedHash ?? 'none'}`, kind: 'hold', specId: spec.id, hold }] : own;
}

/** "1 needs you", "3 need you", or nothing when nothing waits. */
export const countWords = (n: number): string => (n === 0 ? '' : n === 1 ? '1 needs you' : `${n} need you`);
