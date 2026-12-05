import { useState } from 'react';
import type { PendingQuestion } from '../../shared/lanes.ts';
import card from './Card.module.css';
import styles from './QuestionAnswer.module.css';

/** Every way to answer an agent's question: what it recommends, its options, or your own words. */
export function QuestionAnswer({ question, onAnswer }: { question: PendingQuestion; onAnswer: (answer: string) => void }) {
  const [own, setOwn] = useState('');
  const { recommended, options = [] } = question;
  return (
    <>
      <div className={card.actions}>
        {recommended && (
          <button type="button" className={card.primary} onClick={() => onAnswer(recommended)}>
            {recommended}
            <span className={card.key}>recommended</span>
          </button>
        )}
        {options.map((option) => (
          <button key={option} type="button" className={card.quiet} onClick={() => onAnswer(option)}>
            {option}
          </button>
        ))}
      </div>
      <form
        className={styles.own}
        onSubmit={(event) => {
          event.preventDefault();
          if (own.trim()) onAnswer(own);
        }}
      >
        <input
          value={own}
          onChange={(event) => setOwn(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && event.currentTarget.blur()}
          placeholder="Or answer in your own words"
          aria-label="Your own answer"
        />
        <button type="submit" className={card.quiet} disabled={own.trim() === ''}>
          Answer
        </button>
      </form>
    </>
  );
}
