// The sidebar's width and the session dock's height. The person's own view setting: kept in the browser,
// never an event. What is kept is the size they set, not the one a small window holds it to (panelLimits.ts).
import { useSyncExternalStore } from 'react';
import { limitsOf, parseSize, shownSize, type Limits, type Panel } from './panelLimits.ts';

const KEYS: Record<Panel, string> = { sidebar: 'factree.sidebar.width', dock: 'factree.dock.height' };

/** None until the person sets one. */
const read = (panel: Panel): number | null => {
  try {
    return parseSize(localStorage.getItem(KEYS[panel]));
  } catch {
    return null;
  }
};

const sizes: Record<Panel, number | null> = { sidebar: read('sidebar'), dock: read('dock') };
const listeners = new Set<() => void>();

const windowLength = (panel: Panel): number => (panel === 'sidebar' ? window.innerWidth : window.innerHeight);

/** Told of a new size and of a resized window: either can change what is shown. */
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  window.addEventListener('resize', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('resize', listener);
  };
};

const store = (panel: Panel, next: number | null): void => {
  sizes[panel] = next;
  try {
    if (next === null) localStorage.removeItem(KEYS[panel]);
    else localStorage.setItem(KEYS[panel], String(next));
  } catch {
    // Without storage the size just lasts for this visit.
  }
  for (const listener of listeners) listener();
};

/** The size to draw the panel at in the present window, and the limits it is held to. */
export function usePanelSize(panel: Panel): { size: number; limits: Limits } {
  const set = useSyncExternalStore(subscribe, () => sizes[panel]);
  const limits = limitsOf(panel, useSyncExternalStore(subscribe, () => windowLength(panel)));
  return { size: shownSize(set, limits), limits };
}

/**
 * Sets the size, held within the present limits. A size that is already shown changes nothing, so a click on
 * an edge, or a push at a limit, never replaces a larger size set in a larger window.
 */
export function setPanelSize(panel: Panel, next: number): void {
  const limits = limitsOf(panel, windowLength(panel));
  const held = shownSize(next, limits);
  if (held !== shownSize(sizes[panel], limits)) store(panel, held);
}

/** Back to the default size, which follows the window. */
export function resetPanelSize(panel: Panel): void {
  store(panel, null);
}
