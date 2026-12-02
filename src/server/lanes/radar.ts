// Collision radar bookkeeping: which live lane got to which file first, and who is
// waiting on whom. Pure memory, no I/O; the lane service decides what to do about it.

export class Radar {
  /** file -> the live lane that touched it first. */
  private readonly owners = new Map<string, string>();
  /** lane -> the lane it is currently paused behind. */
  private readonly waitingOn = new Map<string, string>();
  /** "lane|file" pairs that should not be raised again (already warned, or paired by the human). */
  private readonly settled = new Set<string>();

  /** Record that `laneId` touches `file`. Returns the other live lane that holds it, if any. */
  touch(laneId: string, file: string): string | null {
    const owner = this.owners.get(file);
    if (owner === undefined) {
      this.owners.set(file, laneId);
      return null;
    }
    return owner === laneId ? null : owner;
  }

  /** True the first time this lane/file pair is raised; false after it has been settled. */
  unsettled(laneId: string, file: string): boolean {
    return !this.settled.has(`${laneId}|${file}`);
  }

  settle(laneId: string, file: string): void {
    this.settled.add(`${laneId}|${file}`);
  }

  /** Holding `laneId` behind `owner` would deadlock when `owner` is already waiting, directly or not, on `laneId`. */
  wouldDeadlock(laneId: string, owner: string): boolean {
    for (let at: string | undefined = owner; at !== undefined; at = this.waitingOn.get(at)) {
      if (at === laneId) return true;
    }
    return false;
  }

  wait(laneId: string, owner: string): void {
    this.waitingOn.set(laneId, owner);
  }

  resume(laneId: string): void {
    this.waitingOn.delete(laneId);
  }

  /** The lane is done: its files are free for the next lane to claim. */
  release(laneId: string): void {
    for (const [file, owner] of this.owners) if (owner === laneId) this.owners.delete(file);
    this.waitingOn.delete(laneId);
  }
}
