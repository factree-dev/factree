import { useState, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from 'react';
import { isLive, type LaneView } from '../../shared/lanes.ts';
import type { SpecView } from '../../shared/specs.ts';
import { resumeLane, sayToLane, sayToSpec } from '../api.ts';
import type { Attempt } from '../attempt.ts';
import { whoOf } from '../dock.ts';
import styles from './MessageBox.module.css';
import { Notice } from './Notice.tsx';

/** Who the box speaks to, and how. */
export interface Recipient {
  placeholder: string;
  label: string;
  button: string;
  /** Nobody there reads any more. */
  closed?: boolean;
  /** Whether it can be sent without words. */
  wordless?: boolean;
  send: (text: string) => Promise<unknown>;
}

/** A spec's conversation: whatever is typed goes to its parent. */
export const toParent = (spec: SpecView): Recipient => ({
  placeholder: `Message ${spec.title}…`,
  label: `Message to ${spec.title}`,
  button: 'Send',
  send: (text) => sayToSpec(spec.id, text),
});

/** One agent's own session. `resumable`: whether what is typed picks its run back up. */
export function toAgent(lane: LaneView, resumable: boolean): Recipient {
  const who = whoOf(lane).toLowerCase();
  const label = `Message to ${who}`;
  // Only a run that is picked back up can do without words.
  if (resumable) return { label, button: 'Resume', wordless: true, placeholder: 'Say what to do next, or leave empty to carry on where it stopped', send: (text) => resumeLane(lane.id, text) };
  const live = isLive(lane);
  const placeholder = !live ? 'This session has finished.' : lane.interrupted ? 'Say what to do next' : `Tell ${who} something. It reads it while it works.`;
  return { label, button: 'Send', closed: !live, placeholder, send: (text) => sayToLane(lane.id, text) };
}

interface Props {
  to: Recipient;
  /** What is typed. Whoever shows the box keeps it, because it may outlive the box. */
  draft: string;
  onDraft: Dispatch<SetStateAction<string>>;
  attempt: Attempt;
  notice: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
}

/** The dock's one message box, with the line above it that says when an input failed. */
export function MessageBox({ to, draft, onDraft, attempt, notice, inputRef }: Props) {
  const [busy, setBusy] = useState(false);
  const disabled = busy || to.closed || (!to.wordless && draft.trim() === '');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    setBusy(true);
    const worked = await attempt(to.send(draft));
    setBusy(false);
    // What failed keeps its words, and so does what was typed meanwhile.
    if (worked) onDraft((now) => (now === draft ? '' : now));
  };

  return (
    <>
      <Notice text={notice} />
      <form className={styles.say} onSubmit={(event) => void submit(event)}>
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && event.currentTarget.blur()}
          disabled={to.closed}
          placeholder={to.placeholder}
          aria-label={to.label}
          autoComplete="off"
        />
        <button type="submit" className={styles.send} disabled={disabled}>
          {to.button}
        </button>
      </form>
    </>
  );
}
