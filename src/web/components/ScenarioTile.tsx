import type { ScenarioStatus, ScenarioView } from '../../shared/specs.ts';
import styles from './ScenarioTile.module.css';

const MARK: Record<ScenarioStatus, string> = { pass: 'pass', fail: 'fail', checking: 'checking', waiting: 'waiting', unverified: '–' };

interface Props {
  scenario: ScenarioView;
  selected: boolean;
  onSelect: () => void;
}

/** One light on the board. From docs/design/Verify.dc.html. */
export function ScenarioTile({ scenario, selected, onSelect }: Props) {
  return (
    <button type="button" className={styles.tile} data-status={scenario.status} aria-pressed={selected} onClick={onSelect}>
      <div className={styles.top}>
        <span>{scenario.id}</span>
        <span>{MARK[scenario.status]}</span>
      </div>
      <div className={styles.name}>{scenario.name}</div>
      <div className={styles.method}>{scenario.method ?? (scenario.status === 'checking' ? 'the verifier is on it' : scenario.status === 'waiting' ? 'up next' : 'not proven')}</div>
    </button>
  );
}
