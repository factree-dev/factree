import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { isLive, type FeedLine, type LaneView } from '../../shared/lanes.ts';
import { cwdOf } from '../../shared/work.ts';
import { interruptLane, stopLane } from '../api.ts';
import type { Attempt } from '../attempt.ts';
import { whoOf } from '../dock.ts';
import { useKeys } from '../hooks.ts';
import { MessageBox } from './MessageBox.tsx';
import styles from './Session.module.css';

interface Props {
  /** The agent run to show. Any stage's: writing a spec, building, verifying. */
  lane: LaneView;
  attempt: Attempt;
  /** The line that says the last input failed. */
  notice: string | null;
  /** The message box's input, for the dock to put the cursor in. */
  inputRef: RefObject<HTMLInputElement | null>;
  /** What the message box starts while this run is over: a change to the spec. Only on the Spec step. */
  change?: (text: string) => Promise<unknown>;
  /** Buttons that belong to the stage showing this session, such as Discard. */
  actions?: ReactNode;
  /** Whether the message box picks this run back up. The stage says so when it knows better than `canResume`, as Plan does for a planner. */
  resumable?: boolean;
}

/** A single-agent build that is over but can be picked up again: same session, same worktree. A task of a planned build is retried instead. */
export const canResume = (lane: LaneView): boolean =>
  lane.role === 'build' && lane.taskId === undefined && !isLive(lane) && !lane.closed && lane.sessionId !== undefined;

/** A session is found only from the folder it ran in. */
export const takeOverCommand = (lane: LaneView): string | null =>
  lane.sessionId ? `cd ${quote(cwdOf(lane))} && claude --resume ${lane.sessionId}` : null;

const canInterrupt = (lane: LaneView): boolean => isLive(lane) && !lane.interrupted && lane.sessionId !== undefined;
const canTakeOver = (lane: LaneView): boolean => takeOverCommand(lane) !== null && !lane.closed;

/** Put the command that takes the session over on the clipboard. A browser that refuses is not an error worth a notice. */
const takeOver = (lane: LaneView, onCopied?: () => void): void => {
  const command = takeOverCommand(lane);
  if (!command || !canTakeOver(lane)) return;
  navigator.clipboard.writeText(command).then(onCopied, () => undefined);
};

/**
 * The session's keys, with the same guards as its buttons: I interrupts, X stops, T takes over.
 * One binder at a time: the open session binds them for its agent, the closed dock for the agent it names.
 */
export function useSessionKeys(lane: LaneView | undefined, attempt: Attempt, onCopied?: () => void): void {
  useKeys(
    lane
      ? {
          i: () => canInterrupt(lane) && attempt(interruptLane(lane.id)),
          x: () => isLive(lane) && attempt(stopLane(lane.id)),
          t: () => takeOver(lane, onCopied),
        }
      : {},
  );
}

/**
 * One agent session, whole: everything it thought, said and did, as it happens, and every way a
 * person can step in. Tell it something, cut its turn short, stop it, or take it over in a terminal.
 * What it asks is answered on the dock's cards, above it. The same panel serves every stage, and shows
 * in one place: the dock (`SessionDock.tsx`), whose bar is its heading.
 */
export function Session({ lane, attempt, notice, inputRef, change, actions, resumable }: Props) {
  const scroller = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  /** The transcript's size when it was last seen to change. */
  const seen = useRef({ width: 0, height: 0 });
  const [copied, setCopied] = useState(false);
  const live = isLive(lane);
  const command = takeOverCommand(lane);
  const who = whoOf(lane);
  const flash = () => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  useSessionKeys(lane, attempt, flash);

  // Follow the tail unless the reader has scrolled up to look at something.
  useEffect(() => {
    const list = scroller.current;
    if (list && pinned.current) list.scrollTop = list.scrollHeight;
  }, [lane.feed.length, lane.id, lane.log, lane.asks.length, lane.questions.length]);

  // And when the transcript itself gets another size: the dock's edge is dragged, the window changes.
  useEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const observer = new ResizeObserver(() => {
      seen.current = { width: list.clientWidth, height: list.clientHeight };
      if (pinned.current) list.scrollTop = list.scrollHeight;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  return (
    <section className={styles.session} aria-label={`${who}: session`}>
      <div className={styles.window}>
        <ol
          ref={scroller}
          className={styles.transcript}
          onScroll={(event) => {
            const list = event.currentTarget;
            // A scroll from before a change of size that the observer has yet to see: not the reader leaving the tail.
            if (list.clientWidth !== seen.current.width || list.clientHeight !== seen.current.height) return;
            pinned.current = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
          }}
        >
          {lane.feed.map((entry) => (
            <Entry key={entry.seq} entry={entry} running={live} />
          ))}
          {live && lane.state !== 'needs-you' && lane.log !== lane.feed.at(-1)?.text && <li className={styles.now}>{lane.log}</li>}
        </ol>
      </div>

      <MessageBox lane={lane} resumable={resumable ?? canResume(lane)} change={change} attempt={attempt} notice={notice} inputRef={inputRef} />

      <div className={styles.foot}>
        <div className={styles.actions}>
          {canInterrupt(lane) && (
            <button type="button" onClick={() => attempt(interruptLane(lane.id))} title="Cut what it is doing short and wait for your next message">
              Interrupt<span className={styles.key}>I</span>
            </button>
          )}
          {live && (
            <button type="button" onClick={() => attempt(stopLane(lane.id))} title="End this session">
              Stop<span className={styles.key}>X</span>
            </button>
          )}
          {command && canTakeOver(lane) && (
            <button type="button" onClick={() => takeOver(lane, flash)} title={command}>
              {copied ? 'Copied · paste in a terminal' : 'Take over'}
              <span className={styles.key}>T</span>
            </button>
          )}
          {actions}
        </div>
        <span className={styles.where}>
          {[lane.branch, lane.model].filter(Boolean).join(' · ')}
        </span>
      </div>
    </section>
  );
}

function Entry({ entry, running }: { entry: FeedLine; running: boolean }) {
  if (entry.kind === 'tool') {
    const pending = entry.ok === undefined && running;
    const mark = entry.ok === false ? '✗' : pending ? '…' : '';
    if (!entry.input && !entry.output) {
      return (
        <li className={styles.tool} data-ok={entry.ok}>
          <span className={styles.line}>
            {entry.text} {mark}
          </span>
        </li>
      );
    }
    return (
      <li className={styles.tool} data-ok={entry.ok}>
        <details open={entry.ok === false}>
          <summary className={styles.line}>
            {entry.text} {mark}
          </summary>
          {entry.input && <pre className={styles.io}>{entry.input}</pre>}
          {entry.output && (
            <pre className={styles.io} data-out="true">
              {entry.output}
            </pre>
          )}
        </details>
      </li>
    );
  }
  if (entry.kind === 'thought') {
    return (
      <li className={styles.thought}>
        <details>
          <summary>thinking · {entry.text.split('\n', 1)[0]!.slice(0, 90)}</summary>
          <p>{entry.text}</p>
        </details>
      </li>
    );
  }
  if (entry.kind === 'you') {
    return (
      <li className={styles.entry} data-kind="you">
        <span className={styles.sign}>{'> '}</span>
        <span className={styles.said}>{entry.text}</span>
      </li>
    );
  }
  return (
    <li className={styles.entry} data-kind={entry.kind}>
      {entry.text}
    </li>
  );
}

const quote = (value: string): string => (/^[\w./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);
