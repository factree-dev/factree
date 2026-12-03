import type { LaneView } from '../../shared/lanes.ts';
import type { BuildView, TaskView } from '../../shared/specs.ts';
import { taskStanding } from '../standing.ts';
import styles from './TaskRow.module.css';

interface Props {
  build: BuildView;
  task: TaskView;
  lanes: LaneView[];
  selected: boolean;
  onSelect: () => void;
}

/** One task of a build: what it is, which scenarios it covers, its repo when there are several, and where its agent stands. */
export function TaskRow({ build, task, lanes, selected, onSelect }: Props) {
  const lane = lanes.find((candidate) => candidate.id === task.laneId);
  const [words, color] = taskStanding(build, task, lanes);
  return (
    <button type="button" className={styles.row} aria-pressed={selected} onClick={onSelect} style={{ borderLeftColor: color }}>
      <div className={styles.body}>
        <div className={styles.heading}>
          <span className={styles.id}>{task.id}</span>
          <span className={styles.sep}>·</span>
          <span className={styles.name}>{task.name}</span>
          {task.repo && <span className={styles.repo}>{task.repo}</span>}
        </div>
        <div className={styles.covers}>covers {task.covers.join(', ') || 'nothing'}</div>
        {lane && (
          <div className={styles.log}>
            › {task.status === 'failed' && lane.error ? lane.error.split('\n', 1)[0] : lane.log}
            {lane.diff.files > 0 && ` · +${lane.diff.added} −${lane.diff.removed} · ${lane.diff.files} ${lane.diff.files === 1 ? 'file' : 'files'}`}
          </div>
        )}
      </div>
      <div className={styles.state} style={{ color: color === 'var(--line)' ? 'var(--muted)' : color }}>
        {words}
      </div>
    </button>
  );
}
