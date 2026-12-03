// A finished lane's work, thrown away on the human's say-so: its worktree and its branch go, in every repo.
// Nothing here touches the user's checkout; a build reaches their branch only through its pull request.

import { projectLine, isLive, type LaneView } from '../../shared/lanes.ts';
import type { EventLog } from '../eventlog/store.ts';
import type { Workspace } from '../git/workspace.ts';
import { LaneError } from './errors.ts';
import { removeFolder } from './folders.ts';

export class Landing {
  constructor(
    private readonly log: EventLog,
    private readonly workspace: Workspace,
  ) {}

  /** Remove a finished lane's worktree and branch. Its work is gone unless another branch has it. A task goes with its whole build. */
  async discard(laneId: string): Promise<void> {
    const lane = this.finished(laneId);
    const build = [lane, ...this.siblings(lane)];
    for (const each of [...build, ...this.verifiers(build)]) {
      await removeFolder(this.workspace, each);
      this.log.append(each.id, { type: 'lane.discarded', data: {} });
    }
  }

  /** The other task lanes of the same build, none of which may still be running. */
  private siblings(lane: LaneView): LaneView[] {
    if (lane.taskId === undefined) return [];
    const others = projectLine(this.log.since(0)).lanes.filter((other) => other.id !== lane.id && other.specId === lane.specId && other.taskId !== undefined && other.buildNo === lane.buildNo && !other.closed);
    if (others.some(isLive)) throw new LaneError('Another task of this build is still running. Stop it first.');
    return others;
  }

  /** In a multi-repo workspace the build's verifiers go too, so that no repo keeps a worktree of its agents. In a single repo they stay. */
  private verifiers(build: LaneView[]): LaneView[] {
    if (!this.workspace.multi) return [];
    const verifiers = projectLine(this.log.since(0)).lanes.filter((lane) => lane.role === 'verify' && !lane.closed && build.some((each) => each.id === lane.verifies));
    if (verifiers.some(isLive)) throw new LaneError('This build is still being verified. Stop the verifier first.');
    return verifiers;
  }

  private finished(laneId: string): LaneView {
    const lane = projectLine(this.log.since(0)).lanes.find((candidate) => candidate.id === laneId);
    if (!lane) throw new LaneError('No such lane.');
    if (isLive(lane)) throw new LaneError('That lane is still running. Stop it first.');
    if (lane.closed) throw new LaneError(`That lane was already ${lane.closed}.`);
    // A spec lane works in the user's own checkout: it has no worktree or branch of its own to remove.
    if (lane.role === 'spec' || lane.worktree === this.workspace.root) throw new LaneError('A spec run has nothing to discard: its spec file is already in your checkout.');
    return lane;
  }
}
