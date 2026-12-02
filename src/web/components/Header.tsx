import type { Connection } from '../hooks.ts';
import styles from './Header.module.css';

interface Props {
  repo: string;
  connection: Connection;
  /** How many agents wait on a person, and where the first of them can be answered. */
  waiting: number;
  waitingHref: string;
  /** The person followed that link. */
  onFollowWaiting: () => void;
  spend: string;
}

export function Header({ repo, connection, waiting, waitingHref, onFollowWaiting, spend }: Props) {
  return (
    <header className={styles.header}>
      <a className={styles.brand} href="#/">
        <img src="/logo.svg" width={24} height={24} alt="" />
        factree
      </a>
      <div className={styles.status}>
        {waiting > 0 && (
          <a className={styles.waiting} href={waitingHref} onClick={onFollowWaiting}>
            {waiting === 1 ? '1 needs you' : `${waiting} need you`} →
          </a>
        )}
        <span className={styles.dot} data-connection={connection} title={connection} />
        <span>{repo}</span>
        <span className={styles.chip} title="Spent by agents so far">
          {spend}
        </span>
      </div>
    </header>
  );
}
