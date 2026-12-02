import type { SpecProblem } from '../../shared/events.ts';
import type { ScenarioView } from '../../shared/specs.ts';
import styles from './ScenarioCard.module.css';

const STEP = /^\*\*(GIVEN|WHEN|THEN|AND|BUT)\*\*\s*(.*)$/i;

/** One scenario, read like a story, with whatever the linter found. From docs/design/Spec.dc.html. */
export function ScenarioCard({ scenario, problems }: { scenario: ScenarioView; problems: SpecProblem[] }) {
  const vague = problems.filter((problem) => problem.kind === 'vague').length;
  const errors = problems.filter((problem) => problem.level === 'error').length;
  const tag = errors > 0 ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : vague > 0 ? `${vague} vague ${vague === 1 ? 'word' : 'words'}` : problems.length > 0 ? 'check' : 'clear';
  return (
    <article className={styles.card}>
      <div className={styles.head}>
        <span className={styles.id}>{scenario.id}</span>
        <span className={styles.name}>{scenario.name}</span>
        <span className={styles.tag} data-tone={errors > 0 ? 'error' : problems.length > 0 ? 'warn' : 'clear'}>
          {tag}
        </span>
      </div>
      <div className={styles.steps}>
        {scenario.steps.map((step, index) => {
          const parts = STEP.exec(step);
          return [
            <span key={`k${index}`} className={styles.word}>
              {parts?.[1]?.toUpperCase() ?? ''}
            </span>,
            <span key={`v${index}`}>{parts?.[2] ?? step}</span>,
          ];
        })}
      </div>
      {problems.map((problem) => (
        <div key={problem.message} className={styles.lint} data-level={problem.level}>
          {problem.message}
        </div>
      ))}
    </article>
  );
}
