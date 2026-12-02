// Whether the session dock is open. The person's own view setting: kept in the browser, never an event.
// One store for the whole page, so a page that does not render the dock can still open it.
import { useSyncExternalStore } from 'react';

const KEY = 'factree.dock.open';

/** Closed until the person opens it. */
const read = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

let open = read();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useDockOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open);
}

export function setDockOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  try {
    localStorage.setItem(KEY, next ? '1' : '0');
  } catch {
    // Without storage the choice just lasts for this visit.
  }
  for (const listener of listeners) listener();
}
