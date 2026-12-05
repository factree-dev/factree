// Which agent's own session the dock of a spec's page shows instead of the conversation. The person's own view
// setting, for this visit only: a fresh page shows the conversation. One store for the whole page.
import { useEffect, useSyncExternalStore } from 'react';

const opened = new Map<string, string>();
/** The spec whose dock is on screen: what `openAgent` is about. */
let shown: string | undefined;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The agent opened in this spec's dock, or null for the conversation. Each spec keeps its own, on every step. */
export function useDockAgent(specId: string | undefined): string | null {
  useEffect(() => {
    shown = specId;
  }, [specId]);
  return useSyncExternalStore(subscribe, () => (specId === undefined ? null : (opened.get(specId) ?? null)));
}

/** Open an agent's session in the dock on screen, or with null go back to its conversation. */
export function openAgent(laneId: string | null): void {
  if (shown === undefined) return;
  if (laneId === null) opened.delete(shown);
  else opened.set(shown, laneId);
  for (const listener of listeners) listener();
}
