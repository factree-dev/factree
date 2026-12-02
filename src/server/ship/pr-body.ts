// What a pull request opened by Factree says: why the change exists, in the spec's words,
// and what was proved, scenario by scenario.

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
