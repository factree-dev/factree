// The append-only event log. SQLite holds it; subscribers hear each append.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { EventBody, FactoryEvent } from '../../shared/events.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      INTEGER NOT NULL,
  lane_id TEXT    NOT NULL,
  type    TEXT    NOT NULL,
  data    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS events_lane ON events (lane_id, seq);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'the event log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'the event log is append-only'); END;
`;

interface Row {
  seq: number;
  ts: number;
  lane_id: string;
  type: string;
  data: string;
}

export type Listener = (event: FactoryEvent) => void;

export class EventLog {
  private readonly db: DatabaseSync;
  private readonly insert: StatementSync;
  private readonly selectAfter: StatementSync;
  private readonly listeners = new Set<Listener>();

  /** `path` is a file, or ':memory:' for tests. */
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    this.insert = this.db.prepare('INSERT INTO events (ts, lane_id, type, data) VALUES (?, ?, ?, ?)');
    this.selectAfter = this.db.prepare('SELECT seq, ts, lane_id, type, data FROM events WHERE seq > ? ORDER BY seq');
  }

  append(laneId: string, body: EventBody, ts: number = Date.now()): FactoryEvent {
    const { lastInsertRowid } = this.insert.run(ts, laneId, body.type, JSON.stringify(body.data));
    const event = { ...body, seq: Number(lastInsertRowid), ts, laneId } as FactoryEvent;
    for (const listener of this.listeners) listener(event);
    return event;
  }

  /** Every event after `seq`, in order. `since(0)` is the whole log. */
  since(seq: number): FactoryEvent[] {
    return (this.selectAfter.all(seq) as unknown as Row[]).map(
      (row) => ({ type: row.type, data: JSON.parse(row.data), seq: row.seq, ts: row.ts, laneId: row.lane_id }) as FactoryEvent,
    );
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.listeners.clear();
    this.db.close();
  }
}
