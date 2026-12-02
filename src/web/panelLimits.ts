// How small and how large the sidebar and the session dock may be in a window of a given size, and the size
// each has until the person sets one. Pure: no window, no storage. The size the person set is in panelSize.ts.

export type Panel = 'sidebar' | 'dock';

/** In pixels. `initial` is the default size, always within `min` and `max`. */
export interface Limits {
  min: number;
  max: number;
  initial: number;
}

const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 480;
const SIDEBAR_INITIAL = 256;

/** `--top-bar-height` in theme.css, again here because this file runs without a browser. Change the two together. */
const TOP_BAR_HEIGHT = 58;
const DOCK_MIN = 260;
/** What a dock at its tallest leaves of the window: the top bar and some of the page. */
const DOCK_LEAVES = 160;

const sidebarLimits = (windowWidth: number): Limits => {
  const max = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, windowWidth / 2));
  return { min: SIDEBAR_MIN, max, initial: Math.min(SIDEBAR_INITIAL, max) };
};

const dockLimits = (windowHeight: number): Limits => {
  // Half the window. In a low one, enough for the message box, but never over the top bar.
  const initial = Math.max(windowHeight / 2, Math.min(windowHeight - TOP_BAR_HEIGHT, DOCK_MIN));
  // Too low a window to hold both limits: the default is the only size.
  if (windowHeight < DOCK_MIN + DOCK_LEAVES) return { min: initial, max: initial, initial };
  return { min: DOCK_MIN, max: windowHeight - DOCK_LEAVES, initial };
};

/** `windowLength` is the window's width for the sidebar and its height for the dock. */
export const limitsOf = (panel: Panel, windowLength: number): Limits => (panel === 'sidebar' ? sidebarLimits(windowLength) : dockLimits(windowLength));

/** The size to draw: the one the person set, held within the limits, or the default when they set none. */
export const shownSize = (set: number | null, limits: Limits): number => (set === null ? limits.initial : Math.min(limits.max, Math.max(limits.min, set)));

/** A size as the browser stored it. Anything but a finite number above 0 counts as none. */
export const parseSize = (raw: string | null): number | null => {
  const size = Number(raw ?? '');
  return Number.isFinite(size) && size > 0 ? size : null;
};
