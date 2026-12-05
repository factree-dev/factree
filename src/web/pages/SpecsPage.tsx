import { useEffect, useRef, useState } from 'react';
import { specFile } from '../../shared/home.ts';
import { clock, isLive, type LaneView } from '../../shared/lanes.ts';
import type { ConversationsState } from '../../shared/conversation.ts';
import type { SpecView } from '../../shared/specs.ts';
import { writeSpec } from '../api.ts';
import { useAttempt } from '../attempt.ts';
import { Composer } from '../components/Composer.tsx';
import { KeyHints } from '../components/KeyHints.tsx';
import { SessionDock } from '../components/SessionDock.tsx';
import { homeWriters, writerLines } from '../dock.ts';
import { setDockOpen } from '../dockOpen.ts';
import type { Connection } from '../hooks.ts';
import { useKeys, useNow } from '../hooks.ts';
import { waitingOf } from '../waiting.ts';
import styles from './SpecsPage.module.css';

const HINTS = ['N new spec', 'J/K specs being written', 'L conversation', '/ message', 'I interrupt', 'X stop', 'T take over'];

/** What a writer is waiting on a person for: one name per open question or permission request. */
const openAsks = (lane: LaneView): string[] => [...lane.questions.map((question) => `q:${question.questionId}`), ...lane.asks.map((ask) => `a:${ask.requestId}`)];

interface Props {
  repo: string;
  specs: SpecView[];
  lanes: LaneView[];
  conversations: ConversationsState;
  connection: Connection;
  /** Something that just happened elsewhere and is worth saying here: "Deleted link-report." */
  said: string | null;
}

/** Home: where a new spec starts, from a sentence. The specs themselves are in the sidebar. */
export function SpecsPage({ repo, specs, lanes, conversations, connection, said }: Props) {
  const composer = useRef<HTMLInputElement>(null);
  const { attempt, notice } = useAttempt();

  // Specs being written that have no file yet, and the last attempt if it failed, in the order they started.
  // The newest is the selected one until the person picks another; the dock holds the selected one's session.
  const writing = homeWriters(lanes);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = writing.find((lane) => lane.id === picked) ?? writing.at(-1);
  const now = useNow(writing.some(isLive));
  const move = (by: number) => {
    if (!selected) return;
    const next = writing[writing.indexOf(selected) + by];
    if (next) setPicked(next.id);
  };
  useKeys({ n: () => composer.current?.focus(), '+': () => composer.current?.focus(), j: () => move(1), k: () => move(-1) });

  // The answer is given in the dock, so a question must not sit behind a closed dock: a writer that
  // asks something it had not asked before becomes the selected one and the dock opens. Once per question, so
  // a person who closes the dock again is left alone.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const asking = writing.findLast((lane) => openAsks(lane).some((ask) => !seen.current.has(ask)));
    for (const lane of writing) for (const ask of openAsks(lane)) seen.current.add(ask);
    if (!asking) return;
    setPicked(asking.id);
    setDockOpen(true);
  }, [writing]);

  return (
    <>
      <main className={styles.main}>
        <div className={styles.kicker}>{repo}</div>
        {said && (
          <p className={styles.said} role="status">
            {said}
          </p>
        )}
        <h1 className={styles.headline}>What do you want built?</h1>
        <p className={styles.lede}>
          Everything starts as a spec. A planner splits it into tasks, agents build them in parallel, and one more agent that never saw the build proves each scenario. Nothing waits for you unless a question is open. A proved build ends in a pull request; merging it is yours, on GitHub.
        </p>

        <div className={styles.composer}>
          <Composer inputRef={composer} placeholder="Describe what you want built. One sentence is enough." action="Write spec" onStart={async (request) => void (await writeSpec(request))} />
        </div>

        {writing.length > 0 && (
          <section aria-label="Specs being written" className={styles.writers}>
            {writing.map((lane) => (
              <button key={lane.id} type="button" className={styles.writing} data-failed={lane.state === 'failed'} data-selected={lane === selected} aria-pressed={lane === selected} onClick={() => setPicked(lane.id)}>
                <span className={styles.writingHead}>
                  <span className={styles.label}>
                    {lane.state === 'failed' ? 'Could not write the spec' : lane.state === 'needs-you' ? 'Writing a spec · waiting for your answer' : 'Writing a spec'}
                  </span>
                  <span className={styles.clock}>{clock((lane.endedAt ?? now) - lane.startedAt)}</span>
                </span>
                <span className={styles.writingTitle}>{lane.title}</span>
              </button>
            ))}
          </section>
        )}

        {specs.length === 0 && writing.length === 0 && connection === 'live' && (
          <div className={styles.empty}>
            <b>No specs yet.</b> Type what you want in the box above. Claude reads your code, asks you at most three questions here, and writes{' '}
            <code>{specFile('<name>')}</code> in your repo, where git ignores it. You can also run <code>/factree:spec</code> in Claude Code, or write the file by hand.
          </div>
        )}

        {writing.length > 0 && (
          <div className={styles.hints}>
            <KeyHints hints={HINTS} />
          </div>
        )}
      </main>
      {selected && <SessionDock waiting={waitingOf([selected])} lanes={lanes} attempt={attempt} notice={notice} lane={selected} lines={writerLines(conversations, selected)} />}
    </>
  );
}
