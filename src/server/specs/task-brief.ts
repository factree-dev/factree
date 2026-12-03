// What one task's build agent is told: the spec, the design, and its own task. Nothing about
// how the other tasks are going.

import path from 'node:path';
import { specFile } from '../../shared/home.ts';
import type { SpecView, TaskView } from '../../shared/specs.ts';
import { DESIGN_FILE } from './plan.ts';

export function taskBrief(spec: SpecView, task: TaskView, again: boolean): string {
  const plan = spec.plan;
  const others = (spec.build?.tasks ?? plan?.tasks ?? []).filter((other) => other.id !== task.id);
  const landed = (spec.build?.tasks ?? []).filter((other) => other.status === 'built' && other.id !== task.id);
  const list = (values: string[]): string => (values.length > 0 ? values.join(', ') : 'none');
  return [
    `Build ${task.id} · ${task.name}`,
    '',
    `You are one of several agents building the spec "${spec.title}" at the same time, one task each. Build task ${task.id} and nothing else.${
      others.length > 0 ? ` Do not build ${others.map((other) => other.id).join(', ')}: ${others.length === 1 ? 'that task belongs' : 'those tasks belong'} to other agents, and building the same thing twice makes work that does not combine.` : ''
    }`,
    '',
    'Your task:',
    '',
    `## ${task.id} · ${task.name}`,
    `covers: ${list(task.covers)}`,
    `touches: ${list(task.touches.map((file) => (task.repo ? path.posix.relative(task.repo, file) || '.' : file)))}`,
    `depends_on: ${list(task.dependsOn)}`,
    '',
    `Make the scenarios under \`covers\` hold. Keep to the files under \`touches\` unless the work cannot be done without another one. Follow the design below: it says which of the codebase's existing patterns to use.`,
    task.repo
      ? `This task changes the repo ${task.repo} and no other: you are in it, and \`touches\` is relative to it. The other repos of the workspace are beside it (\`../<repo>\`), to read only. The design and the spec below write paths from the folder above the repos, so \`${task.repo}/README.md\` there is \`README.md\` here.`
      : '',
    landed.length > 0 ? `The work of ${landed.map((other) => other.id).join(', ')} has landed and is already in your working copy${task.repo ? ' or in the repos beside it' : ''}: build on it, do not redo it.` : '',
    again ? 'An earlier agent for this task did not finish, or its work did not combine with the rest of the build. You start from the build as it now stands: look at what is there before you write.' : '',
    'When every task has landed, their work is combined and an independent verifier that has not seen any of it tries each scenario of the spec against the running software.',
    '',
    `The other tasks, for orientation only:`,
    ...(others.length > 0 ? others.map((other) => `- ${other.id} · ${other.name} (${other.repo ? `in ${other.repo}, ` : ''}covers ${list(other.covers)})`) : ['- none']),
    '',
    `The design (${specFile(spec.id, DESIGN_FILE)}):`,
    '',
    '## Approach',
    plan?.design.approach ?? '',
    '',
    '## Patterns followed',
    ...(plan?.design.patterns ?? []).map((line) => `- ${line}`),
    '',
    '## Decisions',
    ...(plan?.design.decisions ?? []).map((line) => `- ${line}`),
    '',
    `The spec (${spec.path}):`,
    '',
    spec.text,
  ]
    .filter((line, index, all) => line !== '' || all[index - 1] !== '')
    .join('\n');
}
