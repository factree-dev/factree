import type { SpecHold as Hold } from '../standing.ts';
import card from './Card.module.css';
import styles from './SpecHold.module.css';

interface Props {
  specId: string;
  hold: Hold;
  onBuild: () => void;
}

/**
 * What the spec itself waits on a person for: its one key when it was saved by hand, or whatever holds it
 * back from being ready. The only place on a spec's page that approves it.
 */
export function SpecHold({ specId, hold, onBuild }: Props) {
  return (
    <div className={card.attention} role="alert">
      <div className={card.label}>Needs you</div>
      <p className={card.text} data-words>
        {hold.kind === 'not-ready' ? `Not ready: ${hold.blocker}` : 'Saved by hand, so it waits for one key.'}
      </p>
      <div className={card.actions}>
        {hold.kind === 'not-ready' ? (
          <a className={`${card.quiet} ${styles.link}`} href={`#/spec/${encodeURIComponent(specId)}`}>
            Open the spec<span className={card.key}>1</span>
          </a>
        ) : (
          <button type="button" className={card.primary} onClick={onBuild}>
            Build<span className={card.key}>B</span>
          </button>
        )}
      </div>
    </div>
  );
}
