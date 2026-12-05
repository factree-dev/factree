import { useState } from 'react';
import { isPlanning, planIsReady } from '../../shared/build.ts';
import { clock, isLive, type LaneView } from '../../shared/lanes.ts';
import { isApproved, score, type SpecView } from '../../shared/specs.ts';
import { discardLane, resumeLane, retryTask } from '../api.ts';
import { BUILD_HINTS, KeyHints } from '../components/KeyHints.tsx';
import { Lane } from '../components/Lane.tsx';
import { canResume } from '../components/Session.tsx';
import { SessionDock, type DockShared } from '../components/SessionDock.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { useKeys, useNow } from '../hooks.ts';
import { branchesOf, buildStanding, isOffered, pullRequests, soloOf, unopened, wholeBuild } from '../standing.ts';
import styles from './BuildStep.module.css';

/**
 * Step 3. Build: one agent per task of the plan, each in its own copy of the repo (or of every repo), their work
 * combined into one build. Below them, any single-agent fix sent back from Verify. The selected row is what the
 * dock's buttons act on; each agent's session opens from its line in the dock's conversation.
 */
export function BuildStep({ spec, lanes, dock }: { spec: SpecView; lanes: LaneView[]; dock: DockShared }) {
  /** The selected row: `task:<id>` or `lane:<id>`. */
  const [chosen, setChosen] = useState<string | null>(null);
  const { attempt } = dock;

  const build = spec.build;
  const tasks = build?.tasks ?? [];
  // Single agents building the whole spec, newest first: fixes sent back from Verify.
  const fixes = lanes.filter((lane) => lane.specId === spec.id && lane.role === 'build' && lane.taskId === undefined).reverse();
  const solo = soloOf(spec, lanes);
  const rows = [...tasks.map((task) => `task:${task.id}`), ...fixes.map((lane) => `lane:${lane.id}`)];
  // Unless a row was picked: the newest fix, else the task that most needs a look.
  const first = solo ? `lane:${solo.id}` : (tasks.find((task) => task.status === 'failed' || task.status === 'stopped') ?? tasks.find((task) => task.status === 'building') ?? tasks[0]);
  const selected = chosen !== null && rows.includes(chosen) ? chosen : typeof first === 'string' ? first : first ? `task:${first.id}` : (rows[0] ?? null);
  const task = tasks.find((candidate) => `task:${candidate.id}` === selected);
  const shown = task ? lanes.find((lane) => lane.id === task.laneId) : fixes.find((lane) => `lane:${lane.id}` === selected);

  const live = lanes.filter((lane) => lane.specId === spec.id && lane.role === 'build' && isLive(lane));
  const now = useNow(live.length > 0);
  const approved = isApproved(spec);
  const planning = isPlanning(spec);
  const whole = wholeBuild(spec, lanes);
  const { passed, total } = score(spec);
  const proved = total > 0 && passed === total && !spec.verifying;
  const several = spec.plan?.tasks.some((each) => each.repo) ?? false;
  const copy = several ? 'each in its own copy of every repo and changing one of them' : 'each in its own copy of the repo';
  const opens = several ? 'a pull request opens by itself in each repo the build changed' : 'a pull request opens by itself';
  const { lines } = pullRequests(spec);
  const opened = `${lines.length === 1 ? `pull request ${lines[0]!.name} is open for it. Merging it` : `pull requests ${lines.map((line) => line.name).join(', ')} are open for it. Merging them`} there is yours.`;
  const whyNone = [...(spec.prSkipped ? [spec.prSkipped] : []), ...spec.prFailures.map(({ repo, reason }) => `${repo}: ${reason}`)].join('; ');
  /** Where a build that is not in the person's branch can be found, and how it gets there: Factree merges nothing. */
  const reach = (lane: LaneView) =>
    isOffered(spec)
      ? [`Every scenario is proved and ${opened}`, ...unopened(spec)].join(' ')
      : proved
        ? `Every scenario is proved, but no pull request was opened${whyNone && `: ${whyNone}`}. The build is on ${lane.repos ? `${branchesOf(lane)}: merge it` : `the branch ${lane.branch || 'of its worktree'}: merge that branch`} yourself.`
        : `Not in your branch yet: it is on ${branchesOf(lane) || 'its own branch'}. When every scenario is proved, ${opens}.`;
  const specHref = `#/spec/${encodeURIComponent(spec.id)}`;

  const step = (delta: number) => {
    const index = rows.indexOf(selected ?? '');
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + delta))];
    if (next) setChosen(next);
  };
  const discardable = shown && !isLive(shown) && !shown.closed ? shown : undefined;
  const resumable = shown && shown.state !== 'landed' && canResume(shown) ? shown : undefined;
  useKeys({
    j: () => step(1),
    k: () => step(-1),
    // A task is retried, alone; a single-agent build that stopped short is resumed where it was.
    r: () => (task ? attempt(retryTask(spec.id, task.id)) : resumable && attempt(resumeLane(resumable.id))),
    // D deletes the spec, on every step; discarding one build is Z.
    z: () => discardable && attempt(discardLane(discardable.id)),
  });

  const [words] = buildStanding(spec, lanes);
  const detail = solo
    ? isLive(solo)
      ? `${solo.log} · One agent, sent back from Verify to fix a red scenario on top of the build. The verifier runs again when it lands.`
      : solo.state === 'landed'
        ? `Fixed in ${clock((solo.endedAt ?? now) - solo.startedAt)}: ${solo.diff.files} ${solo.diff.files === 1 ? 'file' : 'files'} changed, +${solo.diff.added} −${solo.diff.removed}. ${
            solo.closed === 'merged' ? 'Merged into your branch.' : solo.closed === 'discarded' ? 'Discarded.' : reach(solo)
          }`
        : `${solo.error ?? 'It did not finish.'} Resume it (R), or send the scenario back again from Verify.`
    : !build
      ? !approved
        ? `Nothing is planned or built yet. A planner starts when the spec is approved; build agents then start by themselves.${spec.blocker ? ` Not ready: ${spec.blocker}` : ''}`
        : planning
          ? 'A planner is splitting the spec into tasks. When its plan is ready, the build agents start by themselves.'
          : planIsReady(spec)
            ? `The plan is ready. One agent per task starts by itself, ${copy}. Your checkout is not touched.`
            : 'Waits for a plan. A plan splits the spec into tasks; the build agents then start by themselves.'
      : whole
        ? `Every task's work is combined on ${branchesOf(whole) || 'one branch'}. ${
            whole.closed === 'merged' ? 'Merged into your branch.' : whole.closed === 'discarded' ? 'Discarded.' : isOffered(spec) || proved ? reach(whole) : `The verifier started by itself. When every scenario is proved, ${opens}. Not in your branch yet.`
          }`
        : `Started by the plan, by itself. One agent per task, ${copy}: a task starts when the tasks it depends on have landed and no running task touches the same files. When the last one lands, their work is one build and the verifier starts once. A failed or stopped task can be retried (R) without redoing the others.`;

  const retryable = task && (task.status === 'failed' || task.status === 'stopped') ? task : undefined;
  return (
    <>
      <main className={styles.main}>
        <div className={styles.top}>
          <div className={styles.titles}>
            <div className={styles.kicker}>Build · {spec.id}</div>
            <h1 className={styles.headline}>{words.charAt(0).toUpperCase() + words.slice(1)}</h1>
            <p className={styles.lede}>{detail}</p>
          </div>
        </div>

        {rows.length > 0 && (
          <>
            <section aria-label="Tasks of this build" className={styles.runs}>
              {build && (
                <>
                  <div className={styles.label}>
                    {tasks.length === 1 ? 'One task' : `${tasks.length} tasks`} · from the plan{' '}
                    <a className={styles.link} href={`${specHref}/plan`}>
                      see Plan
                    </a>
                  </div>
                  {tasks.map((candidate) => (
                    <TaskRow key={candidate.id} build={build} task={candidate} lanes={lanes} selected={selected === `task:${candidate.id}`} onSelect={() => setChosen(`task:${candidate.id}`)} />
                  ))}
                </>
              )}
              {fixes.length > 0 && (
                <>
                  <div className={styles.label}>{build ? 'Fixes sent back from Verify, newest first' : fixes.length === 1 ? 'The build' : `${fixes.length} builds, newest first`}</div>
                  {fixes.map((lane) => (
                    <Lane key={lane.id} lane={lane} lanes={lanes} now={now} selected={selected === `lane:${lane.id}`} onSelect={() => setChosen(`lane:${lane.id}`)} />
                  ))}
                </>
              )}
            </section>
          </>
        )}
        <div className={styles.hints}>
          <KeyHints hints={BUILD_HINTS} />
        </div>
      </main>
      <SessionDock
        {...dock}
        actions={
          <>
            {retryable && (
              <button type="button" onClick={() => attempt(retryTask(spec.id, retryable.id))} title="Build this task again, without redoing the others">
                Retry {retryable.id} <span className={styles.key}>R</span>
              </button>
            )}
            {resumable && !task && (
              <button type="button" onClick={() => attempt(resumeLane(resumable.id))} title="Carry on in the same session and worktree">
                Resume <span className={styles.key}>R</span>
              </button>
            )}
            {/* The build is discarded as one, not task by task. */}
            {shown && shown.taskId === undefined && !isLive(shown) && !shown.closed && (
              <button type="button" onClick={() => attempt(discardLane(shown.id))} title="Remove this build's worktree and branch">
                Discard <span className={styles.key}>Z</span>
              </button>
            )}
          </>
        }
      />
    </>
  );
}
