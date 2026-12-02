import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventLog } from '../src/server/eventlog/store.ts';

test('append assigns increasing seqs and since() replays in order', () => {
  const log = new EventLog(':memory:');
  const a = log.append('lane-1', { type: 'agent.said', data: { text: 'one' } }, 10);
  const b = log.append('lane-1', { type: 'agent.said', data: { text: 'two' } }, 20);
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
  assert.deepEqual(log.since(0), [a, b]);
  assert.deepEqual(log.since(1), [b]);
  assert.deepEqual(log.since(2), []);
  log.close();
});

test('subscribers hear each append until they unsubscribe', () => {
  const log = new EventLog(':memory:');
  const heard: number[] = [];
  const unsubscribe = log.subscribe((event) => heard.push(event.seq));
  log.append('lane-1', { type: 'agent.said', data: { text: 'one' } });
  unsubscribe();
  log.append('lane-1', { type: 'agent.said', data: { text: 'two' } });
  assert.deepEqual(heard, [1]);
  log.close();
});

test('the log survives a restart and refuses edits', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factree-log-'));
  const file = path.join(dir, 'events.db');
  const first = new EventLog(file);
  first.append('lane-1', { type: 'agent.said', data: { text: 'kept' } });
  first.close();

  const second = new EventLog(file);
  assert.equal(second.since(0).length, 1);
  assert.equal(second.append('lane-1', { type: 'agent.said', data: { text: 'next' } }).seq, 2);
  second.close();

  const raw = new DatabaseSync(file);
  assert.throws(() => raw.exec("UPDATE events SET data = '{}'"), /append-only/);
  assert.throws(() => raw.exec('DELETE FROM events'), /append-only/);
  raw.close();
  rmSync(dir, { recursive: true, force: true });
});
