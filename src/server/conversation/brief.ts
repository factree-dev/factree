// What a spec's parent is told. Each call is a session of its own, so the brief holds all it may know: the
// spec's text, the whole conversation, where each agent stands, and what it was called for. Pure.

import { agentName, type ConversationLine } from '../../shared/conversation.ts';
import type { LaneState, LaneView, PendingQuestion } from '../../shared/lanes.ts';
import type { SpecView, TaskView } from '../../shared/specs.ts';

/** What the parent was called for. */
export type Trigger = { kind: 'message'; seq: number; text: string } | { kind: 'question'; who: string; question: PendingQuestion };

export const PARENT_INSTRUCTIONS = [
  'You are the parent agent of one spec in Factree, a software factory. The person talks to you about it; other agents write, plan, build and verify it. Nobody is at a terminal.',
  'You can do three things, each with a tool: relay_message passes a message of the person\'s to one agent, answer_question answers an agent\'s question, stop_agents stops agents. Everything you need is in your brief: you read and change no files.',
  '- Relay only what the person asked you to tell an agent, in their words. Then say in one sentence whether it arrived.',
  '- Answer an agent\'s question only when the spec\'s text or something the person said in this conversation settles it, and name that source in `from`. Never decide anything new. When nothing settles it, call no tool and write nothing: it waits for the person.',
  '- Stop agents only when the person asks.',
  '- You cannot start, retry or resume an agent, approve or change the spec, change the order tasks run in, push, or open or merge a pull request. Asked for one of these, say so. Factree never merges. A change to the spec is made with "Change spec" (C).',
  '- The verifier hears only the spec: tell it nothing, and say why when asked to.',
  '- Never say a message will be passed on later: nothing holds it for you.',
  'Reply to the person in a few short sentences of plain text. Call agents by their names (spec, plan, T3, verify).',
].join('\n');

const STATE: Record<LaneState, string> = {
  queued: 'queued',
  starting: 'starting',
  running: 'running',
  'needs-you': 'waiting on an answer',
  paused: 'paused until another agent lands',
  landed: 'finished',
  failed: 'failed',
  stopped: 'stopped',
  interrupted: 'cut off by a restart',
};

export function parentBrief(spec: SpecView, lines: ConversationLine[], agents: LaneView[], trigger: Trigger): string {
  return [
    `Parent of the spec ${spec.id} · ${spec.title}`,
    '',
    `## The spec (${spec.path})`,
    '',
    spec.text,
    '',
    '## The conversation so far',
    ...(lines.length === 0 ? ['Nothing yet.'] : lines.map(said)),
    '',
    '## Agents under this spec',
    ...standingOf(spec, agents),
    '',
    '## Now',
    ...(trigger.kind === 'message'
      ? [`The person said (message:${trigger.seq}):`, trigger.text]
      : [
          `${trigger.who} asks (questionId ${trigger.question.questionId}):`,
          trigger.question.text,
          ...(trigger.question.recommended ? [`It recommends: ${trigger.question.recommended}`] : []),
          ...(trigger.question.options?.length ? [`Other answers it offers: ${trigger.question.options.join(' | ')}`] : []),
          'Answer it only if the spec or the person\'s own words settle it.',
        ]),
  ].join('\n');
}

/** A line of the conversation. The person's carry the source an answer settled by them names. */
const said = (line: ConversationLine): string =>
  `[${new Date(line.ts).toISOString()}] ${line.who}${line.kind === 'you' ? ` (message:${line.seq})` : ''}: ${line.text.replace(/\s+/g, ' ')}`;

/** Each agent by name, the newest of each name only, and each task of the build that has none yet. */
function standingOf(spec: SpecView, agents: LaneView[]): string[] {
  const newest = new Map(agents.map((lane) => [agentName(lane), lane]));
  const waiting = (spec.build?.tasks ?? []).filter((task) => !newest.has(task.id));
  const all = [...[...newest].flatMap(([name, lane]) => agentLines(name, lane)), ...waiting.map(taskLine)];
  if (spec.pr) all.push(`Pull request #${spec.pr.number} is open: ${spec.pr.url}`);
  return all.length > 0 ? all : ['None yet.'];
}

function agentLines(name: string, lane: LaneView): string[] {
  const last = lane.feed.findLast((entry) => entry.kind === 'say');
  return [
    `- ${name} · ${STATE[lane.state]} · ${lane.log}`,
    ...(last ? [`  last said: ${last.text.replace(/\s+/g, ' ').slice(0, 300)}`] : []),
    // The verifier's questions are not the parent's to answer.
    ...(lane.role === 'verify' ? [] : lane.questions.map((question) => `  open question (questionId ${question.questionId}): ${question.text}`)),
  ];
}

const taskLine = (task: TaskView): string => `- ${task.id} · ${task.status === 'pending' ? 'not started' : task.status}${task.reason ? ` · ${task.reason}` : ''}`;
