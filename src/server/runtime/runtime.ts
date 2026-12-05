// The thin seam between the factory and whatever runs a coding session.
// "Start a session in this directory with this prompt, stream events." Nothing more,
// so another agent can plug in later.

import type { RuntimeEvent } from '../../shared/events.ts';

/** Whether an edit may go ahead. A refusal's reason is told to the agent, which should act on it. */
export type EditVerdict = { proceed: true } | { proceed: false; reason: string };

/** A tool the factory lends the session, e.g. for a verifier to report its rulings. */
export interface SessionTool {
  name: string;
  description: string;
  /** Text inputs. `oneOf` restricts the value; `optional` fields may be left out. */
  fields: Record<string, { description: string; oneOf?: string[]; optional?: boolean }>;
  /** Returns what the agent is told back. */
  handle(input: Record<string, string | undefined>): Promise<string>;
}

/**
 * A confined shell: commands run without asking, but can write only inside the session's
 * directory and `writable`, never inside `protected`, and cannot read `offLimits`. A command that
 * needs more than that is put to the human as before.
 */
export interface ConfinedShell {
  writable: string[];
  protected: string[];
}

/** The human's line into a running session. */
export interface HumanChannel {
  /** What the human types, in order. Ends when the factory considers the session over. */
  messages: AsyncIterable<string>;
  /**
   * The runtime hands over a way to cut the current turn short. After it is used the session
   * must stay open and wait for the human's next message instead of finishing.
   */
  onInterrupt(interrupt: () => Promise<void>): void;
}

export interface SessionRequest {
  cwd: string;
  prompt: string;
  /** Extra standing instructions from the factory (branch, commit etiquette). */
  instructions: string;
  /** Extra environment for the session (the lane's ports). */
  env: Record<string, string>;
  /** Continue this earlier session (its id) instead of starting a new one. `prompt` is then the next thing said to it. */
  resume?: string;
  /** The model to run on. Without it, the runtime's own default. */
  model?: string;
  /** Extra tools for this session. */
  tools?: SessionTool[];
  /** Absolute paths the session must not read or search (other sessions' transcripts, other worktrees). */
  offLimits?: string[];
  /** Absolute folders beside `cwd` that the session may read and search without asking. It may not write there. */
  readable?: string[];
  /** The session has only the tools lent here: no shell, no files, nothing of the person's own configuration to act with. */
  toolsOnly?: boolean;
  /** Run shell commands confined and unasked. Without it, every command that is not plainly read-only asks first. */
  shell?: ConfinedShell;
  /** Lets the human talk to the session while it runs. Without it the session is one prompt, one result. */
  human?: HumanChannel;
  /** Aborted when the human stops the lane. */
  signal: AbortSignal;
  emit(event: RuntimeEvent): void;
  /**
   * Call before changing a file (absolute path) and honour the verdict. The factory may hold
   * the call for a long time: that is how a lane waits for another lane to land.
   */
  beforeEdit(file: string): Promise<EditVerdict>;
  /** Ask the human. Resolves false when denied or when the lane is stopped. */
  askPermission(tool: string, summary: string, reason?: string): Promise<boolean>;
}

export interface SessionResult {
  ok: boolean;
  costUsd?: number;
  turns?: number;
  error?: string;
}

export interface Runtime {
  readonly name: string;
  run(request: SessionRequest): Promise<SessionResult>;
}
