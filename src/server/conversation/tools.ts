// The three things a spec's parent can do: relay a message, answer a question, stop agents. What it may never
// do is refused here, in code, whatever a model chooses.

import { agentName, projectConversations } from '../../shared/conversation.ts';
import { specSubject } from '../../shared/events.ts';
import { isLive, lanesOfSpec, projectLine, type LaneView } from '../../shared/lanes.ts';
import { projectSpecs } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import type { LaneService } from '../lanes/service.ts';
import type { SessionTool } from '../runtime/runtime.ts';

export const RELAY_TOOL = 'relay_message';
export const ANSWER_TOOL = 'answer_question';
export const STOP_TOOL = 'stop_agents';

const VERIFIER_REFUSAL = 'Refused: the verifier hears only the spec, so that its verdicts owe nothing to anyone who watched the build.';
const OVER = 'This call is over: nothing was done.';

export interface ParentContext {
  specId: string;
  log: EventLog;
  lanes: LaneService;
  /** Aborted when the call is over: the spec was deleted, or Factree is stopping. */
  signal: AbortSignal;
  /** Resolves when the factory has started whatever an ended agent made room for. */
  settled(): Promise<void>;
}

export function parentTools(context: ParentContext): SessionTool[] {
  const { specId, log, lanes, signal } = context;
  const agents = (): LaneView[] => lanesOfSpec(projectLine(log.since(0)).lanes, specId);

  const relay = async (to: string, text: string): Promise<string> => {
    const name = nameOf(to);
    const named = agents().filter((lane) => agentName(lane) === name);
    if (name === 'verify' || named.some((lane) => lane.role === 'verify')) return VERIFIER_REFUSAL;
    const lane = named.findLast(isLive) ?? named.at(-1);
    const planned = projectSpecs(log.since(0)).specs.find((spec) => spec.id === specId)?.build?.tasks.some((task) => task.id === name);
    const outcome = lane ? await lanes.relay(lane.id, text) : { delivered: false, reason: planned ? `${name} has not started` : `there is no agent named ${name}` };
    log.append(specSubject(specId), { type: 'parent.relayed', data: { to: name, text, ...outcome } });
    return outcome.delivered ? `Delivered to ${name}.` : `Not delivered: ${outcome.reason}.`;
  };

  const answer = (questionId: string, words: string, from: string): string => {
    const lane = agents().find((candidate) => candidate.questions.some((open) => open.questionId === questionId));
    if (!lane) return 'No agent of this spec has that question open.';
    if (lane.role === 'verify') return VERIFIER_REFUSAL;
    const source = sourceOf(from);
    if (!source) return `Refused: \`from\` must be what settles it, a requirement of this spec (such as R1) or a message of the person's in this conversation (message:<number>). "${from}" is neither. Leave the question to the person.`;
    const to = agentName(lane);
    lanes.reply(lane.id, questionId, words);
    log.append(specSubject(specId), { type: 'parent.answered', data: { to, laneId: lane.id, questionId, answer: words, from: source } });
    return `Answered ${to}.`;
  };

  /** `from` as it is logged, or nothing when this spec holds no such requirement or message. */
  const sourceOf = (from: string): string | undefined => {
    const events = log.since(0);
    const requirement = from.trim().toUpperCase();
    if (projectSpecs(events).specs.find((spec) => spec.id === specId)?.requirements.some((known) => known.id === requirement)) return requirement;
    const seq = /^message:(\d+)$/.exec(from.trim())?.[1];
    const lines = projectConversations(events).bySpec[specId] ?? [];
    return seq !== undefined && lines.some((line) => line.kind === 'you' && line.seq === Number(seq)) ? `message:${seq}` : undefined;
  };

  const stop = async (who: string): Promise<string> => {
    const name = /^(all|every(one|thing| agent)?)$/i.test(who.trim()) ? 'all' : nameOf(who);
    const running = () => agents().filter((lane) => isLive(lane) && (name === 'all' || agentName(lane) === name));
    let found = running();
    if (found.length === 0) return name === 'all' ? 'No agent of this spec is running.' : `${name} is not running.`;
    log.append(specSubject(specId), { type: 'parent.stopped', data: { who: name } });
    // Stopping a task can make room for one that waited for its files: when all are to stop, that one too.
    while (found.length > 0) {
      await lanes.end(found.map((lane) => lane.id));
      if (name !== 'all') break;
      await context.settled();
      const ended = new Set(found.map((lane) => lane.id));
      found = running().filter((lane) => !ended.has(lane.id));
    }
    return name === 'all' ? 'Stopped every agent.' : `Stopped ${name}.`;
  };

  return [
    {
      name: RELAY_TOOL,
      description: 'Pass a message of the person\'s on to one running agent of this spec. Says whether it arrived, and why not.',
      fields: { to: { description: 'The agent\'s name: spec, plan, or a task such as T3.' }, text: { description: 'The message, in the person\'s words.' } },
      handle: async ({ to, text }) => (signal.aborted ? OVER : to?.trim() && text?.trim() ? relay(to, text.trim()) : 'Give the agent and the message.'),
    },
    {
      name: ANSWER_TOOL,
      description: 'Answer an agent\'s open question, only when the spec or the person\'s own words already settle it.',
      fields: {
        questionId: { description: 'The question\'s id, from your brief.' },
        answer: { description: 'The answer, as the agent should act on it.' },
        from: { description: 'What settles it: a requirement id (R2), or message:<number> of a message of the person\'s.' },
      },
      handle: async ({ questionId, answer: words, from }) => (signal.aborted ? OVER : questionId && words?.trim() && from ? answer(questionId, words.trim(), from) : 'Give the question, the answer and what settles it.'),
    },
    {
      name: STOP_TOOL,
      description: 'Stop one agent of this spec, or all of them, because the person asked.',
      fields: { who: { description: 'The agent\'s name (spec, plan, T3, verify), or all.' } },
      handle: async ({ who }) => (signal.aborted ? OVER : who?.trim() ? stop(who) : 'Say which agent, or all.'),
    },
  ];
}

const ROLE_WORDS: Record<string, string> = { verifier: 'verify', verification: 'verify', planner: 'plan', 'spec writer': 'spec', writer: 'spec', builder: 'build' };

/** An agent's name as the conversation writes it, from however it was typed: `t3`, `the verifier`. */
function nameOf(who: string): string {
  const word = who.trim().replace(/^the\s+/i, '').toLowerCase();
  return /^t\d+$/.test(word) ? word.toUpperCase() : (ROLE_WORDS[word] ?? word);
}
