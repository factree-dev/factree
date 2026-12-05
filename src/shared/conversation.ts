// Projection: event log -> one conversation per spec: what the person and the parent said, and
// one line for what the agents under it did. Pure, shared by server and UI.

import { specSubject, type FactoryEvent, type LaneRole } from './events.ts';

export interface ConversationLine {
  /** The event it came from. One event may give two lines, of different kinds. */
  seq: number;
  ts: number;
  kind: 'you' | 'parent' | 'agent' | 'stage' | 'ask' | 'relay' | 'answer';
  /** Who it is about, as the person would say it: `you`, `parent`, `spec`, `plan`, `T3`, `verify`… */
  who: string;
  text: string;
  /** The agent whose own session the line is about. */
  laneId?: string;
  questionId?: string;
}

/** What the lines of a spec's later stages are worked out from. */
interface Progress {
  scenarios: number;
  planned: string[];
  /** The tasks of the current build not combined yet. */
  uncombined: string[];
}

interface Verification {
  total: number;
  verdicts: Record<string, 'pass' | 'fail'>;
}

export interface ConversationsState {
  seq: number;
  bySpec: Record<string, ConversationLine[]>;
  /** specId -> the questions its parent is looking at. */
  considering: Record<string, string[]>;
  /** What every parent's model calls have cost. */
  spendUsd: number;
  /** The spec and the name of each agent, by lane id. */
  owners: Record<string, { specId: string; who: string }>;
  progress: Record<string, Progress>;
  /** Verifiers at work, by lane id. */
  verifications: Record<string, Verification>;
  /** The lines of a spec writer that has no spec yet, by lane id: they join the one it writes. */
  unplaced: Record<string, ConversationLine[]>;
  /** Deleted specs whose id has not been taken again: what a late call still reports about one is dropped. */
  deleted: string[];
}

export const emptyConversations: ConversationsState = { seq: 0, bySpec: {}, considering: {}, spendUsd: 0, owners: {}, progress: {}, verifications: {}, unplaced: {}, deleted: [] };

/** What the person calls an agent: its task, or else what it does. */
export const agentName = (lane: { role: LaneRole; taskId?: string }): string => lane.taskId ?? lane.role;

const LANE_ID = /lane-\d+-[0-9a-f]+/g;
const noProgress: Progress = { scenarios: 0, planned: [], uncombined: [] };

export function reduceConversations(state: ConversationsState, event: FactoryEvent): ConversationsState {
  if (event.seq <= state.seq) return state;
  return fold({ ...state, seq: event.seq }, event);
}

export const projectConversations = (events: Iterable<FactoryEvent>): ConversationsState => {
  let state = emptyConversations;
  for (const event of events) state = reduceConversations(state, event);
  return state;
};

function fold(state: ConversationsState, event: FactoryEvent): ConversationsState {
  const specId = event.laneId.replace(/^spec:/, '');
  /** A line about a spec, from an event with its subject. */
  const onSpec = (next: ConversationsState, entry: Entry): ConversationsState =>
    next.deleted.includes(specId) || event.laneId !== specSubject(specId) ? next : add(next, specId, [line(next, event, entry)]);
  /** A line about an agent, from an event with its lane's id. */
  const onLane = (next: ConversationsState, entry: Omit<Entry, 'who' | 'laneId'>, kindWho?: string): ConversationsState => {
    const owner = next.owners[event.laneId];
    const full = { ...entry, who: kindWho ?? owner?.who ?? 'spec', laneId: event.laneId };
    if (owner) return add(next, owner.specId, [line(next, event, full)]);
    const held = next.unplaced[event.laneId];
    return held ? { ...next, unplaced: { ...next.unplaced, [event.laneId]: [...held, line(next, event, full)] } } : next;
  };

  switch (event.type) {
    case 'lane.created': {
      const { role = 'build', taskId, said } = event.data;
      const who = agentName({ role, taskId });
      // A writer of a new spec has none yet.
      const owner = event.data.specId;
      if (owner === undefined && role !== 'spec') return state;
      let next: ConversationsState =
        owner === undefined
          ? { ...state, unplaced: { ...state.unplaced, [event.laneId]: [] } }
          : { ...state, owners: { ...state.owners, [event.laneId]: { specId: owner, who } }, deleted: without(state.deleted, owner) };
      if (owner !== undefined && role === 'verify') next = { ...next, verifications: { ...next.verifications, [event.laneId]: { total: progressOf(next, owner).scenarios, verdicts: {} } } };
      const lines: Entry[] = [...(said === undefined ? [] : [{ kind: 'you' as const, who: 'you', text: said }]), { kind: 'agent', who, text: 'started', laneId: event.laneId }];
      const written = lines.map((entry) => line(next, event, entry));
      return owner === undefined ? { ...next, unplaced: { ...next.unplaced, [event.laneId]: written } } : add(next, owner, written);
    }
    case 'spec.drafted': {
      const held = state.unplaced[event.laneId];
      if (!held) return state;
      const { specId: written } = event.data;
      const next = {
        ...state,
        owners: { ...state.owners, [event.laneId]: { specId: written, who: 'spec' } },
        unplaced: omit(state.unplaced, event.laneId),
        deleted: without(state.deleted, written),
      };
      return add(next, written, held);
    }
    case 'spec.loaded': {
      const { specId: loaded, scenarios } = event.data;
      return withProgress({ ...state, deleted: without(state.deleted, loaded) }, loaded, { scenarios: scenarios.length });
    }
    case 'spec.deleted': {
      const gone = event.data.specId;
      const theirs = Object.keys(state.owners).filter((laneId) => state.owners[laneId]!.specId === gone);
      return {
        ...state,
        bySpec: omit(state.bySpec, gone),
        considering: omit(state.considering, gone),
        progress: omit(state.progress, gone),
        owners: omit(state.owners, ...theirs),
        verifications: omit(state.verifications, ...theirs),
        deleted: [...without(state.deleted, gone), gone],
      };
    }
    case 'lane.resumed':
      return onLane(state, { kind: 'agent', text: 'started again' });
    case 'lane.finished': {
      const { outcome, error } = event.data;
      const text =
        outcome === 'landed' ? 'finished' : outcome === 'failed' ? `failed${error ? ` · ${error.split('\n', 1)[0]}` : ''}` : outcome === 'stopped' ? 'stopped' : 'stopped · cut off by a restart';
      let next = onLane(state, { kind: 'agent', text });
      // A writer that ended without writing a spec has no conversation to join.
      next = { ...next, unplaced: omit(next.unplaced, event.laneId) };
      const verification = next.verifications[event.laneId];
      if (!verification || verification.total === 0) return next;
      const passed = Object.values(verification.verdicts).filter((verdict) => verdict === 'pass').length;
      return onLane(next, { kind: 'stage', text: passed === verification.total ? 'every scenario proved' : `${passed} of ${verification.total} scenarios proved` });
    }
    case 'scenario.verdict': {
      const verification = state.verifications[event.laneId];
      if (!verification) return state;
      const verdicts = { ...verification.verdicts, [event.data.scenarioId]: event.data.verdict };
      return { ...state, verifications: { ...state.verifications, [event.laneId]: { ...verification, verdicts } } };
    }
    case 'question.asked':
      return onLane(state, { kind: 'ask', text: `asks: ${event.data.text}`, questionId: event.data.questionId });
    case 'question.answered': {
      // Whoever answered it, there is nothing left to look at.
      const owner = state.owners[event.laneId];
      return owner ? consider(state, owner.specId, (open) => without(open, event.data.questionId)) : state;
    }
    case 'permission.requested':
      return onLane(state, { kind: 'ask', text: `asks permission: ${event.data.summary}` });
    case 'spec.approved':
      return onSpec(state, { kind: 'stage', who: 'spec', text: 'approved' });
    case 'spec.planned': {
      const { tasks, problem } = event.data;
      const next = withProgress(state, specId, { planned: tasks.map((task) => task.id) });
      const text = problem === null ? `plan ready with ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}` : `plan not ready: ${problem}`;
      return onSpec(next, { kind: 'stage', who: 'plan', text });
    }
    case 'build.started':
      return onSpec(withProgress(state, specId, { uncombined: progressOf(state, specId).planned }), { kind: 'stage', who: 'build', text: 'build started' });
    case 'task.combined': {
      const owner = state.owners[event.laneId];
      if (!owner) return state;
      const { uncombined } = progressOf(state, owner.specId);
      if (!uncombined.includes(event.data.taskId)) return state;
      const left = without(uncombined, event.data.taskId);
      const next = withProgress(state, owner.specId, { uncombined: left });
      return left.length > 0 ? next : add(next, owner.specId, [line(next, event, { kind: 'stage', who: 'build', text: 'every task combined' })]);
    }
    case 'pr.opened': {
      const { number, updated, repo } = event.data;
      return onSpec(state, { kind: 'stage', who: 'build', text: `pull request #${number} ${updated ? 'updated' : 'opened'}${repo ? ` in ${repo}` : ''}` });
    }
    case 'conversation.said':
      return onSpec(state, { kind: 'you', who: 'you', text: event.data.text });
    case 'parent.said':
      return onSpec(state, { kind: 'parent', who: 'parent', text: event.data.text });
    case 'parent.relayed': {
      const { to, text, delivered, reason } = event.data;
      const told = delivered ? `delivered to ${to} · ${text}` : `not delivered to ${to}${reason ? `: ${reason}` : ''} · ${text}`;
      return onSpec(state, { kind: 'relay', who: 'parent', text: told, laneId: newestNamed(state, specId, to) });
    }
    case 'parent.answered': {
      const { to, laneId, questionId, answer, from } = event.data;
      const next = consider(state, specId, (open) => without(open, questionId));
      return onSpec(next, { kind: 'answer', who: 'parent', text: `${to}: ${answer} · answered from ${source(state.bySpec[specId] ?? [], from)}`, laneId, questionId });
    }
    case 'parent.considering':
      return state.deleted.includes(specId) ? state : consider(state, specId, (open) => [...without(open, event.data.questionId), event.data.questionId]);
    case 'parent.stopped':
      return onSpec(state, { kind: 'parent', who: 'parent', text: `stopped ${event.data.who === 'all' ? 'every agent' : event.data.who}` });
    case 'parent.ran': {
      const { costUsd, error } = event.data;
      // The money is spent whether or not the spec is still there.
      const next = consider({ ...state, spendUsd: state.spendUsd + (costUsd ?? 0) }, specId, () => []);
      return error === undefined ? next : onSpec(next, { kind: 'parent', who: 'parent', text: `could not reply: ${error}` });
    }
    default:
      return state;
  }
}

type Entry = Omit<ConversationLine, 'seq' | 'ts'>;

/** A line as it is shown: no lane id is ever in its words. */
function line(state: ConversationsState, event: FactoryEvent, entry: Entry): ConversationLine {
  const text = entry.text.replace(LANE_ID, (id) => state.owners[id]?.who ?? (id in state.unplaced ? 'spec' : 'an agent'));
  return { ...entry, text, seq: event.seq, ts: event.ts };
}

/** What settled an answer, in words: the requirement, or when the person said it. */
function source(lines: ConversationLine[], from: string): string {
  if (!from.startsWith('message:')) return from;
  const said = lines.find((entry) => entry.kind === 'you' && entry.seq === Number(from.slice('message:'.length)));
  return said ? `your message at ${timeOfDay(said.ts)}` : 'your message';
}

/** 14:02, in the local time of whoever folds. It reads the event's time, never the clock. */
const timeOfDay = (ts: number): string => {
  const at = new Date(ts);
  return [at.getHours(), at.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
};

const newestNamed = (state: ConversationsState, specId: string, who: string): string | undefined =>
  Object.keys(state.owners)
    .reverse()
    .find((laneId) => state.owners[laneId]!.specId === specId && state.owners[laneId]!.who === who);

/** Put lines into a spec's conversation, in the order of the log: a writer's older ones may join late. */
function add(state: ConversationsState, specId: string, lines: ConversationLine[]): ConversationsState {
  const before = state.bySpec[specId] ?? [];
  const all = [...before, ...lines];
  if ((lines[0]?.seq ?? Infinity) < (before.at(-1)?.seq ?? 0)) all.sort((a, b) => a.seq - b.seq);
  return { ...state, bySpec: { ...state.bySpec, [specId]: all } };
}

function consider(state: ConversationsState, specId: string, change: (open: string[]) => string[]): ConversationsState {
  const open = change(state.considering[specId] ?? []);
  return { ...state, considering: open.length > 0 ? { ...state.considering, [specId]: open } : omit(state.considering, specId) };
}

const progressOf = (state: ConversationsState, specId: string): Progress => state.progress[specId] ?? noProgress;

const withProgress = (state: ConversationsState, specId: string, change: Partial<Progress>): ConversationsState => ({
  ...state,
  progress: { ...state.progress, [specId]: { ...progressOf(state, specId), ...change } },
});

const without = (list: string[], item: string): string[] => list.filter((other) => other !== item);

const omit = <T>(record: Record<string, T>, ...keys: string[]): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
