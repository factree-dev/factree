import type { ReactNode, RefObject } from 'react';
import type { Attempt } from '../attempt.ts';
import { MessageBox } from './MessageBox.tsx';
import styles from './NoSession.module.css';
import { Notice } from './Notice.tsx';
import session from './Session.module.css';

interface Props {
  /** A sentence beginning "No session: ". */
  none: string;
  change?: (text: string) => Promise<unknown>;
  attempt: Attempt;
  notice: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
  /** The step's own buttons. */
  actions?: ReactNode;
}

/** The open dock's body on a step that has no agent: why, and what can be said or done all the same. */
export function NoSession({ none, change, attempt, notice, inputRef, actions }: Props) {
  return (
    <section className={session.session} aria-label="No session">
      <p className={styles.none}>{none}</p>
      {change ? <MessageBox resumable={false} change={change} attempt={attempt} notice={notice} inputRef={inputRef} /> : <Notice text={notice} />}
      {actions && (
        <div className={session.foot}>
          <div className={session.actions}>{actions}</div>
        </div>
      )}
    </section>
  );
}
