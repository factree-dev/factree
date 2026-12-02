// The race, in numbers: how long lanes have been running on the wall clock, and how
// long the same work would have taken one lane at a time.

import { workedMs, type LaneView } from './lanes.ts';

export interface RaceStats {
  /** Time during which at least one lane was running. */
  wallMs: number;
  /** Every lane's working time (not queued, not paused), added up. */
  serialMs: number;
  /** serial / wall: 1 for one lane, higher the more lanes overlap. Null before anything has run. */
  speedup: number | null;
}

export function raceStats(lanes: LaneView[], now: number): RaceStats {
  const spans = lanes
    .map((lane) => [lane.startedAt, Math.max(lane.startedAt, lane.endedAt ?? now)] as const)
    .sort((a, b) => a[0] - b[0]);

  const serialMs = lanes.reduce((sum, lane) => sum + workedMs(lane, now), 0);
  let wallMs = 0;
  let coveredUntil = -Infinity;
  for (const [start, end] of spans) {
    if (end > coveredUntil) {
      wallMs += end - Math.max(start, coveredUntil);
      coveredUntil = end;
    }
  }
  return { wallMs, serialMs, speedup: wallMs > 0 ? Math.max(1, serialMs / wallMs) : null };
}
