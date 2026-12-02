import { clock, isLive, type LaneView } from '../../shared/lanes.ts';
import { labelOf, specKey, toneOf } from '../tone.ts';
import styles from './Lane.module.css';

interface Props {
  lane: LaneView;
  /** Every lane, to name the one a verifier is proving. */
  lanes: LaneView[];
  now: number;
  selected: boolean;
  onSelect: () => void;
}

/** One lane of the build race. Layout from docs/design/Build.dc.html. */
export function Lane({ lane, lanes, now, selected, onSelect }: Props) {
  const tone = lane.closed === 'discarded' ? 'idle' : toneOf[lane.state];
  // Says why this lane exists: which spec it builds, or whose work it is proving.
  const tag = '';
  const fraction = lane.state === 'landed' ? 1 : lane.plan && lane.plan.total > 0 ? lane.plan.done / lane.plan.total : null;
  const time = lane.state === 'landed' ? 'done' : clock((lane.endedAt ?? now) - lane.startedAt);
  const changed = lane.diff.files > 0;

  return (
    <button type="button" className={styles.lane} data-tone={tone} aria-pressed={selected} onClick={onSelect}>
      <span className={styles.number}>{lane.n}</span>
      <div className={styles.body}>
        <div className={styles.heading}>
          <span className={styles.title}>{lane.title}</span>
          {tag && <span className={styles.diff}>{tag}</span>}
          {changed && (
            <span className={styles.diff}>
              +{lane.diff.added} −{lane.diff.removed} · {lane.diff.files} {lane.diff.files === 1 ? 'file' : 'files'}
            </span>
          )}
        </div>
        <div
          className={styles.track}
          role="progressbar"
          aria-label={`Lane ${lane.n} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
        >
          {fraction === null ? (
            isLive(lane) && <div className={styles.working} />
          ) : (
            <div className={styles.fill} style={{ width: `${Math.round(fraction * 100)}%` }} />
          )}
        </div>
        <div className={styles.log}>› {lane.log}</div>
      </div>
      <div className={styles.side}>
        <div className={styles.state}>{lane.closed ?? (lane.state === 'landed' ? 'built' : labelOf[lane.state])}</div>
        <div className={styles.time}>{time}</div>
      </div>
    </button>
  );
}
