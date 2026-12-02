// Which branches of `origin` Factree pushed for a spec, read from the log. Pure: no I/O, no clock.

import { specSubject, type FactoryEvent } from './events.ts';

export interface PushedBranch {
  branch: string;
  /** What was pushed there. Absent for a push from before commits were logged. */
  commit?: string;
}

/**
 * Every push for the spec, newest first; a branch pushed twice is there twice, once per commit. The oldest is
 * `factree/<specId>`, the name every spec's branch once had. A deleted spec's branches are not those of a new
 * spec with the same id.
 */
export function pushedBranches(events: Iterable<FactoryEvent>, specId: string): PushedBranch[] {
  const subject = specSubject(specId);
  let pushed: PushedBranch[] = [{ branch: `factree/${specId}` }];
  for (const event of events) {
    if (event.type === 'spec.deleted' && event.data.specId === specId) pushed = [];
    if (event.laneId !== subject) continue;
    if (event.type === 'branch.pushing') {
      const { branch, commit } = event.data;
      // The logged commit says more than an entry without one.
      pushed = [{ branch, commit }, ...pushed.filter((entry) => entry.branch !== branch || (entry.commit !== undefined && entry.commit !== commit))];
    } else if (event.type === 'pr.opened') {
      const { branch } = event.data;
      if (!pushed.some((entry) => entry.branch === branch)) pushed = [{ branch }, ...pushed];
    }
  }
  return pushed;
}
