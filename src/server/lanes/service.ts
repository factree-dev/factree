// A lane = one task, one worktree, one background session. This owns the lifecycle
// and writes it to the log; it knows nothing about HTTP or about which agent runs.

import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DiffStat, LaneOutcome, LaneRepo, LaneRole, RepoWork, RuntimeEvent } from '../../shared/events.ts';
import { isLive, projectLine } from '../../shared/lanes.ts';
import { cwdOf, treesOf } from '../../shared/work.ts';
import type { EventLog } from '../eventlog/store.ts';
import { git } from '../git/repo.ts';
import { singleRepo, type Workspace } from '../git/workspace.ts';
import type { Runtime, SessionResult, SessionTool } from '../runtime/runtime.ts';
import { Collisions, type LaneInfo } from './collisions.ts';
import { confinement, folderConfinement, outsideItsRepos } from './confinement.ts';
import { LaneError } from './errors.ts';
import { commitFolder, findStarts, folderOf, folderPath, layOut, measureFolder, type Folder } from './folders.ts';
import { Inbox } from './inbox.ts';
import { Slots } from './slots.ts';

export { LaneError } from './errors.ts';

const EDITING_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash']);
const TITLE_MAX = 64;
const PATHS_MAX = 500;
/** Each lane gets ten ports of its own, so two dev servers never fight over one. */
const PORT_BASE = 5000;
const PORT_SPAN = 10;
/** How long a stopped session is given to wind down before whoever waits for it carries on. */
const STOP_WAIT_MS = 10_000;

/** Why a run of these roles is never picked back up. */
const NOT_RESUMED: Record<Exclude<LaneRole, 'build' | 'plan'>, string> = {
  spec: 'A spec run is not resumed: ask for the change again instead.',
  verify: 'A verifier is not resumed: verify again instead.',
  name: 'A branch namer is not resumed: the pull request opens without it.',
};

/** What a caller may decide about a new lane beyond its prompt. */
export interface LanePlan {
  title?: string;
  role?: LaneRole;
  specId?: string;
  /** For a verify lane: the build lane whose work it checks. */
  verifies?: string;
  /** What to start from instead of HEAD: a branch or commit of the only repo, or a branch per repo. */
  from?: string | RepoWork[];
  /** In a multi-repo workspace, for a task: the one repo it may change. */
  repo?: string;
  tools?: SessionTool[];
  offLimits?: string[];
  /**
   * Work in the user's own checkout instead of a worktree, and write only under this folder of it.
   * For lanes whose whole output is files the user wants in place, such as a spec.
   */
  inPlace?: string;
  /** With `inPlace`: the only files, relative to the checkout, the lane may write. */
  only?: string[];
  /** For a build lane that builds one task of a plan: the task, and which build of the spec it belongs to. */
  taskId?: string;
  buildNo?: number;
  /**
   * Run without a person: whatever needs permission is refused instead of asked, and the lane is stopped this
   * long after it gets its slot.
   */
  unattendedMs?: number;
  /** The model to run on, also when resumed. Without it, the person's Claude Code default. */
  model?: string;
}

/**
 * What a resumed session needs again because the log does not hold it: the tools it was lent, and where
 * it may write.
 */
export interface ResumePlan {
  tools?: SessionTool[];
  inPlace?: string;
  only?: string[];
  /** What to tell the session when the person typed nothing. */
  carryOn?: string;
}

interface Work {
  inPlace?: string;
  /** The earlier session to continue, when this run picks a finished lane back up. */
  resume?: string;
  only?: string[];
  taskId?: string;
  buildNo?: number;
  role: LaneRole;
  specId?: string;
  verifies?: string;
  tools?: SessionTool[];
  offLimits?: string[];
  unattendedMs?: number;
  model?: string;
  n: number;
  title: string;
  prompt: string;
  worktree: string;
  branch: string;
  baseRef: string;
  repo?: string;
  repos?: LaneRepo[];
  /** The repos that must still be in the workspace when the lane gets its slot. */
  needs: string[];
  ports: [number, number];
}

interface RunningLane {
  controller: AbortController;
  /** Open permission questions, by request id. */
  asks: Map<string, (allow: boolean) => void>;
  /** What the human types to this session, and how to cut its current turn short once the runtime says how. */
  inbox: Inbox;
  interrupt?: () => Promise<void>;
  /** Open questions to the human, by question id. */
  questions: Map<string, (answer: string) => void>;
  done: Promise<void>;
}

export interface LaneServiceOptions {
  log: EventLog;
  runtime: Runtime;
  /** The folder served: the repo, or the folder above the repos. */
  repoRoot: string;
  /** Absent means `repoRoot` alone. */
  workspace?: Workspace;
  /** The factory's directory inside that folder (`.factree`). */
  home: string;
  /** Commit new lanes branch from. */
  baseRef: () => Promise<string | null>;
  /** Lanes that may run at once; more wait their turn. */
  maxLanes?: number;
  /** Ask before each shell command instead of running them confined. */
  askBeforeCommands?: boolean;
}

export class LaneService {
  private readonly running = new Map<string, RunningLane>();
  private readonly known = new Map<string, LaneInfo>();
  private readonly diffs = new Map<string, DiffReporter>();
  private readonly slots: Slots;
  private readonly collisions: Collisions;
  private readonly workspace: Workspace;
  /** Specs that are being deleted: no lane may start for one. */
  private readonly barred = new Set<string>();

  constructor(private readonly options: LaneServiceOptions) {
    this.workspace = options.workspace ?? singleRepo(options.repoRoot);
    this.slots = new Slots(options.maxLanes ?? 6);
    this.collisions = new Collisions(
      options.log,
      (laneId) => this.known.get(laneId),
      async (laneId, tree, branch) => this.diffs.get(laneId)?.measureFrom(tree.repo, await git(tree.dir, 'rev-parse', branch)),
    );
  }

  /** Lanes still marked live in the log belong to a process that died. Close them. */
  recoverInterrupted(): void {
    for (const lane of projectLine(this.options.log.since(0)).lanes) {
      if (isLive(lane)) this.options.log.append(lane.id, { type: 'lane.finished', data: { outcome: 'interrupted' } });
    }
  }

  async start(prompt: string, plan: LanePlan = {}): Promise<string> {
    const text = prompt.trim();
    if (text === '') throw new LaneError('Say what the lane should build.');
    const { log, runtime, repoRoot, home } = this.options;
    const admit = () => {
      if (plan.specId !== undefined && this.barred.has(plan.specId)) throw new LaneError(`${plan.specId} is being deleted.`);
    };
    admit();
    const role = plan.role ?? 'build';
    const rootFolder = this.workspace.multi && plan.inPlace !== undefined;
    if (rootFolder && (await this.workspace.repos()).length === 0) throw new LaneError('No repo in this folder has a commit yet. Make one, then start a lane.');
    const starts = rootFolder ? null : await findStarts(this.workspace, { ...plan, role }, this.options.baseRef);

    // Again, now that nothing more is awaited before the lane exists: a delete may have begun meanwhile.
    admit();
    const n = projectLine(log.since(0)).created + 1;
    const laneId = `lane-${n}-${randomBytes(2).toString('hex')}`;
    const firstPort = PORT_BASE + n * PORT_SPAN;
    // A lane in the checkout has no folder or branch of its own, and above the repos no commit it starts from either.
    const folder: Folder = starts && !plan.inPlace ? folderOf(starts, folderPath(home, laneId), `factree/${laneId}`, plan.repo) : { worktree: repoRoot, branch: '', baseRef: starts?.starts[0]?.commit ?? '' };
    const work: Work = {
      role,
      inPlace: plan.inPlace,
      only: plan.only,
      taskId: plan.taskId,
      buildNo: plan.buildNo,
      specId: plan.specId,
      verifies: plan.verifies,
      tools: plan.tools,
      offLimits: plan.offLimits,
      unattendedMs: plan.unattendedMs,
      model: plan.model,
      n,
      title: plan.title ?? titleOf(text),
      prompt: text,
      ...folder,
      needs: starts?.needs ?? [],
      ports: [firstPort, firstPort + PORT_SPAN - 1],
    };
    // Reserve the number before the first await, so two lanes started together cannot share it.
    const { tools: _tools, offLimits: _offLimits, inPlace: _inPlace, only: _only, unattendedMs: _unattendedMs, needs: _needs, ...recorded } = work;
    log.append(laneId, { type: 'lane.created', data: { ...recorded, runtime: runtime.name } });

    const lane: RunningLane = { controller: new AbortController(), asks: new Map(), questions: new Map(), inbox: new Inbox(), done: Promise.resolve() };
    this.running.set(laneId, lane);
    this.known.set(laneId, { n, worktree: work.worktree, trees: treesOf(work), signal: lane.controller.signal });
    lane.done = this.run(laneId, lane, work);
    return laneId;
  }

  /**
   * Pick a finished build or planner back up: the same session, in the same place, continuing where it stopped
   * (a server restart, a Stop, a failure). `text` is what to tell it; without it, it is told to carry on.
   * A planner that never got a session has nothing to continue: its original prompt runs again, in the same lane.
   */
  async resume(laneId: string, text?: string, again: ResumePlan = {}): Promise<void> {
    if (this.running.has(laneId)) throw new LaneError('That session is already running.');
    const { log, runtime } = this.options;
    const events = log.since(0);
    const lane = projectLine(events).lanes.find((candidate) => candidate.id === laneId);
    const created = events.find((event) => event.laneId === laneId && event.type === 'lane.created');
    if (!lane || created?.type !== 'lane.created') throw new LaneError('No such session.');
    if (lane.role !== 'build' && lane.role !== 'plan') throw new LaneError(NOT_RESUMED[lane.role]);
    const what = lane.role === 'plan' ? 'planner' : 'build';
    if (created.data.taskId !== undefined) throw new LaneError('A task of a planned build is not resumed: retry the task instead.');
    if (lane.closed) throw new LaneError(`That build was ${lane.closed}; there is nothing to resume.`);
    // A planner works in the checkout: it runs only when told again the one folder it may write.
    if (lane.role === 'plan' && again.inPlace === undefined) throw new LaneError('A planner is resumed by its spec, not on its own.');
    const fresh = lane.role === 'plan' && !lane.sessionId;
    if (!fresh && !lane.sessionId) throw new LaneError('That build never started a session, so there is nothing to resume.');
    if (!fresh && lane.runtime !== runtime.name) throw new LaneError(`That ${what} ran on ${lane.runtime}; this server is running ${runtime.name}.`);
    if (!(await exists(lane.worktree))) throw new LaneError('Its worktree is gone, so the session has nowhere to continue.');
    // The wait above let another request in.
    if (this.running.has(laneId)) throw new LaneError('That session is already running.');

    const said = text?.trim() ?? '';
    const message = said || again.carryOn || 'Carry on from where you stopped. Your session was cut off; nothing else has changed.';
    const { n, title, worktree, branch, baseRef, repo, repos, specId, model } = created.data;
    const work: Work = {
      role: lane.role,
      specId,
      // What it was started with, whatever this server's build model is now.
      model,
      n,
      title,
      prompt: fresh ? [created.data.prompt, said].filter(Boolean).join('\n\n') : message,
      worktree,
      branch,
      baseRef,
      repo,
      repos,
      needs: [],
      ports: created.data.ports ?? [PORT_BASE + n * PORT_SPAN, PORT_BASE + n * PORT_SPAN + PORT_SPAN - 1],
      resume: fresh ? undefined : lane.sessionId,
      tools: again.tools,
      inPlace: again.inPlace,
      only: again.only,
    };
    log.append(laneId, { type: 'lane.resumed', data: {} });
    if (said) log.append(laneId, { type: 'user.said', data: { text: said } });

    const running: RunningLane = { controller: new AbortController(), asks: new Map(), questions: new Map(), inbox: new Inbox(), done: Promise.resolve() };
    this.running.set(laneId, running);
    this.known.set(laneId, { n, worktree, trees: treesOf(work), signal: running.controller.signal });
    running.done = this.run(laneId, running, work);
  }

  stop(laneId: string): void {
    const lane = this.mustBeRunning(laneId);
    lane.controller.abort();
    for (const requestId of [...lane.asks.keys()]) this.settle(laneId, lane, requestId, false);
    for (const questionId of [...lane.questions.keys()]) this.settleQuestion(laneId, lane, questionId, '');
    this.collisions.abandon(laneId);
  }

  answer(laneId: string, requestId: string, allow: boolean): void {
    const lane = this.mustBeRunning(laneId);
    if (!lane.asks.has(requestId)) throw new LaneError('That question is no longer open.');
    this.settle(laneId, lane, requestId, allow);
  }

  /** Put a question to the human on a lane's behalf. Resolves with the answer, or '' if the lane stops first. */
  askHuman(laneId: string, question: { text: string; recommended?: string; options?: string[] }): Promise<string> {
    const lane = this.running.get(laneId);
    if (!lane || lane.controller.signal.aborted) return Promise.resolve('');
    const questionId = randomUUID();
    return new Promise<string>((resolve) => {
      lane.questions.set(questionId, resolve);
      this.options.log.append(laneId, { type: 'question.asked', data: { questionId, ...question } });
    });
  }

  reply(laneId: string, questionId: string, answer: string): void {
    const lane = this.mustBeRunning(laneId);
    if (!lane.questions.has(questionId)) throw new LaneError('That question is no longer open.');
    if (answer.trim() === '') throw new LaneError('Give an answer.');
    this.settleQuestion(laneId, lane, questionId, answer.trim());
  }

  /** Say something to a running session, as the human. It is folded into what the agent is doing. */
  say(laneId: string, text: string): void {
    const lane = this.mustBeRunning(laneId);
    const message = text.trim();
    if (message === '') throw new LaneError('Say something.');
    this.options.log.append(laneId, { type: 'user.said', data: { text: message } });
    lane.inbox.push(message);
  }

  /** Cut the session's current turn short. It stays open and waits for the human's next message. */
  async interrupt(laneId: string): Promise<void> {
    const lane = this.mustBeRunning(laneId);
    if (!lane.interrupt) throw new LaneError('This session cannot be interrupted right now. You can still stop it.');
    this.options.log.append(laneId, { type: 'session.interrupted', data: {} });
    await lane.interrupt();
  }

  /** Record something a lent tool reports about a running lane. */
  note(laneId: string, body: { type: 'spec.drafted'; data: { specId: string } }): void {
    if (this.running.has(laneId)) this.options.log.append(laneId, body);
  }

  /** Let a paused lane edit the file alongside the lane that holds it. */
  pair(laneId: string, collisionId: string): void {
    this.mustBeRunning(laneId);
    this.collisions.pair(laneId, collisionId);
  }

  /** Resolves when every lane has finished. For shutdown and tests. */
  async idle(): Promise<void> {
    await Promise.all([...this.running.values()].map((lane) => lane.done));
  }

  /** Resolves when this lane has ended, its end already in the log. At once when it is not running. */
  async ended(laneId: string): Promise<void> {
    await this.running.get(laneId)?.done;
  }

  /** No lane may start for this spec until `admit`. For a delete, so nothing new appears while it clears up. */
  bar(specId: string): void {
    this.barred.add(specId);
  }

  admit(specId: string): void {
    this.barred.delete(specId);
  }

  /** Stop whichever of these lanes are running or queued, and wait until each has ended (or has had long enough to). */
  async end(laneIds: string[]): Promise<void> {
    const ending: Promise<void>[] = [];
    for (const laneId of laneIds) {
      const lane = this.running.get(laneId);
      if (!lane) continue;
      ending.push(lane.done);
      this.stop(laneId);
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(ending), new Promise((resolve) => (timer = setTimeout(resolve, STOP_WAIT_MS)))]);
    clearTimeout(timer);
  }

  stopAll(): void {
    for (const laneId of [...this.running.keys()]) this.stop(laneId);
  }

  private async run(laneId: string, lane: RunningLane, work: Work): Promise<void> {
    const { log } = this.options;
    const { signal } = lane.controller;
    let result: SessionResult = { ok: false };
    let holdsSlot = this.slots.tryAcquire();
    let limit: NodeJS.Timeout | undefined;
    try {
      if (!holdsSlot) {
        log.append(laneId, { type: 'lane.queued', data: {} });
        holdsSlot = await this.slots.wait(signal);
      }
      if (holdsSlot && work.unattendedMs !== undefined) limit = setTimeout(() => this.stop(laneId), work.unattendedMs);
      if (holdsSlot && !signal.aborted) result = await this.session(laneId, lane, work);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(limit);
    }

    for (const requestId of [...lane.asks.keys()]) this.settle(laneId, lane, requestId, false);
    for (const questionId of [...lane.questions.keys()]) this.settleQuestion(laneId, lane, questionId, '');
    const outcome: LaneOutcome = signal.aborted ? 'stopped' : result.ok ? 'landed' : 'failed';
    // A landed lane's branch must hold all of its work: the next lane may build on it.
    if (outcome === 'landed' && work.role === 'build') await commitFolder(work, work.title);
    lane.inbox.close();
    this.running.delete(laneId);
    log.append(laneId, {
      type: 'lane.finished',
      data: { outcome, costUsd: result.costUsd, turns: result.turns, error: outcome === 'failed' ? result.error : undefined },
    });
    this.collisions.laneEnded(laneId, outcome === 'landed');
    if (holdsSlot) this.slots.release();
  }

  private async session(laneId: string, lane: RunningLane, work: Work): Promise<SessionResult> {
    const { log, runtime, repoRoot } = this.options;
    if (!work.inPlace && !work.resume) await layOut(this.workspace, work, work.role, work.needs);
    // A folder with a worktree per repo. A lane in the root folder itself is not one.
    const acrossRepos = work.repos !== undefined;
    const allowed = work.inPlace ? path.join(repoRoot, work.inPlace) + path.sep : null;
    const shell = this.options.askBeforeCommands || !(await sandboxAvailable()) ? undefined : acrossRepos ? await folderConfinement(work.worktree, treesOf(work), work.repo) : await confinement(repoRoot, work.inPlace);
    const only = work.only?.map((file) => path.join(repoRoot, file));
    const mayWrite = (file: string): boolean => allowed !== null && file.startsWith(allowed) && (only === undefined || only.includes(file));

    // A verifier or a branch namer changes nothing that counts: no diff to report, no files to claim, no edits allowed.
    const builds = work.role === 'build' && !work.inPlace;
    const diffs = new DiffReporter(work, (stat, paths) => {
      if (!builds) return;
      log.append(laneId, { type: 'diff.updated', data: { ...stat, paths: paths.slice(0, PATHS_MAX) } });
      this.collisions.observeDiff(laneId, paths);
    });
    this.diffs.set(laneId, diffs);
    try {
      return await runtime.run({
        cwd: cwdOf(work),
        prompt: work.prompt,
        resume: work.resume,
        model: work.model,
        instructions: instructionsFor(work),
        env: { PORT: String(work.ports[0]), FACTREE_LANE: String(work.n), FACTREE_LANE_PORTS: work.ports.join('-') },
        shell,
        human: { messages: lane.inbox, onInterrupt: (interrupt) => (lane.interrupt = interrupt) },
        signal: lane.controller.signal,
        emit: (event: RuntimeEvent) => {
          log.append(laneId, event);
          if (event.type === 'tool.finished' && EDITING_TOOLS.has(event.data.tool)) diffs.schedule();
        },
        tools: work.tools,
        offLimits: work.offLimits,
        readable: work.repo ? [work.worktree] : undefined,
        beforeEdit: async (file) => {
          const outside = builds && acrossRepos ? await outsideItsRepos(repoRoot, treesOf(work), file) : null;
          if (outside) return { proceed: false, reason: outside };
          if (builds) return this.collisions.beforeEdit(laneId, file);
          if (allowed) return mayWrite(file) ? { proceed: true } : { proceed: false, reason: `This session may only write ${writable(work)}. It never changes code.` };
          return { proceed: false, reason: work.role === 'name' ? 'A branch namer only reports how the branch is named; it changes no files.' : 'A verifier proves; it does not change the code. Report what you found instead.' };
        },
        askPermission: async (tool, summary, reason) => work.unattendedMs === undefined && this.ask(laneId, lane, tool, summary, reason),
      });
    } finally {
      await diffs.flush();
      this.diffs.delete(laneId);
    }
  }

  private ask(laneId: string, lane: RunningLane, tool: string, summary: string, reason?: string): Promise<boolean> {
    if (lane.controller.signal.aborted) return Promise.resolve(false);
    const requestId = randomUUID();
    return new Promise<boolean>((resolve) => {
      lane.asks.set(requestId, resolve);
      this.options.log.append(laneId, { type: 'permission.requested', data: { requestId, tool, summary, reason } });
    });
  }

  private settleQuestion(laneId: string, lane: RunningLane, questionId: string, answer: string): void {
    const resolve = lane.questions.get(questionId);
    if (!resolve) return;
    lane.questions.delete(questionId);
    this.options.log.append(laneId, { type: 'question.answered', data: { questionId, answer } });
    resolve(answer);
  }

  private settle(laneId: string, lane: RunningLane, requestId: string, allow: boolean): void {
    const resolve = lane.asks.get(requestId);
    if (!resolve) return;
    lane.asks.delete(requestId);
    this.options.log.append(laneId, { type: 'permission.resolved', data: { requestId, allow } });
    resolve(allow);
  }

  private mustBeRunning(laneId: string): RunningLane {
    const lane = this.running.get(laneId);
    if (!lane) throw new LaneError('That lane is not running.');
    return lane;
  }
}

/** Measures the lane's diff after edits, one measurement at a time, reporting only changes. */
class DiffReporter {
  private last = JSON.stringify({ files: 0, added: 0, removed: 0, paths: [] });
  private queued = false;
  private chain: Promise<void> = Promise.resolve();

  /** The commits to measure from, by repo, where other work has been merged in. */
  private readonly since = new Map<string, string>();

  constructor(
    private readonly lane: Folder,
    private readonly report: (stat: DiffStat, paths: string[]) => void,
  ) {}

  /** Another lane's work was merged in: count this lane's own changes in that repo from that point. */
  measureFrom(repo: string, ref: string): void {
    this.since.set(repo, ref);
  }

  schedule(): void {
    if (this.queued) return;
    this.queued = true;
    this.chain = this.chain.then(async () => {
      this.queued = false;
      try {
        const { paths, ...stat } = await measureFolder(this.lane, this.since);
        const key = JSON.stringify({ ...stat, paths });
        if (key === this.last) return;
        this.last = key;
        this.report(stat, paths);
      } catch {
        // A diff we cannot measure is not worth failing a lane over.
      }
    });
  }

  flush(): Promise<void> {
    this.schedule();
    return this.chain;
  }
}

/** Whether this machine can confine shell commands: built in on macOS, bubblewrap on Linux, nothing elsewhere. */
let sandbox: Promise<boolean> | undefined;
function sandboxAvailable(): Promise<boolean> {
  sandbox ??=
    process.platform === 'darwin'
      ? Promise.resolve(true)
      : process.platform === 'linux'
        ? promisify(execFile)('which', ['bwrap']).then(
            () => true,
            () => false,
          )
        : Promise.resolve(false);
  return sandbox;
}

const exists = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  );

function titleOf(prompt: string): string {
  const first = (prompt.split('\n', 1)[0] ?? '').trim();
  return first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX - 1).trimEnd()}…` : first;
}

const writable = (work: Work): string => (work.only ? work.only.join(' and ') : `under ${work.inPlace}/`);

const instructionsFor = (work: Work): string =>
  work.inPlace
    ? [
        'You are running inside Factree, a software factory. A human is watching your progress live but is not at this terminal.',
        `You are in the user's own checkout. Write only ${writable(work)}; never edit, create or delete anything else, and never commit, push or switch branches.`,
      ].join('\n')
    : worktreeInstructions(work);

const worktreeInstructions = (work: Work): string =>
  [
    'You are running as a background lane in Factree, a software factory. A human is watching your progress live but is not at this terminal.',
    ...(work.repos ? acrossReposInstructions(work, work.repos) : [`You are in your own git worktree on branch ${work.branch}. Stay inside it. Other lanes are working on other tasks in their own worktrees at the same time.`]),
    work.role === 'build' && work.repos && !work.repo
      ? 'Do not commit, push or switch branches: when you finish, Factree commits your work in every repo you changed.'
      : work.role === 'build'
        ? 'When the work is done and checked, commit it on this branch with a clear message. Do not push, and do not switch branches.'
        : work.role === 'name'
          ? 'You are finding how a branch is named, not building: do not edit or commit anything, do not push, and do not switch, create or rename branches.'
          : 'You are verifying, not building: do not edit, fix or commit anything, and do not switch branches.',
    ...(work.unattendedMs !== undefined ? ['Nobody is asked for permission here: anything that needs it is refused. Your time is short, so do only what you were asked and finish.'] : []),
    `If you start anything that listens on a port (a dev server, a test database), use ports ${work.ports[0]}-${work.ports[1]} only; PORT is set to ${work.ports[0]}. Stop whatever you started before you finish.`,
    'Shell commands run in a sandbox, and asking to leave it interrupts the human. Do not ask in order to list or stop processes: start servers as background tasks and stop them as tasks. A browser cannot start inside the sandbox. If you need one, start headless Chrome once, as a background task with a debugging port from your range, and drive that same one from ordinary sandboxed commands for the rest of the session.',
    'Keep a todo list for multi-step work so your progress is visible.',
  ].join('\n');

/** Where a lane of a multi-repo workspace is, and which of the repos around it are its to change. */
function acrossReposInstructions(work: Work, repos: LaneRepo[]): string[] {
  if (repos.length === 0) return ['You are in an empty folder of your own. Stay inside it.'];
  const names = repos.map((repo) => repo.name);
  const others = names.filter((name) => name !== work.repo).map((name) => `../${name}`);
  const where = work.repo
    ? [
        `You are in your own git worktree of the repo ${work.repo}, on branch ${work.branch}. Change files in this repo only.`,
        ...(others.length > 0 ? [`The other repos of the workspace are beside it, as this build has them so far: ${others.join(', ')}. Read them there; they cannot be changed, also not by a shell command.`] : []),
      ]
    : [
        `You are in a folder of your own that holds a git worktree of every repo of the workspace: ${names.join(', ')}. The folder itself is in no repo, so run git inside one of them.`,
        ...(work.role === 'build' ? [`Each is on branch ${work.branch}. Change files inside these repos only.`] : []),
      ];
  return [
    ...where,
    'The files beside the repos are copies of those in the root folder of the workspace.',
    `Stay inside ${work.worktree}. Other lanes are working on other tasks in folders of their own at the same time.`,
  ];
}
