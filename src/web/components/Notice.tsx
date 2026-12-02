import styles from './Notice.module.css';

/** The one line that says an input could not be carried out. */
export function Notice({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className={styles.notice} role="alert">
      {text}
    </p>
  );
}
