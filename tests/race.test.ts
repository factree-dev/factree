import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventBody, FactoryEvent } from '../src/shared/events.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { raceStats } from '../src/shared/race.ts';
import { Radar } from '../src/server/lanes/radar.ts';
import { Slots } from '../src/server/lanes/slots.ts';

const at = (seq: number, ts: number, laneId: string, body: EventBody): FactoryEvent => ({ ...body, seq, ts, laneId }) as FactoryEvent;
const created = (n: number): EventBody => ({
  type: 'lane.created',
  data: { n, title: `Lane ${n}`, prompt: `Lane ${n}`, worktree: `/w${n}`, branch: `factree/lane-${n}`, baseRef: 'abc', runtime: 'fake' },
});

test('a held collision pauses the lane and names the lane ahead of it', () => {
  const events = [
    at(1, 0, 'a', created(3)),
    at(2, 0, 'b', created(5)),
    at(3, 1000, 'b', { type: 'session.started', data: { sessionId: 's', model: 'm' } }),
    at(4, 2000, 'b', { type: 'collision.detected', data: { collisionId: 'c1', file: 'invites/service.ts', withLaneId: 'a', held: true } }),
  ];
  const paused = projectLine(events).lanes[1]!;
  assert.equal(paused.state, 'paused');
  assert.equal(paused.log, 'paused · shares invites/service.ts with lane 3');
  assert.equal(paused.collisions[0]!.withN, 3);

  const resumed = projectLine([...events, at(5, 3000, 'b', { type: 'collision.resolved', data: { collisionId: 'c1', how: 'landed', merged: true } })]).lanes[1]!;
  assert.equal(resumed.state, 'running');
  assert.deepEqual(resumed.collisions, []);
});

test('an overlap that was not held warns without pausing; a question outranks a pause', () => {
  const base = [at(1, 0, 'a', created(1)), at(2, 0, 'b', created(2)), at(3, 0, 'b', { type: 'session.started', data: { sessionId: 's', model: 'm' } })];
  const warned = projectLine([...base, at(4, 1, 'b', { type: 'collision.detected', data: { collisionId: 'c', file: 'x.ts', withLaneId: 'a', held: false } })]).lanes[1]!;
  assert.equal(warned.state, 'running');
  assert.equal(warned.collisions.length, 1);

  const both = projectLine([
    ...base,
    at(4, 1, 'b', { type: 'collision.detected', data: { collisionId: 'c', file: 'x.ts', withLaneId: 'a', held: true } }),
    at(5, 2, 'b', { type: 'permission.requested', data: { requestId: 'r', tool: 'Bash', summary: 'npm test' } }),
  ]).lanes[1]!;
  assert.equal(both.state, 'needs-you');
});

test('queued lanes are live but not running', () => {
  const lane = projectLine([at(1, 0, 'a', created(1)), at(2, 0, 'a', { type: 'lane.queued', data: {} })]).lanes[0]!;
  assert.equal(lane.state, 'queued');
  assert.equal(lane.log, 'queued · waiting for a free lane');
});

test('raceStats: overlapping lanes beat serial; gaps do not count as wall time', () => {
  const events = [
    at(1, 0, 'a', created(1)),
    at(2, 0, 'b', created(2)),
    at(3, 60_000, 'a', { type: 'lane.finished', data: { outcome: 'landed' } }),
    at(4, 60_000, 'b', { type: 'lane.finished', data: { outcome: 'landed' } }),
    at(5, 600_000, 'c', created(3)),
  ];
  const stats = raceStats(projectLine(events).lanes, 630_000);
  assert.equal(stats.serialMs, 150_000);
  assert.equal(stats.wallMs, 90_000);
  assert.equal(stats.speedup, 150 / 90);
  assert.equal(raceStats([], 0).speedup, null);

  // A lane that spent its life queued or paused did no work, so it earns no speedup.
  const idle = projectLine([
    at(1, 0, 'a', created(1)),
    at(2, 0, 'b', created(2)),
    at(3, 0, 'b', { type: 'lane.queued', data: {} }),
    at(4, 0, 'c', created(3)),
    at(5, 0, 'c', { type: 'session.started', data: { sessionId: 's', model: 'm' } }),
    at(6, 10_000, 'c', { type: 'collision.detected', data: { collisionId: 'x', file: 'f', withLaneId: 'a', held: true } }),
    at(7, 40_000, 'c', { type: 'collision.resolved', data: { collisionId: 'x', how: 'paired' } }),
  ]).lanes;
  const waiting = raceStats(idle, 60_000);
  assert.equal(waiting.serialMs, 60_000 + 0 + 30_000);
  assert.equal(waiting.speedup, 1.5);
});

test('Radar: first toucher owns a file until it ends; cycles are spotted', () => {
  const radar = new Radar();
  assert.equal(radar.touch('a', 'x.ts'), null);
  assert.equal(radar.touch('a', 'x.ts'), null);
  assert.equal(radar.touch('b', 'x.ts'), 'a');
  assert.equal(radar.touch('b', 'y.ts'), null);

  radar.wait('b', 'a');
  assert.equal(radar.wouldDeadlock('a', 'b'), true, 'a must not wait on b while b waits on a');
  assert.equal(radar.wouldDeadlock('c', 'b'), false);
  radar.wait('c', 'b');
  assert.equal(radar.wouldDeadlock('a', 'c'), true, 'through a chain too');

  assert.equal(radar.unsettled('b', 'x.ts'), true);
  radar.settle('b', 'x.ts');
  assert.equal(radar.unsettled('b', 'x.ts'), false);

  radar.release('a');
  assert.equal(radar.touch('c', 'x.ts'), null, 'the file is free once its owner ends');
});

test('Slots: lanes beyond the cap wait in order, and a waiter can leave', async () => {
  const slots = new Slots(1);
  assert.equal(slots.tryAcquire(), true);
  assert.equal(slots.tryAcquire(), false);

  const leaving = new AbortController();
  const order: string[] = [];
  const first = slots.wait(new AbortController().signal).then((granted) => order.push(`first:${granted}`));
  const second = slots.wait(leaving.signal).then((granted) => order.push(`second:${granted}`));
  const third = slots.wait(new AbortController().signal).then((granted) => order.push(`third:${granted}`));

  leaving.abort();
  await second;
  slots.release();
  await first;
  slots.release();
  await third;
  assert.deepEqual(order, ['second:false', 'first:true', 'third:true']);
  slots.release();
  assert.equal(slots.tryAcquire(), true);
});
