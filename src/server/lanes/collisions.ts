// The collision radar's desk: decides, per edit, whether a lane goes ahead or waits for
// the lane that got to the file first, and writes each decision to the log.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { CollisionEnd } from '../../shared/events.ts';
import type { Tree } from '../../shared/work.ts';
import type { EventLog } from '../eventlog/store.ts';
import { mergeInto } from '../git/repo.ts';
import type { EditVerdict } from '../runtime/runtime.ts';
import { LaneError } from './errors.ts';
import { Radar } from './radar.ts';

export interface LaneInfo {
  n: number;
  worktree: string;
  /** The git worktrees in its folder. */
  trees: Tree[];
  signal: AbortSignal;
}

interface Hold {
  laneId: string;
  ownerId: string;
  file: string;
  /** Place in line: set the first time this lane waited for this file, kept across retries. */
  ticket: number;
  resolve: (how: CollisionEnd) => void;
}

const PROCEED: EditVerdict = { proceed: true };

export class Collisions {
  private readonly radar = new Radar();
  private readonly holds = new Map<string, Hold>();
  private readonly tickets = new Map<string, number>();

  constructor(
    private readonly log: EventLog,
    /** Lanes this process has started, including ones that have ended. */
    private readonly lane: (laneId: string) => LaneInfo | undefined,
    /** In this worktree, `laneId` now contains everything on `branch`; its own diff there should be measured from that. */
    private readonly onMerged: (laneId: string, tree: Tree, branch: string) => Promise<void>,
  ) {}

  /** Called before a lane changes `absoluteFile`. May wait until the lane ahead of it lands. */
  async beforeEdit(laneId: string, absoluteFile: string): Promise<EditVerdict> {
    const lane = this.lane(laneId);
    if (!lane) return PROCEED;
    const file = path.relative(lane.worktree, absoluteFile);
    if (file === '' || file.startsWith('..') || path.isAbsolute(file)) return PROCEED; // outside the worktree

    for (;;) {
      const ownerId = this.radar.touch(laneId, file);
      if (ownerId === null || !this.radar.unsettled(laneId, file)) return PROCEED;
      if (this.radar.wouldDeadlock(laneId, ownerId)) {
        this.warn(laneId, file, ownerId);
        return PROCEED;
      }

      const collisionId = randomUUID();
      const how = await new Promise<CollisionEnd>((resolve) => {
        this.holds.set(collisionId, { laneId, ownerId, file, ticket: this.ticket(laneId, file), resolve });
        this.radar.wait(laneId, ownerId);
        this.log.append(laneId, { type: 'collision.detected', data: { collisionId, file, withLaneId: ownerId, held: true } });
      });
      this.radar.resume(laneId);

      const owner = this.lane(ownerId);
      const merged = how === 'landed' && owner !== undefined && !lane.signal.aborted && (await this.mergeWork(laneId, lane, owner, file));
      this.log.append(laneId, { type: 'collision.resolved', data: { collisionId, how, merged: how === 'landed' ? merged : undefined } });

      if (lane.signal.aborted) return { proceed: false, reason: 'The lane was stopped.' };
      if (how === 'paired') {
        this.radar.settle(laneId, file);
        return PROCEED;
      }
      if (merged) {
        return {
          proceed: false,
          reason: `Lane ${owner?.n} just landed changes to ${file}, and they are now merged into your worktree. Read the file again, then make your edit on top of them.`,
        };
      }
      // Otherwise the file is free again: go round, and claim it or wait behind whoever did.
    }
  }

  /** Bring what `owner` landed into the lane, in every repo both have a branch in. Whether the repo of `file` took it. */
  private async mergeWork(laneId: string, lane: LaneInfo, owner: LaneInfo, file: string): Promise<boolean> {
    let merged = false;
    for (const tree of lane.trees) {
      const branch = owner.trees.find((other) => other.repo === tree.repo)?.branch;
      if (tree.branch === '' || !branch || !(await mergeInto(tree.dir, branch))) continue;
      await this.onMerged(laneId, tree, branch);
      if (tree.repo === '' || file.startsWith(`${tree.repo}/`)) merged = true;
    }
    return merged;
  }

  /** A lane's diff names files it changed by any means (shell included). Claim them; warn on overlap. */
  observeDiff(laneId: string, files: string[]): void {
    for (const file of files) {
      const ownerId = this.radar.touch(laneId, file);
      if (ownerId !== null && this.radar.unsettled(laneId, file)) this.warn(laneId, file, ownerId);
    }
  }

  /** The human chose to let both lanes edit the file. */
  pair(laneId: string, collisionId: string): void {
    const hold = this.holds.get(collisionId);
    if (!hold || hold.laneId !== laneId) throw new LaneError('That collision is no longer open.');
    this.holds.delete(collisionId);
    hold.resolve('paired');
  }

  /** A stopped lane stops waiting. */
  abandon(laneId: string): void {
    this.settleHolds((hold) => hold.laneId === laneId, 'released');
  }

  /** The lane is over: free its files and wake whoever was waiting behind it. */
  laneEnded(laneId: string, landed: boolean): void {
    this.radar.release(laneId);
    this.abandon(laneId);
    // Hand each freed file to whoever has waited longest, so a later lane cannot jump the line.
    const waiting = [...this.holds.values()].filter((hold) => hold.ownerId === laneId).sort((a, b) => a.ticket - b.ticket);
    for (const hold of waiting) this.radar.touch(hold.laneId, hold.file);
    this.settleHolds((hold) => hold.ownerId === laneId, landed ? 'landed' : 'released');
  }

  private ticket(laneId: string, file: string): number {
    const key = `${laneId}|${file}`;
    if (!this.tickets.has(key)) this.tickets.set(key, this.tickets.size);
    return this.tickets.get(key)!;
  }

  private settleHolds(match: (hold: Hold) => boolean, how: CollisionEnd): void {
    for (const [collisionId, hold] of [...this.holds]) {
      if (!match(hold)) continue;
      this.holds.delete(collisionId);
      hold.resolve(how);
    }
  }

  private warn(laneId: string, file: string, ownerId: string): void {
    this.radar.settle(laneId, file);
    this.log.append(laneId, { type: 'collision.detected', data: { collisionId: randomUUID(), file, withLaneId: ownerId, held: false } });
  }
}
