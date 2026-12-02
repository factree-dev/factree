import { useEffect, useRef, useState, type ReactNode } from 'react';
import { lanesOfSpec, type LaneView } from '../../shared/lanes.ts';
import { answerAsk, answerQuestion, buildSpec, pairLanes } from '../api.ts';
import type { Attempt } from '../attempt.ts';
import { whoOf } from '../dock.ts';
import { useKeys } from '../hooks.ts';
import type { Waiting } from '../waiting.ts';
import card from './Card.module.css';
import { NeedsYou } from './NeedsYou.tsx';
import { Radar } from './Radar.tsx';
import { SpecHold } from './SpecHold.tsx';
import styles from './WaitingCards.module.css';

interface Props {
  /** One card each, in this order. */
  waiting: Waiting[];
  /** Every agent there is, to name the other one in a collision. */
  lanes: LaneView[];
  attempt: Attempt;
}

/**
 * Everything that waits on the person, answerable right here. Drawn only by the open session dock, because it binds
 * Y, N, P and the hand-saved spec's B: no key answers a card the person cannot see.
 */
export function WaitingCards({ waiting, lanes, attempt }: Props) {
  const list = useRef<HTMLDivElement>(null);
  // One press, one request: a second press while the first is on its way does nothing.
  const sent = useRef(new Set<string>());
  useEffect(() => {
    for (const id of sent.current) if (!waiting.some((item) => item.id === id)) sent.current.delete(id);
  }, [waiting]);
  const once = (item: Waiting, action: () => Promise<unknown>) => {
    if (sent.current.has(item.id)) return;
    sent.current.add(item.id);
    void attempt(action()).then((worked) => !worked && sent.current.delete(item.id));
  };

  // The keys go to the first card of each kind, so one key never answers two requests.
  const permission = waiting.find((item) => item.kind === 'permission');
  const collision = waiting.find((item) => item.kind === 'collision');
  const hold = waiting.find((item) => item.kind === 'hold');
  const allow = (item: typeof permission, yes: boolean) => item && once(item, () => answerAsk(item.lane.id, item.ask.requestId, yes));
  const pair = (item: typeof collision) => item && once(item, () => pairLanes(item.lane.id, item.collision.collisionId));
  const build = (item: typeof hold) => item && once(item, () => buildSpec(item.specId));
  /** Act on a card by its key if its words are in view; else only bring them into view. */
  const onKey = (item: Waiting | undefined, act: () => void) => () => {
    const row = item && list.current?.children[waiting.indexOf(item)];
    if (list.current && row && inView(list.current, row)) act();
  };
  useKeys({
    y: onKey(permission, () => allow(permission, true)),
    n: onKey(permission, () => allow(permission, false)),
    p: onKey(collision, () => pair(collision)),
    // B belongs to the hold's card only while the spec waits for its one key.
    ...(hold?.hold.kind === 'key' ? { b: onKey(hold, () => build(hold)) } : {}),
  });

  if (waiting.length === 0) return null;
  const draw = (item: Waiting): ReactNode => {
    switch (item.kind) {
      case 'question':
        return <Question item={item} onAnswer={(answer) => once(item, () => answerQuestion(item.lane.id, item.question.questionId, answer))} />;
      case 'permission':
        return <NeedsYou who={whoOf(item.lane)} ask={item.ask} keyed={item === permission} onAnswer={(yes) => allow(item, yes)} />;
      case 'collision': {
        // Overlaps that hold nobody are said once, on the first card.
        const own = item.lane.specId ? lanesOfSpec(lanes, item.lane.specId) : [item.lane];
        return <Radar held={item.lane} collision={item.collision} lanes={lanes} overlapping={item === collision ? own : []} keyed={item === collision} onPair={() => pair(item)} />;
      }
      case 'hold':
        return <SpecHold specId={item.specId} hold={item.hold} onBuild={() => build(item)} />;
    }
  };
  return (
    <div ref={list} className={styles.stack} role="group" aria-label="Waiting for you">
      {waiting.map((item) => (
        <div key={item.id}>{draw(item)}</div>
      ))}
    </div>
  );
}

/** Whether a card's words (`data-words`) are inside the visible part of the list. If not, scroll them there. */
function inView(list: HTMLElement, row: Element): boolean {
  const words = (row.querySelector('[data-words]') ?? row).getBoundingClientRect();
  const top = list.getBoundingClientRect().top + list.clientTop;
  const bottom = top + list.clientHeight;
  // Words taller than the list are in view when they fill it.
  const inside = words.top >= top - 1 && words.bottom <= bottom + 1;
  const filling = words.height > list.clientHeight && words.top <= top + 1 && words.bottom >= bottom - 1;
  if (inside || filling) return true;
  // Leave room above for the card's heading where there is some.
  list.scrollTop += words.top - top - Math.min(40, Math.max(0, list.clientHeight - words.height));
  return false;
}

function Question({ item, onAnswer }: { item: Extract<Waiting, { kind: 'question' }>; onAnswer: (answer: string) => void }) {
  const [own, setOwn] = useState('');
  const { text, recommended, options = [] } = item.question;
  return (
    <div className={card.attention} role="alert">
      <div className={card.heading}>{whoOf(item.lane)} asks</div>
      <p className={card.text} data-words>
        {text}
      </p>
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
    </div>
  );
}
