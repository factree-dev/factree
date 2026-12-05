// Projection: event log -> lanes. Pure, shared by server and UI, so any prefix of
// the log can be folded into the screen as it looked then (replay).

import type { DiffStat, FactoryEvent, LaneRepo, LaneRole, RepoWork } from './events.ts';
import { specFile } from './home.ts';

export type LaneState = 'queued' | 'starting' | 'running' | 'needs-you' | 'paused' | 'landed' | 'failed' | 'stopped' | 'interrupted';

/** One entry of a session's transcript. */
export interface FeedLine {
  seq: number;
  ts: number;
  /** tool: an action. say: the agent's words. thought: its reasoning. you: the human's words. */
  kind: 'tool' | 'say' | 'thought' | 'you' | 'ask' | 'error' | 'info';
  text: string;
  /** For a tool: its id, what it was asked to do, what came back, and whether it worked (unset while running). */
  toolUseId?: string;
  input?: string;
  output?: string;
  ok?: boolean;
}

export interface PendingAsk {
  requestId: string;
  tool: string;
  summary: string;
  reason?: string;
  /** When it started to wait: its event's time. */
  since?: number;
}

export interface Collision {
  collisionId: string;
  file: string;
  withLaneId: string;
  /** The other lane's number, for words on screen. */
  withN: number | null;
  held: boolean;
  /** When it started to wait: its event's time. */
  since?: number;
}

export interface PendingQuestion {
  questionId: string;
  text: string;
  recommended?: string;
  options?: string[];
  /** When it started to wait: its event's time. */
  since?: number;
}

export interface LaneView {
  id: string;
  n: number;
  title: string;
  prompt: string;
  worktree: string;
  branch: string;
  /** The commit it started from: in a multi-repo workspace its task repo's, or ''. */
  baseRef: string;
  runtime: string;
  role: LaneRole;
  specId?: string;
  /** For a verify lane: the build lane whose work it proves. */
  verifies?: string;
  /** For a build lane that builds one task of a plan: the task, and which build of the spec it belongs to. */
  taskId?: string;
  buildNo?: number;
  /** In a multi-repo workspace: the one repo a task lane may change, and every repo of the lane's folder. */
  repo?: string;
  repos?: LaneRepo[];
  /** Once combined in a multi-repo workspace: the branch that holds the build so far, in each repo it has work in. */
  work?: RepoWork[];
  /** Files this lane has changed, as last measured. */
  changed: string[];
  /** What became of a finished lane's branch. */
  closed?: 'merged' | 'discarded';
  state: LaneState;
  /** One-line "what is it doing right now". */
  log: string;
  feed: FeedLine[];
  startedAt: number;
  endedAt?: number;
  /** Time spent queued or paused so far (finished stretches), and when the current stretch began. */
  waitedMs: number;
  waitingSince?: number;
  sessionId?: string;
  model?: string;
  plan?: { done: number; total: number };
  toolCount: number;
  diff: DiffStat;
  asks: PendingAsk[];
  /** Questions the session is waiting on a person to answer. */
  questions: PendingQuestion[];
  /** The human cut the session's turn short and it is waiting for what to do next. */
  interrupted: boolean;
  /** For a spec lane: the spec it wrote. */
  draftedSpecId?: string;
  /** Open collisions: holds this lane is paused on, and overlaps it has been warned about. */
  collisions: Collision[];
  ports?: [number, number];
  costUsd?: number;
  error?: string;
}

export interface LineState {
  /** Last event folded in; events at or below it are ignored (safe on SSE reconnect). */
  seq: number;
  lanes: LaneView[];
  /** How many lanes there have ever been, deleted ones included: the next lane's number follows it. */
  created: number;
}

export const emptyLine: LineState = { seq: 0, lanes: [], created: 0 };

const FEED_LIMIT = 500;

/** What an agent that landed has done, by role. */
const DONE: Record<LaneRole, string> = { spec: 'spec written', plan: 'planned', build: 'built', verify: 'verified', name: 'branch named' };

const LIVE: ReadonlySet<LaneState> = new Set(['queued', 'starting', 'running', 'needs-you', 'paused']);

export const isLive = (lane: LaneView): boolean => LIVE.has(lane.state);

/** Every agent run a spec has had: the ones started for it, and the writer that first wrote it. */
export const lanesOfSpec = (lanes: LaneView[], specId: string): LaneView[] => lanes.filter((lane) => lane.specId === specId || lane.draftedSpecId === specId);

export function reduceLine(state: LineState, event: FactoryEvent): LineState {
  if (event.seq <= state.seq) return state;
  if (event.type === 'lane.created') {
    return { seq: event.seq, lanes: [...state.lanes, createLane(event)], created: state.created + 1 };
  }
  if (event.type === 'spec.deleted') {
    // A deleted spec takes its agent runs with it; whatever they still report finds no lane to land on.
    const gone = new Set(lanesOfSpec(state.lanes, event.data.specId));
    return { seq: event.seq, lanes: state.lanes.filter((lane) => !gone.has(lane)), created: state.created };
  }
  return {
    seq: event.seq,
    created: state.created,
    lanes: state.lanes.map((lane) => (lane.id === event.laneId ? trackWaiting(lane, reduceLane(lane, event, state.lanes), event.ts) : lane)),
  };
}

export const projectLine = (events: Iterable<FactoryEvent>): LineState => {
  let state = emptyLine;
  for (const event of events) state = reduceLine(state, event);
  return state;
};

const isWaiting = (lane: LaneView): boolean => lane.state === 'queued' || lane.state === 'paused';

/** Keep the lane's waiting clock: start it on entering queued/paused, bank it on leaving. */
function trackWaiting(before: LaneView, after: LaneView, ts: number): LaneView {
  if (isWaiting(before) === isWaiting(after)) return after;
  if (isWaiting(after)) return { ...after, waitingSince: ts };
  return { ...after, waitedMs: after.waitedMs + (ts - (before.waitingSince ?? ts)), waitingSince: undefined };
}

/** How long the lane has actually been working: its lifetime minus time queued or paused. */
export const workedMs = (lane: LaneView, now: number): number => {
  const end = Math.max(lane.startedAt, lane.endedAt ?? now);
  const waiting = lane.waitingSince === undefined ? 0 : Math.max(0, end - lane.waitingSince);
  return Math.max(0, end - lane.startedAt - lane.waitedMs - waiting);
};

function createLane(event: Extract<FactoryEvent, { type: 'lane.created' }>): LaneView {
  const { n, title, prompt, worktree, branch, baseRef, runtime, ports, specId } = event.data;
  return {
    id: event.laneId,
    n,
    title,
    prompt,
    worktree,
    branch,
    baseRef,
    runtime,
    role: event.data.role ?? 'build',
    specId,
    verifies: event.data.verifies,
    taskId: event.data.taskId,
    buildNo: event.data.buildNo,
    repo: event.data.repo,
    repos: event.data.repos,
    changed: [],
    state: 'starting',
    log: 'starting session in a fresh worktree',
    feed: [line(event, 'info', `lane created · ${branch}`)],
    startedAt: event.ts,
    waitedMs: 0,
    toolCount: 0,
    diff: { files: 0, added: 0, removed: 0 },
    asks: [],
    questions: [],
    interrupted: false,
    collisions: [],
    ports,
  };
}

function reduceLane(lane: LaneView, event: FactoryEvent, all: LaneView[]): LaneView {
  switch (event.type) {
    case 'question.asked': {
      const questions = [...lane.questions, { ...event.data, since: event.ts }];
      return say({ ...lane, questions, state: liveState({ ...lane, questions }) }, line(event, 'ask', `needs you · ${event.data.text}`));
    }
    case 'question.answered': {
      const questions = lane.questions.filter((question) => question.questionId !== event.data.questionId);
      const state = isLive(lane) ? liveState({ ...lane, questions }) : lane.state;
      return say({ ...lane, questions, state }, line(event, 'info', event.data.answer ? `answered · ${event.data.answer}` : 'question withdrawn'));
    }
    case 'spec.drafted':
      return say({ ...lane, draftedSpecId: event.data.specId }, line(event, 'info', `wrote ${specFile(event.data.specId)}`));
    case 'lane.merged':
      return say({ ...lane, closed: 'merged' }, line(event, 'info', `merged into ${event.data.into}`));
    case 'lane.discarded':
      return say({ ...lane, closed: 'discarded' }, line(event, 'info', 'discarded · worktree and branch removed'));
    case 'task.combined':
      return event.data.work ? { ...lane, work: event.data.work } : lane;
    case 'scenario.checking':
      return say(lane, line(event, 'tool', `checking ${event.data.scenarioId}`));
    case 'scenario.verdict':
      return say(lane, line(event, event.data.verdict === 'pass' ? 'info' : 'error', `${event.data.scenarioId} ${event.data.verdict} · ${event.data.method}`), false);
    case 'lane.resumed':
      // The time it sat finished is not time it worked.
      return say(
        { ...lane, state: 'starting', endedAt: undefined, error: undefined, interrupted: false, waitedMs: lane.waitedMs + Math.max(0, event.ts - (lane.endedAt ?? event.ts)) },
        line(event, 'info', 'resumed · picking up where it left off'),
      );
    case 'lane.queued':
      return say({ ...lane, state: 'queued' }, line(event, 'info', 'queued · waiting for a free lane'));
    case 'collision.detected': {
      const withN = all.find((other) => other.id === event.data.withLaneId)?.n ?? null;
      const collisions = [...lane.collisions, { ...event.data, withN, since: event.ts }];
      const other = withN === null ? 'another lane' : `lane ${withN}`;
      return event.data.held
        ? say({ ...lane, collisions, state: liveState({ ...lane, collisions }) }, line(event, 'ask', `paused · shares ${event.data.file} with ${other}`))
        : say({ ...lane, collisions }, line(event, 'error', `overlap · ${event.data.file} is also changed by ${other}`), false);
    }
    case 'collision.resolved': {
      const collisions = lane.collisions.filter((collision) => collision.collisionId !== event.data.collisionId);
      const state = isLive(lane) ? liveState({ ...lane, collisions }) : lane.state;
      const { how, merged } = event.data;
      const text = how === 'paired' ? 'pairing · both lanes edit the file' : how === 'landed' ? (merged ? 'resumed · the other lane landed, its work is merged in' : 'resumed · the other lane landed') : 'resumed · the other lane ended';
      return say({ ...lane, collisions, state }, line(event, 'info', text));
    }
    case 'session.started':
      return say(
        { ...lane, state: liveState(lane), sessionId: event.data.sessionId, model: event.data.model },
        line(event, 'info', `session started · ${event.data.model}${event.data.credential ? ` · ${event.data.credential}` : ''}`),
      );
    case 'tool.started':
      return say({ ...lane, toolCount: lane.toolCount + 1 }, { ...line(event, 'tool', event.data.summary), toolUseId: event.data.toolUseId, input: event.data.input });
    case 'tool.finished': {
      // The result joins the entry of the call it answers.
      const { toolUseId, ok, output, error } = event.data;
      return { ...lane, feed: lane.feed.map((entry) => (entry.toolUseId === toolUseId ? { ...entry, ok, output: ok ? output : (error ?? output) } : entry)) };
    }
    case 'agent.thought':
      return say(lane, line(event, 'thought', event.data.text), false);
    case 'user.said': {
      const text = event.data.via === 'parent' ? `relayed by the parent · ${event.data.text}` : event.data.text;
      return say({ ...lane, interrupted: false, state: isLive(lane) ? liveState({ ...lane, interrupted: false }) : lane.state }, line(event, 'you', text), false);
    }
    case 'session.interrupted':
      return say({ ...lane, interrupted: true, state: isLive(lane) ? 'needs-you' : lane.state }, line(event, 'ask', 'interrupted · waiting for what to do next'));
    case 'agent.progress':
      return { ...lane, log: `thinking and writing · ${count(event.data.chars)} characters so far` };
    case 'agent.said':
      return say(lane, line(event, 'say', event.data.text), false);
    case 'plan.updated':
      return { ...lane, plan: { done: event.data.done, total: event.data.total } };
    case 'diff.updated':
      return { ...lane, diff: { files: event.data.files, added: event.data.added, removed: event.data.removed }, changed: event.data.paths ?? lane.changed };
    case 'permission.requested': {
      const asks = [...lane.asks, { ...event.data, since: event.ts }];
      return say({ ...lane, asks, state: liveState({ ...lane, asks }) }, line(event, 'ask', `needs you · ${event.data.summary}`));
    }
    case 'permission.resolved': {
      const asks = lane.asks.filter((ask) => ask.requestId !== event.data.requestId);
      const state = isLive(lane) ? liveState({ ...lane, asks }) : lane.state;
      return say({ ...lane, asks, state }, line(event, 'info', event.data.allow ? 'allowed' : 'denied'));
    }
    case 'lane.finished': {
      const { outcome, costUsd, error } = event.data;
      const took = clock(event.ts - lane.startedAt);
      const text = outcome === 'landed' ? `${DONE[lane.role]} in ${took}` : `${outcome} after ${took}${error ? ` · ${firstLine(error)}` : ''}`;
      return say(
        { ...lane, state: outcome, endedAt: event.ts, asks: [], questions: [], interrupted: false, collisions: [], costUsd, error },
        line(event, outcome === 'landed' ? 'info' : 'error', text),
      );
    }
    default:
      return lane;
  }
}

/** A question for the human outranks a pause: it is the thing only you can clear. */
const liveState = (lane: Pick<LaneView, 'asks' | 'questions' | 'collisions' | 'interrupted'>): LaneState =>
  lane.asks.length > 0 || lane.questions.length > 0 || lane.interrupted ? 'needs-you' : lane.collisions.some((collision) => collision.held) ? 'paused' : 'running';

const line = (event: FactoryEvent, kind: FeedLine['kind'], text: string): FeedLine => ({
  seq: event.seq,
  ts: event.ts,
  kind,
  text,
});

/** Append to the feed; headline lines also become the lane's one-line log. */
function say(lane: LaneView, entry: FeedLine, headline = true): LaneView {
  const feed = [...lane.feed, entry].slice(-FEED_LIMIT);
  return headline ? { ...lane, feed, log: entry.text } : { ...lane, feed };
}

/** 840 -> "840", 3210 -> "3.2k". */
const count = (n: number): string => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

const firstLine = (text: string): string => text.split('\n', 1)[0] ?? '';

/** mm:ss, or h:mm:ss past the hour. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (v: number) => String(v).padStart(2, '0');
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
