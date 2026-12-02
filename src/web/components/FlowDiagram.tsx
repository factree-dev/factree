import type { FlowStep } from '../../shared/events.ts';
import styles from './FlowDiagram.module.css';

/**
 * The spec's flow block, drawn: each state once, with the steps leaving it.
 * Dashed amber means no scenario proves that step yet.
 */
export function FlowDiagram({ flow }: { flow: FlowStep[] }) {
  const states = [...new Set(flow.flatMap((step) => [step.from, step.to]))];
  const reached = new Set(flow.filter((step) => step.scenarios.length > 0).map((step) => step.to));
  const start = flow[0]?.from;
  return (
    <div className={styles.flow}>
      {states.map((state) => {
        const leaving = flow.filter((step) => step.from === state);
        const proven = state === start || reached.has(state);
        return (
          <div key={state} className={styles.group}>
            <span className={styles.state} data-proven={proven} title={proven ? undefined : 'No scenario reaches this state yet'}>
              {state}
              {proven ? '' : '?'}
            </span>
            {leaving.map((step, index) => (
              <div key={index} className={styles.step} data-gap={step.scenarios.length === 0}>
                <span className={styles.arrow}>↳</span>
                <span className={styles.action}>{step.action || 'then'}</span>
                <span className={styles.arrow}>→</span>
                <span className={styles.to}>{step.to}</span>
                <span className={styles.proof}>{step.scenarios.length > 0 ? step.scenarios.join(' ') : 'no scenario'}</span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
