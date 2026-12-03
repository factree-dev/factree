// The plan reader and its readiness check: `design.md` and `tasks.md`, the two files a planner
// writes beside a spec. The format is defined in plugins/factree/skills/plan/SKILL.md.

import path from 'node:path';
import type { PlanDesign, PlanTask } from '../../shared/events.ts';

export const DESIGN_FILE = 'design.md';
export const TASKS_FILE = 'tasks.md';

export interface ParsedPlan {
  design: PlanDesign;
  tasks: PlanTask[];
}

/** Read a plan from the text of its two files. A missing file reads as an empty one. */
export function parsePlan(design: string | null, tasks: string | null): ParsedPlan {
  const sections = sectionsOf(design ?? '');
  return {
    design: {
      approach: (sections.get('approach') ?? []).join('\n').trim(),
      patterns: entries(sections.get('patterns followed') ?? []),
      decisions: entries(sections.get('decisions') ?? []),
    },
    tasks: tasksOf(tasks ?? ''),
  };
}

/** The lines under each `## ` heading, by the heading in lower case. Fenced code is skipped. */
function sectionsOf(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of unfenced(text)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = [];
      sections.set(heading[1]!.toLowerCase(), current);
    } else current?.push(line);
  }
  return sections;
}

/** One entry per list item or paragraph line; an indented line continues the entry above it. */
function entries(lines: string[]): string[] {
  const result: string[] = [];
  for (const line of lines) {
    if (line.trim() === '' || /^#/.test(line)) continue;
    if (/^\s+\S/.test(line) && !/^\s*([-*+]|\d+[.)])\s/.test(line) && result.length > 0) result[result.length - 1] += ` ${line.trim()}`;
    else result.push(line.trim().replace(/^([-*+]|\d+[.)])\s+/, ''));
  }
  return result;
}

const TASK_HEADING = /^##\s+(T\d+)\s*(?:[·:—–-]\s*)?(.*?)\s*$/;

function tasksOf(text: string): PlanTask[] {
  const tasks: PlanTask[] = [];
  let task: PlanTask | undefined;
  for (const line of unfenced(text)) {
    const heading = TASK_HEADING.exec(line);
    if (heading) {
      task = { id: heading[1]!, name: heading[2]!, covers: [], touches: [], dependsOn: [] };
      tasks.push(task);
      continue;
    }
    if (/^#{1,2}\s/.test(line)) task = undefined;
    const field = /^\s*(?:[-*]\s+)?(covers|touches|depends_on)\s*:\s*(.*)$/i.exec(line);
    if (!task || !field) continue;
    const values = list(field[2]!);
    const name = field[1]!.toLowerCase();
    if (name === 'covers') task.covers = values;
    else if (name === 'touches') task.touches = values;
    else task.dependsOn = values;
  }
  return tasks;
}

const NOTHING = new Set(['', '-', '—', 'none', 'nothing', 'n/a']);

const list = (text: string): string[] =>
  text
    .split(',')
    .map((value) => value.trim().replace(/^`|`$/g, ''))
    .filter((value) => !NOTHING.has(value.toLowerCase()));

function unfenced(text: string): string[] {
  const lines: string[] = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced) lines.push(line);
  }
  return lines;
}

/** The repo a touched file lies in, by the first folder of its path from the root folder. */
const repoOf = (file: string, repos: string[]): string | undefined => repos.find((repo) => repo === path.posix.normalize(file).split('/', 1)[0]);

/** The repos a task touches, each once, in the order it lists them. */
const reposOf = (task: PlanTask, repos: string[]): string[] => [...new Set(task.touches.flatMap((file) => repoOf(file, repos) ?? []))];

/**
 * The tasks of a plan for a multi-repo workspace, each with the repo it changes, and with every path written one way.
 * A task that does not lie in exactly one of `repos` gets none; `planProblem` says why.
 */
export const withRepos = (tasks: PlanTask[], repos: string[]): PlanTask[] =>
  tasks.map((task) => {
    const placed = { ...task, touches: task.touches.map((file) => path.posix.normalize(file)) };
    return repoProblem(task, repos) === null ? { ...placed, repo: reposOf(task, repos)[0]! } : placed;
  });

/** Why this task does not lie in exactly one of the workspace's repos; null when it does. */
function repoProblem(task: PlanTask, repos: string[]): string | null {
  if (task.touches.length === 0) return `${task.id} touches no file, so it has no repo`;
  const stray = task.touches.find((file) => !repoOf(file, repos));
  if (stray) return `${task.id} touches ${stray}, which is in no repo`;
  const touched = reposOf(task, repos);
  return touched.length > 1 ? `${task.id} touches ${touched.length === 2 ? 'two' : touched.length} repos: ${sentence(touched)}` : null;
}

/**
 * Why build agents may not start from this plan, in the words the Plan step shows; null when it is ready.
 * `exists` says whether a path, relative to the folder served, is there. `repos` names the repos of a multi-repo
 * workspace; null for a single repo, where a task may touch anything.
 */
export function planProblem(plan: ParsedPlan, scenarioIds: string[], exists: (file: string) => boolean, repos: string[] | null = null): string | null {
  const { tasks } = plan;
  if (tasks.length === 0) return 'no tasks';
  const ids = new Set(tasks.map((task) => task.id));
  const twice = tasks.find((task, index) => tasks.findIndex((other) => other.id === task.id) !== index);
  if (twice) return `${twice.id} is in the plan twice`;

  const scenarios = new Set(scenarioIds);
  for (const task of tasks) {
    const unknown = task.covers.find((id) => !scenarios.has(id));
    if (unknown) return `${task.id} covers ${unknown}, which is not in the spec`;
  }
  for (const task of tasks) {
    const unknown = task.dependsOn.find((id) => !ids.has(id));
    if (unknown) return `${task.id} depends on ${unknown}, which is not in the plan`;
  }
  const circle = circleIn(tasks);
  if (circle) return circle.length === 1 ? `${circle[0]} depends on itself` : `${sentence(circle)} depend on each other`;

  for (const task of repos ? tasks : []) {
    const problem = repoProblem(task, repos!);
    if (problem) return problem;
  }

  const covered = new Set(tasks.flatMap((task) => task.covers));
  const uncovered = scenarioIds.filter((id) => !covered.has(id));
  if (uncovered.length > 0) return `${sentence(uncovered)} ${uncovered.length === 1 ? 'has' : 'have'} no task`;

  for (const pattern of plan.design.patterns) {
    const missing = citedFiles(pattern).find((file) => !exists(file));
    if (missing) return `design cites ${missing}, which does not exist`;
  }
  return null;
}

/** The tasks of the first dependency circle, in plan order; null when there is none. */
function circleIn(tasks: PlanTask[]): string[] | null {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const order = (ids: string[]) => tasks.map((task) => task.id).filter((id) => ids.includes(id));
  for (const start of tasks) {
    const path: string[] = [];
    const visit = (id: string): string[] | null => {
      const at = path.indexOf(id);
      if (at !== -1) return path.slice(at);
      path.push(id);
      for (const next of byId.get(id)?.dependsOn ?? []) {
        const found = visit(next);
        if (found) return found;
      }
      path.pop();
      return null;
    };
    const found = visit(start.id);
    if (found) return order(found);
  }
  return null;
}

/**
 * The file paths a line of prose names: anything in backticks that looks like a path, and bare words
 * with a slash that end in a file extension or a slash. Globs, URLs and placeholders are not citations.
 */
export function citedFiles(line: string): string[] {
  const found: string[] = [];
  const add = (raw: string) => {
    const file = raw.replace(/^\.\//, '').replace(/[.,;:)\]]+$/, '').replace(/:\d+(-\d+)?$/, '');
    if (file === '' || /[*<>{}$\s]|:\/\//.test(file) || file.startsWith('/') || file.split('/').includes('..')) return;
    if (!found.includes(file)) found.push(file);
  };
  const prose = line.replace(/`([^`]+)`/g, (_whole, code: string) => {
    if (/^[\w.@/-]+$/.test(code) && (code.includes('/') || /\.[A-Za-z]\w{0,5}$/.test(code))) add(code);
    return ' ';
  });
  for (const word of prose.split(/[\s()[\]"',]+/)) {
    if (/^(?:\.\/)?(?:[\w.@-]+\/)+[\w.@-]*$/.test(word.replace(/[.;:]+$/, '').replace(/:\d+(-\d+)?$/, '')) && (/\.[A-Za-z]\w{0,5}[.;:]*(?::\d+(-\d+)?)?$/.test(word) || /\/[.;:]*$/.test(word))) add(word);
  }
  return found;
}

/** Whether `design.md` already records an answer the person gave: a Decisions line with the answer and who confirmed it. */
export const recordsAnswer = (decisions: string[], answer: string, person: string): boolean =>
  decisions.some((line) => line.includes(answer) && line.includes(`confirmed by ${person}`));

/** `design.md` with a line added under `## Decisions` (the section is added too, when missing). */
export function withDecision(design: string, line: string): string {
  const lines = design.split('\n');
  const start = lines.findIndex((candidate) => /^##\s+Decisions\s*$/i.test(candidate));
  if (start === -1) return `${design.trimEnd()}${design.trim() === '' ? '' : '\n\n'}## Decisions\n- ${line}\n`;
  let end = lines.findIndex((candidate, index) => index > start && /^#{1,2}\s/.test(candidate));
  if (end === -1) end = lines.length;
  while (end > start + 1 && lines[end - 1]!.trim() === '') end -= 1;
  lines.splice(end, 0, `- ${line}`);
  return lines.join('\n').replace(/\n*$/, '\n');
}

const sentence = (parts: string[]): string => (parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
