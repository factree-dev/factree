import { useState, type FormEvent, type RefObject } from 'react';
import { isLive, type LaneView } from '../../shared/lanes.ts';
import { resumeLane, sayToLane } from '../api.ts';
import type { Attempt } from '../attempt.ts';
import { whoOf } from '../dock.ts';
import styles from './MessageBox.module.css';
import { Notice } from './Notice.tsx';

interface Props {
  /** The agent the dock shows, if any. */
  lane?: LaneView;
  /** Whether what is typed picks that agent's run back up. */
  resumable: boolean;
  /** Starts an agent that changes the spec, while no agent shown here is running. Only the Spec step has it. */
  change?: (text: string) => Promise<unknown>;
  attempt: Attempt;
  notice: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
}

type Mode = 'change' | 'resume' | 'send' | 'finished';

const BUTTON: Record<Mode, string> = { change: 'Change', resume: 'Resume', send: 'Send', finished: 'Send' };

/** The dock's one message box, with the line above it that says when an input failed. */
export function MessageBox({ lane, resumable, change, attempt, notice, inputRef }: Props) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const live = lane !== undefined && isLive(lane);
  const mode: Mode = change && !live ? 'change' : lane && resumable ? 'resume' : live ? 'send' : 'finished';
  const who = lane ? whoOf(lane).toLowerCase() : '';
  const placeholder: Record<Mode, string> = {
    change: 'Say what should change in this spec',
    resume: 'Say what to do next, or leave empty to carry on where it stopped',
    send: lane?.interrupted ? 'Say what to do next' : `Tell ${who} something. It reads it while it works.`,
    finished: 'This session has finished.',
  };
  // Only a run that is picked back up can do without words.
  const disabled = busy || mode === 'finished' || (mode !== 'resume' && draft.trim() === '');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const action = mode === 'change' ? change!(draft) : mode === 'resume' ? resumeLane(lane!.id, draft) : sayToLane(lane!.id, draft);
    setBusy(true);
    const worked = await attempt(action);
    setBusy(false);
    // What failed keeps its words, and so does what was typed meanwhile.
    if (worked) setDraft((now) => (now === draft ? '' : now));
  };

  return (
    <>
      <Notice text={notice} />
      <form className={styles.say} onSubmit={(event) => void submit(event)}>
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && event.currentTarget.blur()}
          disabled={mode === 'finished'}
          placeholder={placeholder[mode]}
          aria-label={mode === 'change' ? placeholder.change : `Message to ${who}`}
          autoComplete="off"
        />
        <button type="submit" className={styles.send} disabled={disabled}>
          {BUTTON[mode]}
        </button>
      </form>
    </>
  );
}
