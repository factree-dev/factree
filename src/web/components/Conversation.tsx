import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type SetStateAction } from 'react';
import type { ConversationLine } from '../../shared/conversation.ts';
import { isLive, type LaneView } from '../../shared/lanes.ts';
import type { SpecView } from '../../shared/specs.ts';
import { answerQuestion, writeSpec } from '../api.ts';
import type { Attempt } from '../attempt.ts';
import { specWriterOf, whoOf } from '../dock.ts';
import { openAgent } from '../dockAgent.ts';
import { useKeys } from '../hooks.ts';
import styles from './Conversation.module.css';
import { MessageBox, toParent } from './MessageBox.tsx';
import { QuestionAnswer } from './QuestionAnswer.tsx';
import session from './Session.module.css';

/** A spec's conversation as the dock needs it. */
export interface Talk {
  spec: SpecView;
  lines: ConversationLine[];
  /** The questions the parent is looking at. */
  considering: string[];
}

interface Props extends Talk {
  /** Every agent there is: a line opens the one it is about. */
  lanes: LaneView[];
  attempt: Attempt;
  /** The line that says the last input failed. */
  notice: string | null;
  /** The message box's input, for the dock to put the cursor in. */
  inputRef: RefObject<HTMLInputElement | null>;
  /** Buttons that belong to the page showing the dock. */
  actions?: ReactNode;
}

/** Where the reader was in a spec's conversation and what they had typed: both outlive an opened session and a change of step. */
interface Place {
  draft: string;
  top: number;
  /** Following the latest line. */
  pinned: boolean;
}

const places = new Map<string, Place>();
const placeOf = (specId: string): Place => places.get(specId) ?? { draft: '', top: 0, pinned: true };
const keep = (specId: string, change: Partial<Place>): void => void places.set(specId, { ...placeOf(specId), ...change });

function useKeptDraft(specId: string) {
  const [draft, setDraft] = useState(() => placeOf(specId).draft);
  // Kept at once, not when React gets to it: a send may be answered after the box has gone.
  const set = (next: SetStateAction<string>) => {
    const value = typeof next === 'function' ? next(placeOf(specId).draft) : next;
    keep(specId, { draft: value });
    setDraft(value);
  };
  return [draft, set] as const;
}

/**
 * A spec's one conversation: what the person and the parent said, and a line for what the agents under it did.
 * What is typed goes to the parent; "Change spec" (C) hands it to a new spec writer instead. Shown only in the
 * session dock.
 */
export function Conversation({ spec, lines, considering, lanes, attempt, notice, inputRef, actions }: Props) {
  const [draft, setDraft] = useKeptDraft(spec.id);
  const [changing, setChanging] = useState(false);
  const writer = specWriterOf(spec, lanes);
  const writing = writer !== undefined && isLive(writer);

  const change = async () => {
    if (draft.trim() === '') return inputRef.current?.focus();
    if (writing || changing) return;
    const sent = draft;
    setChanging(true);
    const worked = await attempt(writeSpec(sent, spec.id));
    setChanging(false);
    if (worked) setDraft((now) => (now === sent ? '' : now));
  };
  useKeys({ c: () => void change() });

  return (
    <section className={session.session} aria-label={`Conversation: ${spec.id}`}>
      <Lines spec={spec} lines={lines} considering={considering} lanes={lanes} attempt={attempt} />
      <MessageBox to={toParent(spec)} draft={draft} onDraft={setDraft} attempt={attempt} notice={notice} inputRef={inputRef} />
      <div className={session.foot}>
        <div className={session.actions}>
          <button
            type="button"
            onClick={() => void change()}
            disabled={writing || changing}
            title={writing ? 'A spec writer is already at work: open it from its line' : 'Start a spec writer that changes the spec as the message box says'}
          >
            Change spec<span className={session.key}>C</span>
          </button>
          {actions}
        </div>
      </div>
    </section>
  );
}

function Lines({ spec, lines, considering, lanes, attempt }: Talk & { lanes: LaneView[]; attempt: Attempt }) {
  const scroller = useRef<HTMLOListElement>(null);
  /** The list's size when it was last seen to change. */
  const seen = useRef({ width: 0, height: 0 });
  // One press, one request.
  const answered = useRef(new Set<string>());
  const answer = (laneId: string, questionId: string, words: string) => {
    if (answered.current.has(questionId)) return;
    answered.current.add(questionId);
    void attempt(answerQuestion(laneId, questionId, words)).then((worked) => !worked && answered.current.delete(questionId));
  };

  /** Back where the reader was, or at the latest line if they were following it. */
  const settle = () => {
    const list = scroller.current;
    if (!list) return;
    const place = placeOf(spec.id);
    list.scrollTop = place.pinned ? list.scrollHeight : place.top;
  };
  useLayoutEffect(settle, [spec.id]);
  useEffect(() => {
    if (placeOf(spec.id).pinned) settle();
  }, [lines.length]);
  useEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const observer = new ResizeObserver(() => {
      seen.current = { width: list.clientWidth, height: list.clientHeight };
      settle();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [spec.id]);

  return (
    <div className={session.window}>
      <ol
        ref={scroller}
        className={session.transcript}
        onScroll={(event) => {
          const list = event.currentTarget;
          // A scroll from before a change of size that the observer has yet to see: not the reader moving.
          if (list.clientWidth !== seen.current.width || list.clientHeight !== seen.current.height) return;
          keep(spec.id, { top: list.scrollTop, pinned: list.scrollHeight - list.scrollTop - list.clientHeight < 32 });
        }}
      >
        {lines.length === 0 && <li className={styles.empty}>Nothing has been said or done yet.</li>}
        {lines.map((line) => {
          const lane = lanes.find((candidate) => candidate.id === line.laneId);
          const question = line.kind === 'ask' ? lane?.questions.find((open) => open.questionId === line.questionId) : undefined;
          return (
            <li key={`${line.seq}:${line.kind}`} className={styles.line} data-kind={line.kind} data-open={question !== undefined}>
              <time className={styles.time} dateTime={new Date(line.ts).toISOString()}>
                {timeOfDay(line.ts)}
              </time>
              <span className={styles.who}>{line.who}</span>
              <div className={styles.body}>
                <span className={styles.text}>{line.text}</span>
                {lane && (
                  <button type="button" className={styles.open} onClick={() => openAgent(lane.id)} aria-label={`Open the session: ${whoOf(lane)}`}>
                    open ▸
                  </button>
                )}
                {line.kind === 'ask' && line.questionId !== undefined && considering.includes(line.questionId) && <span className={styles.note}>the parent is looking at it</span>}
                {lane && question && (
                  <div className={styles.answers}>
                    <QuestionAnswer question={question} onAnswer={(words) => answer(lane.id, question.questionId, words)} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const timeOfDay = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
