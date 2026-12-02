import { useState, type FormEvent, type RefObject } from 'react';
import styles from './Composer.module.css';

interface Props {
  inputRef: RefObject<HTMLInputElement | null>;
  onStart: (prompt: string) => Promise<void>;
  placeholder?: string;
  /** The button's words. */
  action?: string;
}

/** Type a sentence, press Enter, something starts. */
export function Composer({ inputRef, onStart, placeholder = 'What should a lane build? One sentence is enough.', action = 'Start lane' }: Props) {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || prompt.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      await onStart(prompt);
      setPrompt('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not start the lane.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={styles.composer} onSubmit={submit}>
      <span className={styles.plus} aria-hidden="true">
        +
      </span>
      <input
        ref={inputRef}
        className={styles.input}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => event.key === 'Escape' && event.currentTarget.blur()}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete="off"
      />
      <button className={styles.start} type="submit" disabled={busy || prompt.trim() === ''}>
        {busy ? 'Starting…' : action}
      </button>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
