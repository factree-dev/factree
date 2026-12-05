import styles from './KeyHints.module.css';

export const PLAN_HINTS = ['Y/N answer', 'L dock', '/ message', 'C change spec', 'I interrupt', 'X stop', 'T take over', 'Esc conversation', '1 spec', '3 build', 'D delete', '[ ] prev · next spec'];
export const BUILD_HINTS = ['J/K tasks', 'R retry or resume', 'Y/N answer', 'L dock', '/ message', 'C change spec', 'I interrupt', 'X stop', 'T take over', 'Esc conversation', 'Z discard', '2 plan', '4 verify', 'D delete', '[ ] prev · next spec'];
export const VERIFY_HINTS = ['J/K scenarios', 'B send back', 'V verify again', 'L dock', '/ message', 'C change spec', 'I interrupt', 'X stop', 'T take over', 'Esc conversation', '3 build', 'D delete', '[ ] prev · next spec'];
export function KeyHints({ hints }: { hints: string[] }) {
  return (
    <div className={styles.hints}>
      {hints.map((hint) => (
        <span key={hint} className={styles.hint}>
          {hint}
        </span>
      ))}
    </div>
  );
}
