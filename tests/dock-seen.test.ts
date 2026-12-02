import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LaneView } from '../src/shared/lanes.ts';
import { failureWords } from '../src/web/attempt.ts';
import { nextSeen } from '../src/web/dockSeen.ts';
import type { Waiting } from '../src/web/waiting.ts';

const lane = {} as LaneView;
const question = (id: string): Waiting => ({ id: `q:${id}`, kind: 'question', lane, question: { questionId: id, text: id } });
const permission = (id: string): Waiting => ({ id: `a:${id}`, kind: 'permission', lane, ask: { requestId: id, tool: 'Bash', summary: 'x' } });
const hold = (specId: string, approvedHash = 'none'): Waiting => ({ id: `h:${specId}:key:${approvedHash}`, kind: 'hold', specId, hold: { kind: 'key' } });

test('the dock opens once for a thing that waits [R4.S2]', () => {
  const first = nextSeen([], [question('1')], 's');
  assert.deepEqual(first, { seen: ['q:1'], open: true });
  assert.deepEqual(nextSeen(first.seen, [question('1')], 's'), { seen: ['q:1'], open: false });
});

test('a second thing opens it again [R4.S3]', () => {
  assert.deepEqual(nextSeen(['q:1'], [question('1'), permission('2')], 's'), { seen: ['q:1', 'a:2'], open: true });
});

test('another spec in between changes nothing on coming back [R4.S5]', () => {
  const away = nextSeen(['q:1', 'h:s:key:none'], [], 'other');
  assert.deepEqual(away, { seen: ['q:1', 'h:s:key:none'], open: false });
  assert.equal(nextSeen(away.seen, [question('1'), hold('s')], 's').open, false);
});

test('a spec that no longer holds is forgotten, so the next hand save opens the dock', () => {
  const cleared = nextSeen(['h:s:key:bh', 'h:s2:key:bh'], [], 's');
  assert.deepEqual(cleared, { seen: ['h:s2:key:bh'], open: false });
  assert.equal(nextSeen(cleared.seen, [hold('s', 'bh')], 's').open, true);
});

test('the latest 500 are kept', () => {
  const old = Array.from({ length: 500 }, (_, index) => `q:${index}`);
  const { seen } = nextSeen(old, [question('new')], 's');
  assert.deepEqual([seen.length, seen[0], seen.at(-1)], [500, 'q:1', 'q:new']);
});

test('an input that failed says why', () => {
  assert.equal(failureWords(new TypeError('Failed to fetch')), 'That did not work: the server did not answer.');
  assert.equal(failureWords(new Error('That question was already answered.')), 'That question was already answered.');
  assert.equal(failureWords('x'), 'That did not work.');
});
