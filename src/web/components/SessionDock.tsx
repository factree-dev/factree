import { useEffect, useRef, type ReactNode } from 'react';
import { clock, isLive, type LaneView } from '../../shared/lanes.ts';
import type { Attempt } from '../attempt.ts';
import { activityOf, stateWord, whoOf } from '../dock.ts';
import { setDockOpen, useDockOpen } from '../dockOpen.ts';
import { useKeys, useNow } from '../hooks.ts';
import { usePanelSize } from '../panelSize.ts';
import { money, toneColor, toneOf } from '../tone.ts';
import { countWords, type Waiting } from '../waiting.ts';
import { NoSession } from './NoSession.tsx';
import { PanelEdge } from './PanelEdge.tsx';
import { Session, useSessionKeys } from './Session.tsx';
import styles from './SessionDock.module.css';
import { WaitingCards } from './WaitingCards.tsx';

/** What the dock shows whichever step is open. `SpecShell` works it out once and each step hands it on. */
export interface DockShared {
  /** One card each, above the session. */
  waiting: Waiting[];
  /** Every agent there is: a card may have to name one of another spec. */
  lanes: LaneView[];
  attempt: Attempt;
  /** The line that says the last input failed. */
  notice: string | null;
}

interface Props extends DockShared {
  /** The agent of what the person is looking at: the open step's, or the selected row's. */
  lane: LaneView | undefined;
  /** What the dock says when there is no such agent: a sentence beginning "No session: ". */
  none: string;
  /** Buttons that belong to the page showing this dock, such as Retry or Discard. */
  actions?: ReactNode;
  /** Passed on to the session: whether its message box picks the run back up, when the page knows better than the session does (Plan, for a planner). */
  resumable?: boolean;
  /** What the message box starts when no agent shown here is running: a change to the spec. Only on the Spec step. */
  change?: (text: string) => Promise<unknown>;
}

/**
 * The session dock: one bar at the bottom edge of the window, the same on every page that has an agent to
 * show, and the only place a session is drawn or anything is said to the factory. `L` or a click on the bar opens
 * it to the height the person gave it, or the lower half of the window; `/` does so with the cursor in its message box. Open, the bar is the
 * session's heading, with what waits on the person right under it. A page renders it as the last child of the
 * content column.
 */
export function SessionDock({ lane, none, waiting, lanes, attempt, notice, actions, resumable, change }: Props) {
  const open = useDockOpen();
  const now = useNow(lane !== undefined && isLive(lane));
  const input = useRef<HTMLInputElement>(null);
  /** The cursor goes in the next message box there is: `/` opened the dock, or a change typed here brings a new agent. */
  const toFocus = useRef(false);
  useKeys({
    l: () => setDockOpen(!open),
    '/': () => {
      if (open) return input.current?.focus();
      toFocus.current = true;
      setDockOpen(true);
    },
  });
  useEffect(() => {
    if (open && toFocus.current) input.current?.focus();
    toFocus.current = false;
  }, [open, lane?.id]);
  // The new agent's box replaces this one. Without the cursor, what the person types on would be read as keys.
  const startChange =
    change &&
    ((text: string) => {
      toFocus.current = document.activeElement === input.current;
      return change(text).catch((failure: unknown) => {
        toFocus.current = false;
        throw failure;
      });
    });
  // Open, the session binds I, X and T itself; closed, they still reach the agent the bar names.
  useSessionKeys(open ? undefined : lane, attempt);

  const activity = lane ? activityOf(lane) : '';
  const time = lane ? clock((lane.endedAt ?? now) - lane.startedAt) : '';
  const count = countWords(waiting.length);
  return (
    <DockFrame open={open}>
      <button type="button" className={styles.bar} aria-expanded={open} onClick={() => setDockOpen(!open)} title={open ? 'Close the session' : 'Open the session'}>
        {count && <span className={styles.count}>{count}</span>}
        <span className={styles.words}>
          {lane ? (
            <>
              <span className={styles.who}>
                {count && '· '}
                {whoOf(lane)} · <span style={{ color: toneColor[toneOf[lane.state]] }}>{stateWord(lane)}</span>
              </span>
              {open ? (
                <span className={styles.meta}>
                  {time} · {lane.toolCount} {lane.toolCount === 1 ? 'action' : 'actions'}
                  {lane.costUsd !== undefined ? ` · ${money(lane.costUsd)}` : ''}
                </span>
              ) : (
                <>
                  <span className={styles.clock}>· {time}</span>
                  <span className={styles.activity}>{activity && `· ${activity}`}</span>
                </>
              )}
            </>
          ) : (
            // Open, the sentence is in the body, under the cards.
            <span className={styles.none}>
              {count && '· '}
              {open ? 'Session' : none}
            </span>
          )}
        </span>
        <span className={styles.key}>L</span>
      </button>
      {open && <WaitingCards waiting={waiting} lanes={lanes} attempt={attempt} />}
      {open &&
        (lane ? (
          <Session key={lane.id} lane={lane} attempt={attempt} notice={notice} inputRef={input} change={startChange} actions={actions} resumable={resumable} />
        ) : (
          <NoSession none={none} attempt={attempt} notice={notice} inputRef={input} change={startChange} actions={actions} />
        ))}
    </DockFrame>
  );
}

/** The dock's box, its height and the edge that changes it. On its own, so that a drag renders this and not the transcript in it. */
function DockFrame({ open, children }: { open: boolean; children: ReactNode }) {
  const { size } = usePanelSize('dock');
  return (
    <aside className={styles.dock} data-open={open} style={open ? { height: size } : undefined} aria-label="Session">
      {open && <PanelEdge panel="dock" />}
      {children}
    </aside>
  );
}
