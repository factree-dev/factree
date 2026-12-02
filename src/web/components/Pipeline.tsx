import type { LaneView } from '../../shared/lanes.ts';
import type { SpecView } from '../../shared/specs.ts';
import { standing } from '../standing.ts';
import styles from './Pipeline.module.css';

/** One spec's four steps, Spec → Plan → Build → Verify: each says where the spec stands there, and links to it. */
export function Pipeline({ spec, lanes, current }: { spec: SpecView; lanes: LaneView[]; current?: string }) {
  return (
    <ol className={styles.pipeline} aria-label={`Where ${spec.title} stands`}>
      {standing(spec, lanes).map((station) => (
        <li key={station.key} className={styles.station} data-current={station.key === current}>
          <a href={station.href} className={styles.link} aria-current={station.key === current ? 'step' : undefined}>
            <span className={styles.bar} style={{ background: station.color }} />
            <span className={styles.name}>
              {station.key} {station.name}
            </span>
            <span className={styles.text}>{station.text}</span>
          </a>
        </li>
      ))}
    </ol>
  );
}
