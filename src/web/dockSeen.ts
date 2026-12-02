// Which waiting things the session dock has already opened for, so it opens by itself once for each.
// The person's own view setting: kept in the browser, never an event.
import { useEffect } from 'react';
import { setDockOpen } from './dockOpen.ts';
import { holdIdsOf, type Waiting } from './waiting.ts';

const KEY = 'factree.dock.seen';
const LIMIT = 500;

/**
 * The rule: the dock opens when something waits that was not seen before, and all that waits is seen from then on.
 * A spec that no longer holds is forgotten, so the next time it is saved by hand counts as new.
 */
export function nextSeen(seen: string[], waiting: Waiting[], specId: string): { seen: string[]; open: boolean } {
  const holds = waiting.some((item) => item.kind === 'hold');
  const kept = holds ? seen : seen.filter((id) => !id.startsWith(holdIdsOf(specId)));
  const fresh = waiting.map((item) => item.id).filter((id) => !kept.includes(id));
  return { seen: [...kept, ...fresh].slice(-LIMIT), open: fresh.length > 0 };
}

const read = (): string[] => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

const write = (ids: string[]): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // Without storage it is remembered for this visit only.
  }
};

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

let seen = read();

/**
 * Open the dock for what is new on this spec's page. `specId` is undefined while there is no such spec; nothing
 * happens until the event stream is `live`, because the replayed log passes through questions long answered.
 */
export function useOpenForNew(waiting: Waiting[], specId: string | undefined, live: boolean): void {
  useEffect(() => {
    if (!live || specId === undefined) return;
    const next = nextSeen(seen, waiting, specId);
    if (!same(seen, next.seen)) {
      seen = next.seen;
      // The rule again on what is stored, so what another tab has seen meanwhile is not lost.
      write(nextSeen(read(), waiting, specId).seen);
    }
    if (next.open) setDockOpen(true);
  }, [waiting, specId, live]);
}
