// Claude Code adapter: one ordinary Claude Code session per lane, via the Agent SDK.
// Hooks report tool activity; the message stream supplies the session id, prose and result.

import path from 'node:path';
import { createSdkMcpServer, query, tool, type HookCallback, type Options, type PermissionMode, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { describeTool, toolInput, toolOutput } from './describe-tool.ts';
import { trespass } from './off-limits.ts';
import { PlanTracker } from './plan-tracker.ts';
import { readsWithin } from './readable.ts';
import type { Runtime, SessionRequest, SessionResult, SessionTool } from './runtime.ts';
import { sessionEnv } from './session-env.ts';
import { readsSessionTemp, SESSION_TEMP } from './session-temp.ts';

/** Enough git to commit its own work in its own worktree without stopping to ask. */
const ALWAYS_ALLOWED = ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git add:*)', 'Bash(git commit:*)'];

const SAID_MAX = 8000;
const ERROR_MAX = 600;
/** After a turn ends, how long to wait for a message the human may have sent at that very moment. */
const GRACE_MS = 400;
/** How often, at most, to report progress while the model is generating. */
const PROGRESS_EVERY_MS = 4000;
const TOOL_SERVER = 'factree';

/** The factory's own tools, served to the session in-process. */
function lentTools(tools: SessionTool[]) {
  return createSdkMcpServer({
    name: TOOL_SERVER,
    tools: tools.map((lent) => {
      const shape: Record<string, z.ZodType> = {};
      for (const [name, field] of Object.entries(lent.fields)) {
        const base = field.oneOf ? z.enum(field.oneOf as [string, ...string[]]) : z.string();
        shape[name] = (field.optional ? base.optional() : base).describe(field.description);
      }
      return tool(lent.name, lent.description, shape, async (input) => ({
        content: [{ type: 'text' as const, text: await lent.handle(input as Record<string, string | undefined>) }],
      }));
    }),
  });
}

/** Tools that change one named file, and the input field that names it. */
const FILE_TOOLS: Record<string, string> = { Edit: 'file_path', MultiEdit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' };

/** A held edit waits on another lane, which can take a while. */
const HOOK_TIMEOUT_S = 24 * 60 * 60;

/** Which account pays for the session, in words. 'none' means the Claude Code login. */
const credentialOf = (source: string): string => (source === 'none' ? 'Claude login' : source);

export class ClaudeRuntime implements Runtime {
  readonly name = 'claude-code';

  constructor(
    private readonly permissionMode: PermissionMode = 'acceptEdits',
    /** Bill the API key exported in the shell instead of the Claude Code login. */
    private readonly useApiKey = false,
    /** The Factree plugin, loaded into every lane so it knows the spec format it is building or proving. */
    private readonly pluginDir?: string,
  ) {}

  async run(request: SessionRequest): Promise<SessionResult> {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (request.signal.aborted) abort();
    request.signal.addEventListener('abort', abort, { once: true });

    let result: SessionResult | undefined;
    let generated = 0;
    let reportedAt = Date.now();
    try {
      // With a human channel the session takes its input as a stream, so more can be said while it runs.
      // It then ends when we end the stream, not after the first result: see `settle` below.
      const turns = request.human ? new Turns(request.prompt, request.human.messages) : null;
      const session = query({ prompt: turns ? turns.input() : request.prompt, options: this.options(request, abortController) });
      let interrupted = false;
      request.human?.onInterrupt(async () => {
        interrupted = true;
        await session.interrupt();
      });
      for await (const message of session) {
        if (message.type === 'stream_event') {
          // Between tool calls the session is otherwise silent, sometimes for minutes while it writes
          // a long file. Count what it has generated and say so now and then.
          if (message.parent_tool_use_id !== null) continue;
          const event = message.event;
          if (event.type === 'message_start') generated = 0;
          else if (event.type === 'content_block_delta') {
            const delta = event.delta as { text?: string; partial_json?: string; thinking?: string };
            generated += (delta.text ?? delta.partial_json ?? delta.thinking ?? '').length;
            if (generated > 0 && Date.now() - reportedAt >= PROGRESS_EVERY_MS) {
              reportedAt = Date.now();
              request.emit({ type: 'agent.progress', data: { chars: generated } });
            }
          }
        } else if (message.type === 'system' && message.subtype === 'init') {
          request.emit({
            type: 'session.started',
            data: { sessionId: message.session_id, model: message.model, credential: credentialOf(message.apiKeySource) },
          });
        } else if (message.type === 'assistant' && message.parent_tool_use_id === null) {
          for (const block of message.message.content) {
            if (block.type === 'text' && block.text.trim()) request.emit({ type: 'agent.said', data: { text: block.text.trim().slice(0, SAID_MAX) } });
            else if (block.type === 'thinking' && block.thinking.trim()) request.emit({ type: 'agent.thought', data: { text: block.thinking.trim().slice(0, SAID_MAX) } });
          }
        } else if (message.type === 'result') {
          result = {
            ok: message.subtype === 'success' && !message.is_error,
            costUsd: message.total_cost_usd,
            turns: message.num_turns,
            error: message.subtype === 'success' ? (message.is_error ? message.result : undefined) : message.errors.join('; ') || message.subtype,
          };
          if (!turns) continue;
          if (interrupted) {
            // The human cut this turn short. Stay open: their next message starts the next turn.
            interrupted = false;
            turns.expectMore();
          } else if ((message.queued_turn_count ?? 0) === 0) {
            turns.endSoon(GRACE_MS);
          }
        }
      }
    } catch (error) {
      if (!request.signal.aborted) return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      request.signal.removeEventListener('abort', abort);
    }
    return result ?? { ok: false, error: 'the session ended without a result' };
  }

  /** What the SDK is given for one session. Not private, so a test can read it without a model call. */
  options(request: SessionRequest, abortController: AbortController): Options {
    const plan = new PlanTracker();
    const lent = request.tools ?? [];

    const before: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const progress = plan.observe(input.tool_name, input.tool_input);
      if (progress) request.emit({ type: 'plan.updated', data: progress });

      const refused = trespass(input.tool_input, request.cwd, request.offLimits ?? []);
      if (refused) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refused } };

      const file = (input.tool_input as Record<string, unknown> | null)?.[FILE_TOOLS[input.tool_name] ?? ''];
      if (typeof file === 'string') {
        const verdict = await request.beforeEdit(path.resolve(request.cwd, file));
        if (!verdict.proceed) {
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.reason } };
        }
      }
      request.emit({
        type: 'tool.started',
        data: {
          toolUseId: input.tool_use_id,
          tool: input.tool_name,
          summary: describeTool(input.tool_name, input.tool_input, request.cwd),
          input: toolInput(input.tool_name, input.tool_input, request.cwd),
        },
      });
      return {};
    };
    const after: HookCallback = async (input) => {
      if (input.hook_event_name === 'PostToolUse') {
        request.emit({ type: 'tool.finished', data: { toolUseId: input.tool_use_id, tool: input.tool_name, ok: true, output: toolOutput(input.tool_response) } });
      } else if (input.hook_event_name === 'PostToolUseFailure') {
        request.emit({
          type: 'tool.finished',
          data: { toolUseId: input.tool_use_id, tool: input.tool_name, ok: false, error: input.error.slice(0, ERROR_MAX) },
        });
      }
      return {};
    };

    return {
      cwd: request.cwd,
      resume: request.resume,
      model: request.model,
      includePartialMessages: true,
      env: { ...sessionEnv(process.env, this.useApiKey), ...request.env },
      abortController,
      permissionMode: this.permissionMode,
      allowDangerouslySkipPermissions: this.permissionMode === 'bypassPermissions',
      // With the lent tools alone, no built-in tool exists and no server of the person's is connected.
      tools: request.toolsOnly ? [] : undefined,
      strictMcpConfig: request.toolsOnly,
      allowedTools: [...(request.toolsOnly ? [] : ALWAYS_ALLOWED), ...lent.map((entry) => `mcp__${TOOL_SERVER}__${entry.name}`)],
      // The operating system's sandbox holds shell commands to the session's own directory, so they need no
      // asking. Local ports stay open: builds and verifiers start the software they are working on.
      sandbox: request.shell
        ? {
            enabled: true,
            // Never run unconfined by accident: commands are allowed unasked only because the sandbox holds them.
            failIfUnavailable: true,
            autoAllowBashIfSandboxed: true,
            // Test runners and the like talk to themselves over a socket in the temp folder; nowhere else.
            network: { allowLocalBinding: true, allowUnixSockets: SESSION_TEMP },
            filesystem: { allowWrite: request.shell.writable, denyWrite: request.shell.protected, denyRead: request.offLimits ?? [] },
          }
        : undefined,
      plugins: this.pluginDir ? [{ type: 'local', path: this.pluginDir }] : undefined,
      mcpServers: lent.length > 0 ? { [TOOL_SERVER]: lentTools(lent) } : undefined,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: request.instructions },
      hooks: {
        PreToolUse: [{ hooks: [before], timeout: HOOK_TIMEOUT_S }],
        PostToolUse: [{ hooks: [after] }],
        PostToolUseFailure: [{ hooks: [after] }],
      },
      canUseTool: async (tool, input, { title, decisionReason, blockedPath }) => {
        // A confined shell needs no asking: the command still runs inside the sandbox. Claude Code asks anyway
        // about some harmless shapes (a ${VAR} it cannot check ahead of time), so answer those here. A command
        // that wants out of the sandbox is still put to the human.
        if (request.shell && tool === 'Bash' && input.dangerouslyDisableSandbox !== true) return { behavior: 'allow', updatedInput: input };
        if (request.shell && (await readsSessionTemp(tool, input))) return { behavior: 'allow', updatedInput: input };
        if (request.readable && (await readsWithin(tool, input, request.cwd, request.readable))) return { behavior: 'allow', updatedInput: input };
        const flags = ['run_in_background', 'dangerouslyDisableSandbox'].filter((flag) => input[flag] === true).join(', ');
        const reason = [decisionReason, blockedPath && `path: ${blockedPath}`, flags].filter(Boolean).join(' · ') || undefined;
        const allow = await request.askPermission(tool, title ?? describeTool(tool, input, request.cwd), reason);
        return allow
          ? { behavior: 'allow', updatedInput: input }
          : { behavior: 'deny', message: 'The human at the factory declined this. Find another way or stop and explain.' };
      },
    };
  }
}

/**
 * The session's input when a human can join in: the opening prompt, then whatever they type.
 * The stream stays open until `endSoon` fires with nothing new said, which is what ends the session.
 */
class Turns {
  private stop: (() => void) | null = null;
  private readonly stopped = new Promise<void>((resolve) => (this.stop = resolve));
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prompt: string,
    private readonly messages: AsyncIterable<string>,
  ) {}

  async *input(): AsyncGenerator<SDKUserMessage> {
    yield userMessage(this.prompt);
    const iterator = this.messages[Symbol.asyncIterator]();
    for (;;) {
      const next = await Promise.race([iterator.next(), this.stopped.then(() => null)]);
      if (next === null || next.done) return;
      this.expectMore(); // something was said: the turn it starts must run before the session may end
      yield userMessage(next.value);
    }
  }

  /** Cancel a pending end. */
  expectMore(): void {
    clearTimeout(this.timer);
  }

  /** End the session unless the human says something first. */
  endSoon(graceMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.stop?.(), graceMs);
  }
}

const userMessage = (text: string): SDKUserMessage => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }) as SDKUserMessage;
