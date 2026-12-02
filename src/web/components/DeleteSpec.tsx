import { useEffect, useRef, useState } from 'react';
import type { LaneView } from '../../shared/lanes.ts';
import type { SpecView } from '../../shared/specs.ts';
import { deleteSpec } from '../api.ts';
import { losses } from '../deletion.ts';
import { useModalKeys } from '../hooks.ts';
import styles from './DeleteSpec.module.css';

interface Props {
  specId: string;
  specs: SpecView[];
  lanes: LaneView[];
  onCancel: () => void;
  /** The delete was answered, or was seen to have happened: with what to tell the person. */
  onDone: (notice: string) => void;
}

/**
 * The confirmation before a spec is deleted: it names what is lost, and nothing is removed until Enter.
 * While it is open no other key on the page does anything.
 */
export function DeleteSpec({ specId, specs, lanes, onCancel, onDone }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  /** Once Enter is pressed: whether the spec was still there to delete. */
  const [sent, setSent] = useState<{ existed: boolean } | null>(null);
  // Another window may delete the spec while this is open: the lines stay as they last read.
  const exists = specs.some((spec) => spec.id === specId);
  const last = useRef<string[]>([]);
  if (exists) last.current = losses(specId, lanes);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    // Focus on the dialog itself, not a button: Enter means Delete whichever button Tab would reach first.
    element.focus();
    return () => element.close();
  }, []);

  const confirm = () => {
    if (sent) return;
    setSent({ existed: exists });
    // A refusal, or a failure while clearing up, is always said. Success is said below, as soon as it shows.
    deleteSpec(specId).catch((failure: unknown) => onDone(failure instanceof Error ? failure.message : 'That did not work.'));
  };
  // The spec leaves the list the moment the server accepts the delete; stopping its agents can take longer.
  const deleted = sent !== null && sent.existed && !exists;
  useEffect(() => {
    if (deleted) onDone(`Deleted ${specId}.`);
  }, [deleted]);
  useModalKeys({ Enter: confirm, Escape: onCancel });

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="delete-spec-title" tabIndex={-1} onCancel={(event) => event.preventDefault()}>
      <h2 id="delete-spec-title" className={styles.title}>
        Delete {specId}?
      </h2>
      <p className={styles.lede}>This removes:</p>
      <ul className={styles.list}>
        {last.current.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className={styles.keeps}>Code already merged into your branch stays. This cannot be undone.</p>
      <div className={styles.actions}>
        <button type="button" className={styles.cancel} onClick={onCancel}>
          Cancel <span className={styles.key}>Esc</span>
        </button>
        <button type="button" className={styles.delete} disabled={sent !== null} onClick={confirm}>
          {sent ? 'Deleting…' : 'Delete'} <span className={styles.key}>⏎</span>
        </button>
      </div>
    </dialog>
  );
}
