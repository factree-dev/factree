import type { ScenarioView } from '../../shared/specs.ts';
import styles from './ScenarioDetail.module.css';

const HEADING: Record<ScenarioView['status'], string> = { pass: 'passed', fail: 'failed', checking: 'checking', waiting: 'waiting', unverified: 'not proven' };

/** The evidence for one scenario. What can be done about it is in the session dock. */
export function ScenarioDetail({ scenario }: { scenario: ScenarioView }) {
  return (
    <div className={styles.detail} data-status={scenario.status}>
      <div className={styles.kicker}>
        {scenario.id} · {HEADING[scenario.status]}
        {scenario.method ? ` · ${scenario.method}` : ''}
      </div>
      <div className={styles.name}>{scenario.name}</div>
      <ul className={styles.steps}>
        {scenario.steps.map((step, index) => (
          <li key={index}>{step.replaceAll('**', '')}</li>
        ))}
      </ul>
      {(scenario.expected || scenario.got) && (
        <div className={styles.compare}>
          <span className={styles.term}>Expect</span>
          <span>{scenario.expected ?? '–'}</span>
          <span className={styles.term}>Got</span>
          <span>{scenario.got ?? '–'}</span>
        </div>
      )}
      {scenario.detail && <pre className={styles.evidence}>{scenario.detail}</pre>}
    </div>
  );
}
