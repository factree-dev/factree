// Plan: a session that reads the code and writes `design.md` and `tasks.md` beside an approved
// spec, in the user's checkout. When it finishes, the plan is read and checked, and the result is
// logged: ready, or why build agents may not start from it. A planner that stopped short is resumed here.

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { specSubject, type FactoryEvent } from '../../shared/events.ts';
import { specFile, specFolder } from '../../shared/home.ts';
import { isPlanning, planCanResume } from '../../shared/build.ts';
import { isLive, projectLine } from '../../shared/lanes.ts';
import { isApproved, projectSpecs, type SpecView } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import type { Workspace } from '../git/workspace.ts';
import { LaneError } from '../lanes/errors.ts';
import type { LaneService } from '../lanes/service.ts';
import type { SessionTool } from '../runtime/runtime.ts';
import { specKey } from './parse.ts';
import { DESIGN_FILE, TASKS_FILE, parsePlan, planProblem, recordsAnswer, withDecision, withRepos, type ParsedPlan } from './plan.ts';

export const ASK_TOOL = 'ask_user';
export const CHECK_PLAN_TOOL = 'check_plan';
/** A plan costs the person three questions at most. */
const MAX_QUESTIONS = 3;

interface Answer {
  question: string;
  answer: string;
}

/** What a running planner was started for, and what the person has told it. */
interface Planning {
  specId: string;
  behaviourHash: string;
  answers: Answer[];
}

/** Where a planner works, and the only two files it may write. */
const writes = (specId: string): { inPlace: string; only: string[] } => ({
  inPlace: specFolder(specId),
  only: [specFile(specId, DESIGN_FILE), specFile(specId, TASKS_FILE)],
});

const beingBuilt = (events: FactoryEvent[], specId: string): boolean => projectLine(events).lanes.some((lane) => lane.specId === specId && lane.role === 'build' && isLive(lane));

/** What a planner is told. `repos` names the repos of a multi-repo workspace; null when it is one repo. */
function briefOf(spec: SpecView, repos: string[] | null): string {
  return [
    `Plan ${specKey(spec.id)} · ${spec.title}`,
    '',
    `Plan the build of the approved spec at ${spec.path}: write ${specFile(spec.id, DESIGN_FILE)} and ${specFile(spec.id, TASKS_FILE)}. Several build agents will then build the tasks in parallel, each briefed with the spec, your design and its own task only.`,
    '',
    'Use the factree:plan skill and follow it, with these differences, because you are running inside Factree and nobody is at a terminal:',
    `- Put a decision you need confirmed to the person through the ${ASK_TOOL} tool, one call per decision, each with your recommended answer. ${MAX_QUESTIONS} questions at most. Everything else is your call.`,
    `- Check the two files with the ${CHECK_PLAN_TOOL} tool when they are written.`,
    ...(repos ? [`- This folder is in no git repository: it holds the repositories ${repos.join(', ')}. Write every path from this folder, so it starts with the repository's name, and give each task files of exactly one repository.`] : []),
    `- Write those two files and nothing else. Never change ${spec.path}, never write code, never commit.`,
    '- Build agents start by themselves when you finish. Give a one-sentence report and stop.',
    '',
    `The spec (${spec.path}):`,
    '',
    spec.text,
  ].join('\n');
}

export class Planner {
  private readonly planning = new Map<string, Planning>();
  /** Specs whose planner is being started right now. */
  private readonly starting = new Set<string>();

  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    private readonly workspace: Workspace,
    /** Who answers the planner's questions: the repo's git user. */
    private readonly person: string,
  ) {}

  /** Read each planner's plan as it lands. Returns the unsubscribe. */
  watch(): () => void {
    return this.log.subscribe((event) => {
      if (event.type !== 'lane.finished') return;
      const { outcome } = event.data;
      // Deferred a beat: a planner that ends at once may finish before `plan` has noted what it was started for.
      setImmediate(() => {
        const planning = this.planning.get(event.laneId);
        if (!planning) return;
        this.planning.delete(event.laneId);
        if (outcome === 'landed') this.read(event.laneId, planning).catch((error: unknown) => console.error('factree: could not read the plan:', error));
      });
    });
  }

  /** Start a planner for an approved spec. Returns the lane's id. */
  async plan(specId: string): Promise<string> {
    const events = this.log.since(0);
    const spec = projectSpecs(events).specs.find((candidate) => candidate.id === specId);
    if (!spec) throw new LaneError('No such spec.');
    if (!isApproved(spec)) throw new LaneError(`${spec.id} is a draft. Press B on its page to approve and plan it.`);
    // Between this check and the planner's lane appearing in the log there is a wait: hold the spec meanwhile.
    if (isPlanning(spec) || this.starting.has(spec.id)) throw new LaneError(`${spec.id} is already being planned.`);
    if (beingBuilt(events, spec.id)) throw new LaneError(`${spec.id} is being built. Stop its agents first.`);

    const planning: Planning = { specId: spec.id, behaviourHash: spec.behaviourHash, answers: [] };
    let laneId = '';
    // A session may reach for a tool before `start` has handed back the lane's id.
    let started = () => {};
    const ready = new Promise<void>((resolve) => (started = resolve));

    this.starting.add(spec.id);
    try {
      laneId = await this.lanes.start(briefOf(spec, await this.repos()), {
        role: 'plan',
        title: `Plan ${spec.id}`,
        specId: spec.id,
        ...writes(spec.id),
        tools: this.tools(spec, planning, async () => (await ready, laneId), 0),
      });
    } finally {
      this.starting.delete(spec.id);
    }
    this.planning.set(laneId, planning);
    started();
    return laneId;
  }

  /**
   * Pick the spec's planner back up where it stopped: it failed, was stopped, or left a plan that is not ready.
   * The same session in the same lane, lent its tools again; `text` is what the person tells it.
   */
  async resume(laneId: string, text?: string): Promise<void> {
    const events = this.log.since(0);
    const specs = projectSpecs(events);
    const spec = specs.specs.find((candidate) => candidate.id === specs.owners[laneId]);
    if (!spec) throw new LaneError('No such planner.');
    if (spec.planLaneId !== laneId) throw new LaneError(`${spec.id} has a newer planner; this one is not resumed.`);
    if (isPlanning(spec) || this.starting.has(spec.id)) throw new LaneError(`${spec.id} is already being planned.`);
    if (!planCanResume(spec)) throw new LaneError(isApproved(spec) ? `${spec.id} has a ready plan; there is nothing to resume.` : `${spec.id} is a draft. Press B on its page to approve and plan it.`);
    if (beingBuilt(events, spec.id)) throw new LaneError(`${spec.id} is being built. Stop its agents first.`);

    // What the person was asked and answered is in the log; the planner that asked is not in memory any more.
    const asked = events.flatMap((event) => (event.laneId === laneId && event.type === 'question.asked' ? [event.data] : []));
    const answers = events.flatMap((event) => {
      if (event.laneId !== laneId || event.type !== 'question.answered' || event.data.answer === '') return [];
      const question = asked.find((candidate) => candidate.questionId === event.data.questionId);
      return question ? [{ question: question.text, answer: event.data.answer }] : [];
    });
    const planning: Planning = { specId: spec.id, behaviourHash: spec.behaviourHash, answers };
    const left = spec.plan?.laneId === laneId ? spec.plan : undefined;
    const carryOn = [
      left === undefined
        ? 'Carry on from where you stopped: your session was cut off before the plan was ready.'
        : left.behaviourHash !== spec.behaviourHash
          ? `The spec has changed since you planned it. Read ${spec.path} again and bring the plan up to date.`
          : `The plan you left is not ready: ${left.problem}. Put that right.`,
      `Write ${specFile(spec.id, DESIGN_FILE)} and ${specFile(spec.id, TASKS_FILE)}, check them with the ${CHECK_PLAN_TOOL} tool, then give a one-sentence report and stop.`,
    ].join(' ');

    this.starting.add(spec.id);
    // Noted before the session runs, so its plan is read however soon it lands.
    this.planning.set(laneId, planning);
    try {
      await this.lanes.resume(laneId, text, { ...writes(spec.id), tools: this.tools(spec, planning, async () => laneId, asked.length), carryOn });
    } catch (error) {
      this.planning.delete(laneId);
      throw error;
    } finally {
      this.starting.delete(spec.id);
    }
  }

  /** The two tools a planner is lent: ask the person, and check the plan. `asked` is how many questions it has put already. */
  private tools(spec: SpecView, planning: Planning, lane: () => Promise<string>, asked: number): SessionTool[] {
    return [
      {
        name: ASK_TOOL,
        description: `Ask the person to confirm one decision only they can make. They answer on the Factree page and you get their answer back. At most ${MAX_QUESTIONS} questions in total.`,
        fields: {
          question: { description: 'The question, in one sentence.' },
          recommended: { description: 'The answer you recommend.' },
          options: { description: 'Other reasonable answers, separated by " | ".', optional: true },
        },
        handle: async ({ question, recommended, options }) => {
          if (!question) return 'Give the question.';
          if (!recommended) return 'Give the answer you recommend.';
          if (asked >= MAX_QUESTIONS) return `You have no questions left: you have asked ${MAX_QUESTIONS} already. Decide this yourself and record it under ## Decisions with its reason.`;
          asked += 1;
          const answer = await this.lanes.askHuman(await lane(), { text: question, recommended, options: options?.split('|').map((option) => option.trim()).filter(Boolean) });
          if (answer === '') return 'No answer: the run was stopped.';
          planning.answers.push({ question, answer });
          return `${this.person} answered: ${answer}\nRecord it in ${DESIGN_FILE} as one line under ## Decisions that contains the answer "${answer}", its reason after the word "because", and the words "confirmed by ${this.person}".`;
        },
      },
      {
        name: CHECK_PLAN_TOOL,
        description: `Check the ${DESIGN_FILE} and ${TASKS_FILE} you have written. Says whether build agents can start from them, or what stops them.`,
        fields: {},
        handle: async () => {
          const { plan, problem } = await this.check(spec);
          return problem === null ? `Ready: ${plan.tasks.length} ${plan.tasks.length === 1 ? 'task' : 'tasks'}, every scenario covered.` : `Not ready: ${problem}.`;
        },
      },
    ];
  }

  /** The planner landed: make sure its design records what the person answered, then log the plan and whether it is ready. */
  private async read(laneId: string, planning: Planning): Promise<void> {
    const spec = projectSpecs(this.log.since(0)).specs.find((candidate) => candidate.id === planning.specId);
    if (!spec) return;
    await this.recordAnswers(planning);
    const { plan, problem } = await this.check(spec);
    this.log.append(specSubject(planning.specId), {
      type: 'spec.planned',
      data: { laneId, behaviourHash: planning.behaviourHash, design: plan.design, tasks: plan.tasks, problem },
    });
  }

  /** An answer the planner left out of the design is added to it: what a person decided is never lost. */
  private async recordAnswers(planning: Planning): Promise<void> {
    const file = path.join(this.workspace.root, specFile(planning.specId, DESIGN_FILE));
    let design = await readFile(file, 'utf8').catch(() => null);
    if (design === null) return;
    let changed = false;
    for (const { question, answer } of planning.answers) {
      if (recordsAnswer(parsePlan(design, null).design.decisions, answer, this.person)) continue;
      design = withDecision(design, `${question} ${answer}, because the person decided it when asked, confirmed by ${this.person}.`);
      changed = true;
    }
    if (changed) await writeFile(file, design);
  }

  /** The names of the workspace's repos as they are now; null when it is one repo. */
  private async repos(): Promise<string[] | null> {
    return this.workspace.multi ? (await this.workspace.repos()).map((repo) => repo.name) : null;
  }

  /** The plan as it is on disk, each task with its repo, and what stops build agents from starting on it. */
  private async check(spec: SpecView): Promise<{ plan: ParsedPlan; problem: string | null }> {
    const read = (name: string) => readFile(path.join(this.workspace.root, specFile(spec.id, name)), 'utf8').catch(() => null);
    const plan = parsePlan(await read(DESIGN_FILE), await read(TASKS_FILE));
    const repos = await this.repos();
    const exists = (file: string) => existsSync(path.join(this.workspace.root, file));
    const problem = planProblem(plan, spec.scenarios.map((scenario) => scenario.id), exists, repos);
    return { plan: repos ? { ...plan, tasks: withRepos(plan.tasks, repos) } : plan, problem };
  }
}
