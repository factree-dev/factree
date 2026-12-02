import type { Collision, LaneView } from '../../shared/lanes.ts';
import { whoOf } from '../dock.ts';
import card from './Card.module.css';
import styles from './Radar.module.css';

interface Props {
  /** The agent that waits, and the collision that holds it. */
  held: LaneView;
  collision: Collision;
  /** Every agent there is, to name the other one. */
  lanes: LaneView[];
  /** The agents whose overlaps (collisions that hold nobody) this card also says. */
  overlapping: LaneView[];
  onPair: () => void;
  /** Whether P pairs this card's agents: only the first of its kind. */
  keyed: boolean;
}

/** The other agent of a collision, as seen from this one: named with its spec when that is another one. */
function otherOf(lane: LaneView, collision: Collision, lanes: LaneView[]): string {
  const other = lanes.find((candidate) => candidate.id === collision.withLaneId);
  if (!other) return 'Another agent';
  return other.specId && other.specId !== lane.specId ? `${whoOf(other)} of ${other.specId}` : whoOf(other);
}

/** Two agents, one file. Caught before the second edit happens. */
export function Radar({ held, collision, lanes, overlapping, onPair, keyed }: Props) {
  const overlaps = overlapping.flatMap((lane) => lane.collisions.filter((candidate) => !candidate.held).map((overlap) => ({ lane, overlap })));
  return (
    <div className={card.attention} role="alert">
      <div className={card.label}>Collision radar</div>
      <p className={card.text} data-words>
        {otherOf(held, collision, lanes)} is editing <span className={card.mono}>{collision.file}</span>. {whoOf(held)} waits until it lands, then builds on its work.
      </p>
      <div className={card.actions}>
        <button type="button" className={card.primary} onClick={onPair}>
          Let them pair{keyed && <span className={card.key}>P</span>}
        </button>
        <span className={styles.default}>or leave it queued</span>
      </div>
      {overlaps.map(({ lane, overlap }) => (
        <p key={overlap.collisionId} className={card.text}>
          {otherOf(lane, overlap, lanes)} and {whoOf(lane).replace(/^T/, 't')} have both changed <span className={card.mono}>{overlap.file}</span>. Expect a merge conflict.
        </p>
      ))}
    </div>
  );
}
