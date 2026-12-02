// One place decides what each lane state looks and reads like.
import type { LaneState } from '../shared/lanes.ts';

export type Tone = 'running' | 'attention' | 'pass' | 'fail' | 'idle';

export const toneOf: Record<LaneState, Tone> = {
  queued: 'idle',
  starting: 'running',
  running: 'running',
  paused: 'attention',
  'needs-you': 'attention',
  landed: 'pass',
  failed: 'fail',
  stopped: 'idle',
  interrupted: 'idle',
};

export const labelOf: Record<LaneState, string> = {
  queued: 'queued',
  paused: 'paused',
  starting: 'starting',
  running: 'running',
  'needs-you': 'needs you',
  landed: 'landed',
  failed: 'failed',
  stopped: 'stopped',
  interrupted: 'interrupted',
};

export const toneColor: Record<Tone, string> = {
  running: 'var(--blue)',
  attention: 'var(--amber)',
  pass: 'var(--lime)',
  fail: 'var(--red)',
  idle: 'var(--muted)',
};

export const money = (usd: number): string => `$${usd.toFixed(2)}`;

/** "INV-42-team-invites" -> "INV-42"; anything else is its own key. */
export const specKey = (specId: string): string => /^[A-Za-z]+-\d+/.exec(specId)?.[0] ?? specId;
