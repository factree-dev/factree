// Spec from a sentence: starts a session that runs the factree:spec skill in the user's
// checkout, writing only under .factree/specs/. It asks its questions on the page, through a lent tool.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SPECS_DIR, specFile } from '../../shared/home.ts';
import { projectSpecs } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { LaneError } from '../lanes/errors.ts';
import type { LaneService } from '../lanes/service.ts';
import type { SessionTool } from '../runtime/runtime.ts';
import { parseSpec } from './parse.ts';
import { approvalBlocker, validateSpec } from './validate.ts';

export const ASK_TOOL = 'ask_user';
export const CHECK_TOOL = 'check_spec';
export const DONE_TOOL = 'report_spec';
/** The handoff's rule: a spec costs the human three questions at most. */
const MAX_QUESTIONS = 3;
const ID = /^[a-z0-9][a-z0-9-]*$/;

export class SpecWriter {
  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    private readonly repoRoot: string,
  ) {}

  /** Write a new spec from `request`, or change the spec `specId` as `request` says. Returns the lane's id. */
  async write(request: string, specId?: string): Promise<string> {
    const wanted = request.trim();
    if (wanted === '') throw new LaneError('Say what you want built.');
    const existing = specId === undefined ? undefined : projectSpecs(this.log.since(0)).specs.find((spec) => spec.id === specId);
    if (specId !== undefined && !existing) throw new LaneError('No such spec.');

    let laneId = '';
    let asked = 0;
    const tools: SessionTool[] = [
      {
        name: ASK_TOOL,
        description: `Ask the person one question only they can decide. They answer on the Factree page and you get their answer back. At most ${MAX_QUESTIONS} questions in total.`,
        fields: {
          question: { description: 'The question, in one sentence.' },
          recommended: { description: 'The answer you recommend.' },
          options: { description: 'Other reasonable answers, separated by " | ".', optional: true },
        },
        handle: async ({ question, recommended, options }) => {
          if (!question) return 'Give the question.';
          if (asked >= MAX_QUESTIONS) return `You have asked ${MAX_QUESTIONS} questions already. Decide this yourself and list it as your call, or record it as an open question with an owner.`;
          asked += 1;
          const answer = await this.lanes.askHuman(laneId, { text: question, recommended, options: options?.split('|').map((option) => option.trim()).filter(Boolean) });
          return answer === '' ? 'No answer: the run was stopped.' : `The person answered: ${answer}`;
        },
      },
      {
        name: CHECK_TOOL,
        description: 'Validate a spec file you have written. Returns every error and warning, and whether anything holds it back. Use it in place of `npx factree check`.',
        fields: { id: { description: `The capability id: the folder name under ${SPECS_DIR}/.` } },
        handle: async ({ id }) => this.check(id ?? ''),
      },
      {
        name: DONE_TOOL,
        description: 'Say which spec you wrote or changed, once it is written and checked. Call this last.',
        fields: { id: { description: `The capability id: the folder name under ${SPECS_DIR}/.` } },
        handle: async ({ id }) => {
          if (!id || !ID.test(id)) return `Give the capability id: the kebab-case folder name under ${SPECS_DIR}/.`;
          if ((await this.read(id)) === null) return `There is no ${specFile(id)}. Write it first.`;
          this.lanes.note(laneId, { type: 'spec.drafted', data: { specId: id } });
          return `Noted. If nothing in ${specFile(id)} is open it is approved and planned by itself when you finish; if a requirement is blocked by an open question, it waits for the person. Stop here.`;
        },
      },
    ];

    const prompt = [
      existing ? `Change the spec "${existing.id}" (${existing.path}): ${wanted}` : `Write a spec for: ${wanted}`,
      '',
      'Use the factree:spec skill and follow it, with these differences, because you are running inside Factree and nobody is at a terminal:',
      `- Put your decision brief to the person through the ${ASK_TOOL} tool, one call per decision, each with your recommended answer. Ask only what the skill says to ask, ${MAX_QUESTIONS} questions at most. Everything else is your call.`,
      `- Validate with the ${CHECK_TOOL} tool instead of \`npx factree check\`.`,
      `- When the spec is written and checked, call ${DONE_TOOL} with its id, then give your short report and stop.`,
      '- Never approve the spec and never run `factree approve`. Factree approves it by itself when you finish, if it has no validation error and no requirement blocked by an open question; otherwise it waits for the person. So put under Open questions, with `Blocked by:` on the requirement, only what truly cannot be built without their answer.',
    ].join('\n');

    laneId = await this.lanes.start(prompt, {
      role: 'spec',
      title: existing ? `Change ${existing.id}: ${wanted}` : wanted,
      specId: existing?.id,
      said: wanted,
      inPlace: SPECS_DIR,
      tools,
    });
    return laneId;
  }

  private async check(id: string): Promise<string> {
    if (!ID.test(id)) return `Give the capability id: the kebab-case folder name under ${SPECS_DIR}/.`;
    const text = await this.read(id);
    if (text === null) return `There is no ${specFile(id)}.`;
    const parsed = parseSpec(text);
    const problems = validateSpec(parsed, id);
    const blocker = approvalBlocker(parsed, problems);
    return [
      `${id}: ${parsed.requirements.length} requirements, ${parsed.scenarios.length} scenarios. ${blocker ? `Not ready: ${blocker}` : 'Nothing holds it back.'}`,
      ...problems.map((problem) => `${problem.level === 'error' ? 'ERROR' : 'WARNING'} ${problem.message}`),
    ].join('\n');
  }

  private read(id: string): Promise<string | null> {
    return readFile(path.join(this.repoRoot, specFile(id)), 'utf8').catch(() => null);
  }
}
