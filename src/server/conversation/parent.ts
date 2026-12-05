// The parent of each spec's conversation. Not a lane: one call to the runtime per message of the person's or
// question of an agent's, briefed from the log alone, so it takes no slot, costs nothing in a quiet build and
// loses nothing in a restart. Calls about one spec run one after another.

import { agentName, projectConversations } from '../../shared/conversation.ts';
import { specSubject, type FactoryEvent, type RuntimeEvent } from '../../shared/events.ts';
import { lanesOfSpec, projectLine } from '../../shared/lanes.ts';
import { projectSpecs, type SpecView } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { LaneError } from '../lanes/errors.ts';
import type { LaneService } from '../lanes/service.ts';
import type { Runtime, SessionResult } from '../runtime/runtime.ts';
import { PARENT_INSTRUCTIONS, parentBrief, type Trigger } from './brief.ts';
import { parentTools } from './tools.ts';

/** How long one call may take. A question it is looking at is hidden from the person meanwhile. */
export const CALL_LIMIT_MS = 120_000;

/** Why the calls about a spec are cut off for good: nothing more is to be said about it. */
const DELETED = 'deleted';

type Called = { kind: 'message'; seq: number; text: string } | { kind: 'question'; laneId: string; questionId: string };

export interface ParentOptions {
  log: EventLog;
  lanes: LaneService;
  runtime: Runtime;
  /** The folder served. */
  root: string;
  /** Resolves when the factory has started whatever an ended agent made room for. */
  settled(): Promise<void>;
}

export class Parent {
  private readonly queues = new Map<string, Promise<void>>();
  /** What cuts off the calls about each spec. */
  private readonly cutoffs = new Map<string, AbortController>();
  /** Questions whose call has not begun, by question id. */
  private readonly queued = new Map<string, { specId: string; laneId: string }>();
  private closing = false;

  constructor(private readonly options: ParentOptions) {}

  /** The person says something about a spec. Resolves once it is in the log; the reply follows in its turn. */
  async say(specId: string, text: string): Promise<void> {
    const message = text.trim();
    if (message === '') throw new LaneError('Say something.');
    if (!this.find(specId)) throw new LaneError('No such spec.');
    const { seq } = this.options.log.append(specSubject(specId), { type: 'conversation.said', data: { text: message } });
    this.enqueue(specId, { kind: 'message', seq, text: message });
  }

  /** Look at each question an agent asks. Returns the unsubscribe, for shutdown: it cuts off every call. */
  watch(): () => void {
    this.closing = false;
    const unsubscribe = this.options.log.subscribe((event) => {
      if (event.type === 'spec.deleted') this.drop(event.data.specId);
      // Not from inside the append: whoever listens after us must hear the question before what we say of it.
      else if (event.type === 'question.asked') queueMicrotask(() => this.consider(event));
    });
    return () => {
      this.closing = true;
      unsubscribe();
      for (const cutoff of this.cutoffs.values()) cutoff.abort();
      this.cutoffs.clear();
      this.queued.clear();
    };
  }

  /** After a restart: nobody is looking at a question any more, so each goes back to the person. */
  recover(): void {
    for (const specId of Object.keys(projectConversations(this.options.log.since(0)).considering)) {
      this.options.log.append(specSubject(specId), { type: 'parent.ran', data: { error: 'interrupted' } });
    }
  }

  /** Resolves when no call is running or waiting. For shutdown and tests. */
  async idle(): Promise<void> {
    await Promise.all(this.queues.values());
  }

  private consider(event: Extract<FactoryEvent, { type: 'question.asked' }>): void {
    if (this.closing) return;
    const { laneId } = event;
    const { questionId } = event.data;
    const lane = projectLine(this.options.log.since(0)).lanes.find((candidate) => candidate.id === laneId);
    // The verifier hears nothing from here. A writer of a new spec has no conversation yet.
    const specId = lane?.specId ?? lane?.draftedSpecId;
    if (!lane || lane.role === 'verify' || specId === undefined || !this.find(specId)) return;
    if (!lane.questions.some((open) => open.questionId === questionId)) return;
    this.looking(specId, laneId, questionId);
    this.queued.set(questionId, { specId, laneId });
    this.enqueue(specId, { kind: 'question', laneId, questionId });
  }

  private looking(specId: string, laneId: string, questionId: string): void {
    this.options.log.append(specSubject(specId), { type: 'parent.considering', data: { laneId, questionId } });
  }

  private enqueue(specId: string, called: Called): void {
    const cutoff = this.cutoffs.get(specId) ?? new AbortController();
    this.cutoffs.set(specId, cutoff);
    const next = (this.queues.get(specId) ?? Promise.resolve())
      .then(() => this.call(specId, called, cutoff.signal))
      .catch((error: unknown) => console.error('factree: the parent of a spec failed:', error));
    this.queues.set(specId, next);
  }

  private drop(specId: string): void {
    this.cutoffs.get(specId)?.abort(DELETED);
    this.cutoffs.delete(specId);
    for (const [questionId, entry] of this.queued) if (entry.specId === specId) this.queued.delete(questionId);
  }

  private async call(specId: string, called: Called, cutoff: AbortSignal): Promise<void> {
    if (called.kind === 'question') this.queued.delete(called.questionId);
    if (cutoff.aborted) {
      // A message Factree stopped before reaching it: say that no reply is coming.
      if (called.kind === 'message' && cutoff.reason !== DELETED) this.options.log.append(specSubject(specId), { type: 'parent.ran', data: { error: 'interrupted' } });
      return;
    }
    const brief = this.brief(specId, called);
    // The question was answered or withdrawn while it waited its turn: nothing to spend a call on.
    if (brief === null) return;

    const { log, lanes, runtime, root, settled } = this.options;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), CALL_LIMIT_MS);
    const signal = AbortSignal.any([cutoff, limit.signal]);
    let result: SessionResult;
    try {
      result = await runtime.run({
        cwd: root,
        prompt: brief,
        instructions: PARENT_INSTRUCTIONS,
        env: {},
        toolsOnly: true,
        tools: parentTools({ specId, log, lanes, signal, settled }),
        signal,
        emit: (event: RuntimeEvent) => {
          if (event.type === 'agent.said' && !cutoff.aborted) log.append(specSubject(specId), { type: 'parent.said', data: { text: event.data.text } });
        },
        beforeEdit: async () => ({ proceed: false, reason: 'The parent changes no files.' }),
        askPermission: async () => false,
      });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(timer);
    }

    const deleted = cutoff.reason === DELETED;
    const failure = cutoff.aborted
      ? 'interrupted'
      : limit.signal.aborted
        ? `it took longer than ${CALL_LIMIT_MS / 1000} seconds`
        : result.ok
          ? undefined
          : (result.error ?? 'the session ended without saying why');
    // What it cost counts, also for a spec that is gone by now; of that one nothing else is said.
    log.append(specSubject(specId), { type: 'parent.ran', data: { costUsd: result.costUsd, error: deleted ? undefined : failure } });
    if (!cutoff.aborted) this.lookAgain(specId);
  }

  /** The end of a call ends every consideration of the spec: say again which questions still wait their turn. */
  private lookAgain(specId: string): void {
    const lanes = projectLine(this.options.log.since(0)).lanes;
    for (const [questionId, entry] of this.queued) {
      if (entry.specId === specId && lanes.some((lane) => lane.id === entry.laneId && lane.questions.some((open) => open.questionId === questionId))) {
        this.looking(specId, entry.laneId, questionId);
      }
    }
  }

  /** What this call is told, from the log as it is now; null when there is no longer anything to call about. */
  private brief(specId: string, called: Called): string | null {
    const events = this.options.log.since(0);
    const spec = this.find(specId, events);
    if (!spec) return null;
    const agents = lanesOfSpec(projectLine(events).lanes, specId);
    let trigger: Trigger;
    if (called.kind === 'message') trigger = called;
    else {
      const lane = agents.find((candidate) => candidate.id === called.laneId);
      const question = lane?.questions.find((open) => open.questionId === called.questionId);
      if (!lane || !question) return null;
      trigger = { kind: 'question', who: agentName(lane), question };
    }
    return parentBrief(spec, projectConversations(events).bySpec[specId] ?? [], agents, trigger);
  }

  private find(specId: string, events = this.options.log.since(0)): SpecView | undefined {
    return projectSpecs(events).specs.find((candidate) => candidate.id === specId);
  }
}
