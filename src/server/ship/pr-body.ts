// What a pull request opened by Factree says: why the change exists, in the spec's words,
// and what was proved, scenario by scenario; and, for a build across repos, in which order to merge.

import type { PlanTask } from '../../shared/events.ts';
import { mergeOrder } from '../../shared/merge-order.ts';
import type { SpecView } from '../../shared/specs.ts';

export function prTitle(spec: SpecView): string {
  return spec.title;
}

export function prBody(spec: SpecView): string {
  const proved = spec.scenarios.filter((scenario) => scenario.status === 'pass');
  const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
  const tasks = spec.build?.tasks ?? [];
  return [
    `Built and verified by Factree from \`${spec.path}\`.`,
    '',
    ...(spec.purpose ? ['## Why', '', spec.purpose, ''] : []),
    '## Proved',
    '',
    `${proved.length} of ${spec.scenarios.length} scenarios, by a verifier that was given only the spec and the running software, never the build.`,
    '',
    '| Scenario | Proved by |',
    '|---|---|',
    ...proved.map((scenario) => `| ${scenario.id} ${cell(scenario.name)} | ${cell(scenario.method ?? '')} |`),
    '',
    ...(tasks.length > 0 ? ['## Built as', '', ...tasks.map((task) => `- ${task.id} ${task.name}`), ''] : []),
    'Opened by [Factree](https://github.com/factree-dev/factree) when the last scenario was proved.',
  ].join('\n');
}

const START = '<!-- factree:merge-order -->';
const END = '<!-- /factree:merge-order -->';
/** One whole section. A marker left alone by somebody's edit never pairs up across the text they wrote. */
const SECTION = new RegExp(`${START}(?:(?!${START}|${END})[\\s\\S])*${END}`);

/** The description with its "Merge in this order" section added or replaced; everything else in it stays as it is. */
export function withMergeOrder(body: string, prs: { repo: string; number: number; url: string }[], tasks: PlanTask[]): string {
  if (prs.length < 2) return body;
  const { order, circles } = mergeOrder(tasks, prs.map((pr) => pr.repo));
  const line = ({ repo, after }: { repo: string; after: string[] }, at: number) => {
    const pr = prs.find((each) => each.repo === repo)!;
    // Those of its own circle are merged with it, not before it. Names only: GitHub would link a bare #12 to this repo's own.
    const before = after.filter((other) => !circles.some((circle) => circle.includes(repo) && circle.includes(other)));
    return `${at + 1}. [${repo} #${pr.number}](${pr.url})${before.length > 0 ? `, after ${listed(before)}` : ''}`;
  };
  const section = [
    START,
    '## Merge in this order',
    '',
    ...order.map(line),
    ...circles.flatMap((circle) => ['', `${listed(circle)} depend on each other: merge them together`]),
    END,
  ].join('\n');
  if (SECTION.test(body)) return body.replace(SECTION, () => section);
  return body.trim() === '' ? section : `${body.trimEnd()}\n\n${section}`;
}

const listed = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
