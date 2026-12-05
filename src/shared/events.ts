// The event vocabulary. The SQLite log stores these; every view is a fold over them.
// Every event has a subject (`laneId`): a lane's id, or `spec:<id>` for events about a spec file.

/** spec: writes or edits a spec file. plan: writes its design and tasks. build: implements it, or one task of it. verify: proves a build against its spec. name: finds how a proved build's pull request branch is named. */
export type LaneRole = 'spec' | 'plan' | 'build' | 'verify' | 'name';

/** One block of `tasks.md`: a piece of the spec one agent builds. */
export interface PlanTask {
  /** T1, T2…: the task's id within its plan. */
  id: string;
  name: string;
  /** Scenario ids this task makes hold. */
  covers: string[];
  /** Files it expects to change: tasks that share one take turns. */
  touches: string[];
  /** Tasks whose work must have landed first. */
  dependsOn: string[];
  /** The one repo it changes. Absent means the only repo. */
  repo?: string;
}

/** One repo of a lane's folder, in a multi-repo workspace. */
export interface LaneRepo {
  name: string;
  /** `''` for a detached worktree: the lane has no branch in this repo. */
  branch: string;
  baseRef: string;
  /** The commit the whole build started from in this repo. */
  base?: string;
}

/** The branch that holds a build's combined work in one repo, and the commit the build started from there. */
export interface RepoWork {
  repo: string;
  branch: string;
  base: string;
}

/** `design.md`, by section: the approach in prose, and one entry per line of the other two. */
export interface PlanDesign {
  approach: string;
  patterns: string[];
  decisions: string[];
}

export interface Requirement {
  /** R1, R2…: stable, never renumbered or reused. */
  id: string;
  name: string;
  statement: string;
  source?: string;
  /** Open questions that must be answered before this can be built. */
  blockedBy: string[];
}

export interface Scenario {
  /** `R2.S1`: the requirement's id and the scenario's id within it. */
  id: string;
  name: string;
  /** The requirement's name and id. */
  requirement: string;
  requirementId: string;
  /** The WHEN/THEN lines, as written. */
  steps: string[];
}

export interface OpenQuestion {
  id: string;
  text: string;
  blocks: string[];
}

/** One line of a spec's flow: a step between two screens or states, and the scenarios that prove it. */
export interface FlowStep {
  from: string;
  to: string;
  action: string;
  scenarios: string[];
}

export interface SpecProblem {
  level: 'error' | 'warning';
  message: string;
  /** The requirement, scenario or question it is about, when it is about one. */
  at?: string;
  /** What kind of finding, for counting: a vague word, a flow step nothing proves, or anything else. */
  kind?: 'vague' | 'gap';
}

/** Bumped when `spec.loaded` gains fields or specs move to another folder, so specs in older logs are read again. */
export const SPEC_FORMAT = 4;

export const specSubject = (specId: string): string => `spec:${specId}`;

export type LaneOutcome = 'landed' | 'failed' | 'stopped' | 'interrupted';

export type CollisionEnd = 'paired' | 'landed' | 'released';

export interface DiffStat {
  files: number;
  added: number;
  removed: number;
}

/** What a runtime adapter (Claude Code, later Codex…) may report about its session. */
export type RuntimeEvent =
  | { type: 'session.started'; data: { sessionId: string; model: string; credential?: string } }
  /** `input` is what the tool was asked to do, readable and cut to size: the command, the edit, the file written. */
  | { type: 'tool.started'; data: { toolUseId: string; tool: string; summary: string; input?: string } }
  /** `output` is what came back, cut to size. */
  | { type: 'tool.finished'; data: { toolUseId: string; tool: string; ok: boolean; error?: string; output?: string } }
  /** The agent's reasoning between actions, when the model shares it. */
  | { type: 'agent.thought'; data: { text: string } }
  | { type: 'agent.said'; data: { text: string } }
  /** The agent is generating (thinking, or writing a long file) and has produced this many characters so far. A heartbeat, not a record. */
  | { type: 'agent.progress'; data: { chars: number } }
  | { type: 'plan.updated'; data: { done: number; total: number; active?: string } };

/** What the factory itself records around a session. */
export type FactoryOnlyEvent =
  | {
      type: 'lane.created';
      data: {
        n: number;
        title: string;
        prompt: string;
        worktree: string;
        branch: string;
        baseRef: string;
        runtime: string;
        /** First and last port reserved for this lane, so parallel lanes never share one. */
        ports?: [number, number];
        /** Absent means an ordinary build lane. A verify lane proves a spec against `verifies`' work. */
        role?: LaneRole;
        specId?: string;
        verifies?: string;
        /** For a build lane that builds one task of a plan: the task, and which build of the spec it belongs to. */
        taskId?: string;
        buildNo?: number;
        /** In a multi-repo workspace only: the one repo a task lane may change, and every repo of the lane's folder. */
        repo?: string;
        repos?: LaneRepo[];
        /** The model asked for; absent means the person's Claude Code default. The one that ran is in `session.started`. */
        model?: string;
        /** The person's own words that started this agent, when it was started by saying something. */
        said?: string;
      };
    }
  /**
   * A planner finished and its plan was read from `design.md` and `tasks.md`. Subject: `spec:<id>`.
   * `problem` is why build agents may not start from it; null means the plan is ready.
   */
  | { type: 'spec.planned'; data: { laneId: string; behaviourHash: string; design: PlanDesign; tasks: PlanTask[]; problem: string | null } }
  /** A build of the spec's current plan began: every task of the plan is now waiting or running. Subject: `spec:<id>`. */
  | { type: 'build.started'; data: { buildNo: number } }
  /** A landed task's work is now part of its build: this lane's branch holds every task combined so far. */
  | {
      type: 'task.combined';
      data: {
        taskId: string;
        /** Every repo the build has combined work in so far, this task's included. Absent: this lane's branch, in the only repo. */
        work?: RepoWork[];
      };
    }
  /** A landed task's work conflicts with a task already in the build; it was left out. */
  | { type: 'task.rejected'; data: { taskId: string; withTaskId: string } }
  /** A task whose turn came and that could not get an agent, and why. Subject: `spec:<id>`. */
  | { type: 'task.failed'; data: { taskId: string; buildNo: number; reason: string } }
  /** A spec file appeared or changed on disk. Subject: `spec:<id>`. */
  | {
      type: 'spec.loaded';
      data: {
        specId: string;
        title: string;
        path: string;
        hash: string;
        format?: number;
        /** The whole file, for the builder. */
        text: string;
        /** The Purpose and Scope sections, as written. */
        purpose?: string;
        scope?: string;
        /** Purpose, Scope, Requirements and Sketch only, for the verifier; and a hash of it, which approval is tied to. */
        behaviour: string;
        behaviourHash: string;
        requirements: Requirement[];
        scenarios: Scenario[];
        questions: OpenQuestion[];
        flow: FlowStep[];
        problems: SpecProblem[];
        /** Why it cannot be approved yet, if it cannot. */
        blocker: string | null;
      };
    }
  /**
   * A person deleted the spec, with every agent run it had. Subject: `spec:<id>`. From here the id is free:
   * a `spec.loaded` for it afterwards is a new spec.
   */
  | { type: 'spec.deleted'; data: { specId: string } }
  /**
   * This commit is about to be pushed to this branch of `origin` for the spec. Written before the push, so that a
   * push whose pull request never opened is still known as Factree's own. Subject: `spec:<id>`.
   * Here and in the next two events, no `repo` means the only repo.
   */
  | { type: 'branch.pushing'; data: { laneId: string; branch: string; commit: string; repo?: string } }
  /** Every scenario was proved, so the build was pushed and a pull request opened (or the open one updated). Subject: `spec:<id>`. */
  | { type: 'pr.opened'; data: { laneId: string; number: number; url: string; branch: string; base: string; updated: boolean; repo?: string } }
  /**
   * A proved build for which a pull request could not be opened, and why. With `repo`, the one in that repo alone;
   * without it, none was opened. Subject: `spec:<id>`.
   */
  | { type: 'pr.skipped'; data: { reason: string; repo?: string } }
  /** A person agreed this is what to build. Holds for this behaviour only: change it and the spec is a draft again. */
  | { type: 'spec.approved'; data: { behaviourHash: string; by: string } }
  /** The verifier has started on a scenario. */
  | { type: 'scenario.checking'; data: { scenarioId: string } }
  /** The verifier's ruling on one scenario, with what it did to reach it. */
  | { type: 'scenario.verdict'; data: { scenarioId: string; verdict: 'pass' | 'fail'; method: string; detail: string; expected?: string; got?: string } }
  /** The human typed a message into the running session. `via` says the spec's parent passed it on. */
  | { type: 'user.said'; data: { text: string; via?: 'parent' } }
  /** The person said something to the spec's parent. This and the next five events have the subject `spec:<id>`. */
  | { type: 'conversation.said'; data: { text: string } }
  /** The parent replied. */
  | { type: 'parent.said'; data: { text: string } }
  /** The parent passed a message to the agent named `to`. `reason` says why it did not arrive. */
  | { type: 'parent.relayed'; data: { to: string; text: string; delivered: boolean; reason?: string } }
  /** The parent answered an agent's question. `from` is what settles it: a requirement id (`R2`), or `message:<seq>` of a `conversation.said`. */
  | { type: 'parent.answered'; data: { to: string; laneId: string; questionId: string; answer: string; from: string } }
  /** The parent is looking at an agent's question: it does not wait on the person until `parent.answered` or `parent.ran`. */
  | { type: 'parent.considering'; data: { laneId: string; questionId: string } }
  /** The parent stopped an agent, by name, or `all` of them, because the person asked. */
  | { type: 'parent.stopped'; data: { who: string } }
  /** One model call of the parent ended: what it cost, or why it failed. Ends any open consideration of the spec. */
  | { type: 'parent.ran'; data: { costUsd?: number; error?: string } }
  /** The human cut the current turn short; the session now waits for their next message. */
  | { type: 'session.interrupted'; data: Record<string, never> }
  /** The session asks the human something only they can decide; it waits for the answer. */
  | { type: 'question.asked'; data: { questionId: string; text: string; recommended?: string; options?: string[] } }
  /** An empty answer means the question was withdrawn (the lane stopped). */
  | { type: 'question.answered'; data: { questionId: string; answer: string } }
  /** A spec lane finished writing or editing this spec. */
  | { type: 'spec.drafted'; data: { specId: string } }
  /** The lane's branch was merged into the user's branch, on their say-so. */
  | { type: 'lane.merged'; data: { into: string } }
  /** The lane's worktree and branch were removed, on the user's say-so. */
  | { type: 'lane.discarded'; data: Record<string, never> }
  /** A finished lane's session was picked up again where it left off. */
  | { type: 'lane.resumed'; data: Record<string, never> }
  /** Every running slot is taken; the lane waits its turn. */
  | { type: 'lane.queued'; data: Record<string, never> }
  /**
   * Two live lanes want the same file. `held` means this lane is paused before its edit
   * until the other lands; otherwise both have already changed it and this is a warning.
   */
  | { type: 'collision.detected'; data: { collisionId: string; file: string; withLaneId: string; held: boolean } }
  /** paired: the human let both edit. landed: the other lane landed (merged = its work is now in this worktree). released: the other lane ended without landing. */
  | { type: 'collision.resolved'; data: { collisionId: string; how: CollisionEnd; merged?: boolean } }
  | { type: 'diff.updated'; data: DiffStat & { paths?: string[] } }
  /** `reason` says why this one needs a person, when the runtime knows. */
  | { type: 'permission.requested'; data: { requestId: string; tool: string; summary: string; reason?: string } }
  | { type: 'permission.resolved'; data: { requestId: string; allow: boolean } }
  | { type: 'lane.finished'; data: { outcome: LaneOutcome; costUsd?: number; turns?: number; error?: string } };

export type EventBody = RuntimeEvent | FactoryOnlyEvent;

export type FactoryEvent = EventBody & {
  /** Position in the log; strictly increasing. */
  seq: number;
  /** Epoch milliseconds, server clock. */
  ts: number;
  laneId: string;
};
