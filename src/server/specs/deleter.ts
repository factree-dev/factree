// Delete a spec, on the person's say-so: Factree forgets it and every agent run it had, its running
// agents are stopped, their worktrees and branches are removed, and its folder is removed from the
// checkout, for good: git never had it. Nothing is committed, and code already merged into the person's branch stays.

import { rm } from 'node:fs/promises';
import path from 'node:path';
import { specSubject } from '../../shared/events.ts';
import { SPECS_DIR, specFolder } from '../../shared/home.ts';
import { lanesOfSpec, projectLine } from '../../shared/lanes.ts';
import { projectSpecs } from '../../shared/specs.ts';
import type { EventLog } from '../eventlog/store.ts';
import { git, removeWorktree } from '../git/repo.ts';
import type { Workspace } from '../git/workspace.ts';
import { LaneError } from '../lanes/errors.ts';
import type { LaneService } from '../lanes/service.ts';
import type { SpecWatcher } from './watcher.ts';

export class SpecDeleter {
  constructor(
    private readonly log: EventLog,
    private readonly lanes: LaneService,
    private readonly watcher: SpecWatcher,
    private readonly workspace: Workspace,
  ) {}

  async delete(specId: string): Promise<void> {
    const events = this.log.since(0);
    const spec = projectSpecs(events).specs.find((candidate) => candidate.id === specId);
    if (!spec) throw new LaneError('No such spec.');
    // Only ever a folder directly under .factree/specs/, whatever the id reads like.
    const folder = path.join(this.workspace.root, specFolder(spec.id));
    if (path.dirname(folder) !== path.join(this.workspace.root, SPECS_DIR) || path.basename(folder) !== spec.id) throw new LaneError(`${spec.id} is not a folder under ${SPECS_DIR}/.`);
    const runs = lanesOfSpec(projectLine(events).lanes, spec.id);

    // From this line on the spec is gone from Factree: nothing is awaited between finding it and saying so,
    // so a second delete finds no spec, and nothing that reacts to its agents ending finds one either.
    this.lanes.bar(spec.id);
    this.watcher.hold(spec.id);
    this.log.append(specSubject(spec.id), { type: 'spec.deleted', data: { specId: spec.id } });

    try {
      await rm(folder, { recursive: true, force: true });
      await this.lanes.end(runs.map((lane) => lane.id));
      for (const lane of runs) {
        // A writer or planner worked in the checkout; a merged or discarded run's worktree and branch are already gone.
        if (lane.branch === '' || lane.worktree === this.workspace.root || lane.closed) continue;
        await removeWorktree(this.workspace.root, lane.worktree, lane.branch, true);
      }
      await git(this.workspace.root, 'worktree', 'prune').catch(() => {});
      // Again: an agent may have written into the folder before it stopped.
      await rm(folder, { recursive: true, force: true });
    } catch (error) {
      throw new LaneError(`${spec.id} is deleted from Factree, but clearing up after it failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.watcher.forget(spec.id);
      this.lanes.admit(spec.id);
    }
  }
}
