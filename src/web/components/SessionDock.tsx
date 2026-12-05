import { useEffect, useRef, type ReactNode } from 'react';
import type { ConversationLine } from '../../shared/conversation.ts';
import { clock, isLive, type LaneView } from '../../shared/lanes.ts';
import type { Attempt } from '../attempt.ts';
import { activityOf, latestWords, openedAgent, pickedUpIn, stateWord, whoOf } from '../dock.ts';
import { openAgent, useDockAgent } from '../dockAgent.ts';
import { setDockOpen, useDockOpen } from '../dockOpen.ts';
import { useKeys, useNow } from '../hooks.ts';
import { usePanelSize } from '../panelSize.ts';
import { money, toneColor, toneOf } from '../tone.ts';
import { countWords, type Waiting } from '../waiting.ts';
import { Conversation, type Talk } from './Conversation.tsx';
import { toAgent, toParent } from './MessageBox.tsx';
import { PanelEdge } from './PanelEdge.tsx';
import { Session, useSessionKeys } from './Session.tsx';
import session from './Session.module.css';
import styles from './SessionDock.module.css';
import { WaitingCards } from './WaitingCards.tsx';

/** What the dock of a spec's page shows whichever step is open. `SpecShell` works it out once and each step hands it on. */
export interface DockShared {
  /** One card each, above the conversation. */
  waiting: Waiting[];
  /** Every agent there is: a card may have to name one of another spec. */
  lanes: LaneView[];
  attempt: Attempt;
  /** The line that says the last input failed. */
  notice: string | null;
  /** The spec's one conversation. */
  talk: Talk;
}

type Props = Omit<DockShared, 'talk'> & {
  /** Buttons that belong to the page showing this dock, such as Retry or Discard. */
  actions?: ReactNode;
} & (
    | { talk: Talk; lane?: never }
    /** Home, where a spec being written has no file yet: its conversation so far, and the writer to talk to. */
    | { talk?: never; lane: LaneView; lines: ConversationLine[] }
  );

/**
 * The session dock: one bar at the bottom edge of the window, and the only place a conversation or a session is
 * drawn or anything is said to the factory. On a spec's page it shows the spec's conversation, the same on every
 * step, until an agent is opened from one of its lines; Esc goes back. `L` or a click on the bar opens it to the
 * height the person gave it, or the lower half of the window; `/` does so with the cursor in its message box. Open,
 * the bar is the heading, with what waits on the person right under it. A page renders it as the last child of the
 * content column.
 */
export function SessionDock(props: Props) {
  const { talk, waiting, lanes, attempt, notice, actions } = props;
  const open = useDockOpen();
  /** Whose conversation: the spec's, or that of a spec being written, which is its writer's until it names one. */
  const place = talk ? talk.spec.id : `new:${props.lane!.id}`;
  const lines = talk ? talk.lines : props.lines!;
  const openedId = useDockAgent(place);
  // A writer whose conversation is gone (it ended without a spec) has only its own session to show.
  const opened = talk ? openedAgent(talk.spec, lanes, openedId) : openedId === props.lane!.id || lines.length === 0 ? props.lane : undefined;
  /** The agent whose session is shown; none while the conversation is. */
  const shown = opened;
  const backToTalk = shown !== undefined && lines.length > 0;
  const now = useNow(shown !== undefined && isLive(shown));
  const input = useRef<HTMLInputElement>(null);
  /** The cursor goes in the message box that `/` opened the dock for. */
  const toFocus = useRef(false);
  useKeys({
    l: () => setDockOpen(!open),
    '/': () => {
      if (open) return input.current?.focus();
      toFocus.current = true;
      setDockOpen(true);
    },
    ...(open && backToTalk ? { Escape: () => openAgent(null) } : {}),
  });
  useEffect(() => {
    if (open && toFocus.current) input.current?.focus();
    toFocus.current = false;
  }, [open]);
  // Open, the session binds I, X and T itself; closed, they still reach the agent the bar names.
  useSessionKeys(open ? undefined : shown, attempt);

  const activity = shown ? activityOf(shown) : latestWords(lines);
  const time = shown ? clock((shown.endedAt ?? now) - shown.startedAt) : '';
  const count = countWords(waiting.length);
  return (
    <DockFrame open={open} label={shown ? 'Session' : 'Conversation'}>
      <button type="button" className={styles.bar} aria-expanded={open} onClick={() => setDockOpen(!open)} title={open ? 'Close the dock' : 'Open the dock'}>
        {count && <span className={styles.count}>{count}</span>}
        <span className={styles.words}>
          <span className={styles.who}>
            {count && '· '}
            {shown ? (
              <>
                {whoOf(shown)} · <span style={{ color: toneColor[toneOf[shown.state]] }}>{stateWord(shown)}</span>
              </>
            ) : (
              `Conversation · ${talk ? talk.spec.id : 'new spec'}`
            )}
          </span>
          {open ? (
            shown && (
              <span className={styles.meta}>
                {time} · {shown.toolCount} {shown.toolCount === 1 ? 'action' : 'actions'}
                {shown.costUsd !== undefined ? ` · ${money(shown.costUsd)}` : ''}
              </span>
            )
          ) : (
            <>
              {shown && <span className={styles.clock}>· {time}</span>}
              <span className={styles.activity}>{activity && `· ${activity}`}</span>
            </>
          )}
        </span>
        <span className={styles.key}>L</span>
      </button>
      {open && <WaitingCards waiting={waiting} lanes={lanes} attempt={attempt} />}
      {open &&
        (shown ? (
          <Session
            key={shown.id}
            lane={shown}
            attempt={attempt}
            notice={notice}
            inputRef={input}
            resumable={talk && pickedUpIn(talk.spec, shown)}
            actions={
              <>
                {backToTalk && (
                  <button type="button" onClick={() => openAgent(null)} title="Close this session and go back to the conversation">
                    ← Conversation<span className={session.key}>Esc</span>
                  </button>
                )}
                {actions}
              </>
            }
          />
        ) : (
          <Conversation
            key={place}
            place={place}
            label={talk ? talk.spec.id : props.lane!.title}
            lines={lines}
            considering={talk?.considering ?? []}
            to={talk ? toParent(talk.spec) : toAgent(props.lane!, false)}
            spec={talk?.spec}
            lanes={lanes}
            attempt={attempt}
            notice={notice}
            inputRef={input}
            actions={actions}
          />
        ))}
    </DockFrame>
  );
}

/** The dock's box, its height and the edge that changes it. On its own, so that a drag renders this and not the transcript in it. */
function DockFrame({ open, label, children }: { open: boolean; label: string; children: ReactNode }) {
  const { size } = usePanelSize('dock');
  return (
    <aside className={styles.dock} data-open={open} style={open ? { height: size } : undefined} aria-label={label}>
      {open && <PanelEdge panel="dock" />}
      {children}
    </aside>
  );
}
