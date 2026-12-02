// What deleting a spec takes with it, in the words the confirmation lists.

import { specFolder } from '../shared/home.ts';
import { isLive, lanesOfSpec, type LaneView } from '../shared/lanes.ts';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function losses(specId: string, lanes: LaneView[]): string[] {
  const runs = lanesOfSpec(lanes, specId);
  const running = runs.filter(isLive).length;
  // A build agent's branch holds work that is in the person's branch only once it is merged.
  const unmerged = runs.filter((lane) => lane.role === 'build' && lane.branch !== '' && !lane.closed).length;
  return [
    `${specFolder(specId)}/ · not in git, cannot be brought back`,
    `${plural(runs.length, 'agent run', 'agent runs')}${running > 0 ? ` · ${running} running, stopped now` : ''}`,
    ...(unmerged > 0 ? [`${plural(unmerged, 'build branch', 'build branches')} with unmerged work`] : []),
  ];
}
