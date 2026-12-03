import { isPlanning, planCanResume, planFailed, planIsCurrent } from '../../shared/build.ts';
import { specFile } from '../../shared/home.ts';
import type { LaneView } from '../../shared/lanes.ts';
import { isApproved, type SpecView } from '../../shared/specs.ts';
import { KeyHints, PLAN_HINTS } from '../components/KeyHints.tsx';
import { SessionDock, type DockShared } from '../components/SessionDock.tsx';
import { NO_SESSION } from '../dock.ts';
import { planStanding } from '../standing.ts';
import styles from './PlanStep.module.css';

/**
 * Step 2. Plan: a planner reads the code and writes a short design and a split into tasks. Nobody approves it:
 * a ready plan builds by itself. The spec's latest planner is the agent in the session dock.
 */
export function PlanStep({ spec, lanes, dock }: { spec: SpecView; lanes: LaneView[]; dock: DockShared }) {
  const approved = isApproved(spec);
  const planner = lanes.find((lane) => lane.id === spec.planLaneId);
  const planning = isPlanning(spec);
  const resumable = planCanResume(spec);
  const plan = spec.plan;
  const current = planIsCurrent(spec);
  const ready = current && plan?.problem === null;
  const [words] = planStanding(spec, lanes);
  const specHref = `#/spec/${encodeURIComponent(spec.id)}`;
  // No key here starts a planner: one starts when the spec is approved, and one that stopped short is resumed in its session, in the dock.
  const resume = 'Resume the planner in its session, in the dock below: say what to do next, or leave the box empty to carry on where it stopped.';

  const follows = planning
    ? 'When the plan is ready and you have answered its questions, the build agents start by themselves. Nobody approves a plan.'
    : planFailed(spec)
      ? `${planner?.error ?? 'The planner stopped before it wrote a plan.'} No build agent has started. ${resumable ? resume : 'A planner starts again when the spec is approved.'}`
      : !plan
        ? approved
          ? 'No planner has run for this spec yet. One starts by itself when the spec is approved: it reads your code, writes a short design and splits the spec into tasks.'
          : `Nothing is planned yet. A planner starts when the spec is approved.${spec.blocker ? ` Not ready: ${spec.blocker}` : ''}`
        : !current
          ? 'The spec has changed since this plan was written, so no build agent starts from it. A planner writes a new one when the changed spec is approved.'
          : !ready
            ? `No build agent starts from a plan with a gap. ${resumable ? resume : 'A planner starts again when the spec is approved.'}`
            : spec.build
              ? 'The build agents followed it by themselves: a ready plan needs no approval.'
              : 'The build agents start from this plan by themselves: a ready plan needs no approval.';

  return (
    <>
      <main className={styles.main}>
        <div className={styles.top}>
          <div className={styles.titles}>
            <div className={styles.kicker}>Plan · {spec.id}</div>
            <h1 className={styles.headline}>{words.charAt(0).toUpperCase() + words.slice(1)}</h1>
            <p className={styles.lede}>
              {planner && <>The planner started when the spec was approved. </>}
              {follows}{' '}
              {ready && spec.build && <a href={`${specHref}/build`}>See Build →</a>}
            </p>
          </div>
        </div>

        {plan && (
          <div className={styles.plan}>
            <section aria-label="Tasks" className={styles.section}>
              <div className={styles.label}>
                Tasks · {plan.tasks.length}
                {!current && ' · out of date'}
              </div>
              {plan.tasks.length === 0 && <p className={styles.prose}>tasks.md has no task block.</p>}
              <ol className={styles.tasks}>
                {plan.tasks.map((task) => (
                  <li key={task.id} className={styles.task}>
                    <div className={styles.taskHead}>
                      <span className={styles.taskId}>{task.id}</span>
                      <span className={styles.taskName}>{task.name}</span>
                      {task.repo && <span className={styles.taskRepo}>{task.repo}</span>}
                    </div>
                    <dl className={styles.facts}>
                      <div>
                        <dt>covers</dt>
                        <dd>{task.covers.join(', ') || 'nothing'}</dd>
                      </div>
                      <div>
                        <dt>depends on</dt>
                        <dd>{task.dependsOn.join(', ') || 'nothing'}</dd>
                      </div>
                      <div>
                        <dt>touches</dt>
                        <dd>{task.touches.join(', ') || 'nothing listed'}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ol>
            </section>
            <section aria-label="Design" className={styles.section}>
              <div className={styles.label}>Design · {specFile(spec.id, 'design.md')}</div>
              <h2 className={styles.heading}>Approach</h2>
              <p className={styles.prose}>{plan.design.approach || 'Not written.'}</p>
              <h2 className={styles.heading}>Patterns followed</h2>
              <Lines lines={plan.design.patterns} />
              <h2 className={styles.heading}>Decisions</h2>
              <Lines lines={plan.design.decisions} />
            </section>
          </div>
        )}
        <div className={styles.hints}>
          <KeyHints hints={PLAN_HINTS} />
        </div>
      </main>
      <SessionDock {...dock} lane={planner} none={NO_SESSION.plan} resumable={resumable} />
    </>
  );
}

function Lines({ lines }: { lines: string[] }) {
  if (lines.length === 0) return <p className={styles.prose}>None written.</p>;
  return (
    <ul className={styles.lines}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
