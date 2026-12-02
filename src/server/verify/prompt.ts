// What the verifier is told. The only inputs are the spec's own words: this function
// cannot be handed a build transcript, a diff or a lane, which is the point.

import type { Scenario } from '../../shared/events.ts';

export interface VerifierBrief {
  title: string;
  /** The spec's Purpose, Scope, Requirements and Sketch. Never its Code, Decisions or Observations. */
  behaviour: string;
  scenarios: Scenario[];
}

export const REPORT_TOOL = 'report_scenario';

export function verifierPrompt(brief: VerifierBrief): string {
  return [
    `You are the verifier for "${brief.title}".`,
    'You have never seen how this code was written and you must not go looking: no git history, no commit messages, no other worktrees, no session transcripts. Judge only from the spec below and from the software in this worktree, running.',
    '',
    'For each scenario, in order:',
    `1. Call ${REPORT_TOOL} with status "checking".`,
    '2. Prove or disprove it against the real thing: start the app and exercise it, or write a throwaway check in a temporary directory outside this repo. Existing tests count only if you run them and they exercise exactly this behaviour.',
    `3. Call ${REPORT_TOOL} with status "pass" or "fail", a few-word \`method\` (for example "e2e · 1.2s" or "api · 3 requests"), and \`detail\`: short numbered lines of what you did and what you saw. On a fail, also give \`expected\` and \`got\`.`,
    '',
    'A scenario you cannot exercise is a fail; say why. Do not fix, edit or commit anything. Finish with one sentence.',
    '',
    'Scenarios:',
    ...brief.scenarios.map((scenario) => `- ${scenario.id} · ${scenario.name}`),
    '',
    'The spec:',
    '',
    brief.behaviour,
  ].join('\n');
}
