// Draft -> approved: a person agrees a spec is what to build. Refused while the spec has
// errors or a requirement waits on an open question.

import { specSubject } from '../../shared/events.ts';
import { isApproved, projectSpecs } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { LaneError } from '../lanes/errors.ts';

export class Approvals {
  constructor(private readonly log: EventLog) {}

  approve(specId: string, by: string): void {
    const spec = projectSpecs(this.log.since(0)).specs.find((candidate) => candidate.id === specId);
    if (!spec) throw new LaneError('No such spec.');
    if (isApproved(spec)) throw new LaneError(`${spec.id} is already approved.`);
    if (spec.blocker) throw new LaneError(`${spec.id} cannot be approved yet: ${spec.blocker}`);
    this.log.append(specSubject(spec.id), { type: 'spec.approved', data: { behaviourHash: spec.behaviourHash, by } });
  }
}
