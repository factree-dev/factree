import type { PendingAsk } from '../../shared/lanes.ts';
import card from './Card.module.css';

interface Props {
  /** The agent that asks: "The planner". */
  who: string;
  ask: PendingAsk;
  onAnswer: (allow: boolean) => void;
  /** Whether Y and N answer this card: only the first of its kind. */
  keyed: boolean;
}

/** An agent is blocked on a human decision. Amber means you. */
export function NeedsYou({ who, ask, onAnswer, keyed }: Props) {
  return (
    <div className={card.attention} role="alert">
      <div className={card.label}>Needs you</div>
      <div data-words>
        <p className={card.text}>
          {who} wants to use <b>{ask.tool}</b>:
        </p>
        <p className={`${card.text} ${card.mono}`}>{ask.summary}</p>
        {ask.reason && <p className={card.text}>Why it asks: {ask.reason}</p>}
      </div>
      <div className={card.actions}>
        <button type="button" className={card.primary} onClick={() => onAnswer(true)}>
          Allow{keyed && <span className={card.key}>Y</span>}
        </button>
        <button type="button" className={card.quiet} onClick={() => onAnswer(false)}>
          Deny{keyed && <span className={card.key}>N</span>}
        </button>
      </div>
    </div>
  );
}
