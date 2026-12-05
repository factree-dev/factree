import { useEffect, useMemo } from 'react';
import type { ConversationsState } from '../../shared/conversation.ts';
import type { LaneView } from '../../shared/lanes.ts';
import type { SpecView } from '../../shared/specs.ts';
import { useAttempt } from '../attempt.ts';
import { Pipeline } from '../components/Pipeline.tsx';
import type { DockShared } from '../components/SessionDock.tsx';
import { setDockOpen } from '../dockOpen.ts';
import { useOpenForNew } from '../dockSeen.ts';
import type { Connection } from '../hooks.ts';
import { waitingOfSpec } from '../waiting.ts';
import { BuildStep } from './BuildStep.tsx';
import { PlanStep } from './PlanStep.tsx';
import { SpecStep, VIEWS, type View } from './SpecPage.tsx';
import styles from './SpecShell.module.css';
import { VerifyStep } from './VerifyPage.tsx';

export type Step = 'spec' | 'plan' | 'build' | 'verify';
const KEY: Record<Step, string> = { spec: '1', plan: '2', build: '3', verify: '4' };

interface Props {
  specs: SpecView[];
  lanes: LaneView[];
  conversations: ConversationsState;
  specId: string | undefined;
  /** The part of the address after the spec's id: a step, or a tab of the Spec step. */
  part: string | undefined;
  connection: Connection;
  /** Ask to delete this spec: opens the confirmation. */
  onDelete: () => void;
}

/**
 * One spec, four steps. The strip at the top is the same on every step and says where the spec
 * stands at each. The conversation, what waits on the person, carrying out what they do, and the line that says it
 * failed are kept here, because they outlive the open step; the step hands them to the session dock.
 */
export function SpecShell({ specs, lanes, conversations, specId, part, connection, onDelete }: Props) {
  const step: Step = part === 'plan' || part === 'build' || part === 'verify' ? part : 'spec';
  const view: View = VIEWS.find((candidate) => candidate.view === part)?.view ?? 'story';
  const { attempt, notice, clear } = useAttempt();
  // A line about one spec says nothing on the next one's page.
  useEffect(clear, [clear, specId]);

  // The Session tab is gone: its old address opens the dock once and becomes the Spec step's own, so a
  // reload does not reopen a dock the person closed since.
  useEffect(() => {
    if (part !== 'session' || specId === undefined) return;
    setDockOpen(true);
    window.location.replace(`#/spec/${encodeURIComponent(specId)}`);
  }, [part, specId]);

  const spec = specs.find((candidate) => candidate.id === specId);
  const waiting = useMemo(() => (spec ? waitingOfSpec(spec, lanes) : []), [spec, lanes]);
  useOpenForNew(waiting, spec?.id, connection === 'live');
  if (!spec) {
    return (
      <main className={styles.missing}>
        {connection === 'live' && (
          <p>
            There is no spec "{specId}". <a href="#/">Go to Home →</a>
          </p>
        )}
      </main>
    );
  }
  const talk = { spec, lines: conversations.bySpec[spec.id] ?? [], considering: conversations.considering[spec.id] ?? [] };
  const dock: DockShared = { waiting, lanes, attempt, notice, talk };
  return (
    <>
      <div className={styles.bar}>
        <div className={styles.inner}>
          <div className={styles.head}>
            <div className={styles.crumb}>
              <span className={styles.title}>{spec.title}</span> <span className={styles.id}>{spec.id}</span>
            </div>
            <button type="button" className={styles.delete} onClick={onDelete} title="Delete this spec and everything Factree made for it">
              Delete <span className={styles.key}>D</span>
            </button>
          </div>
          <Pipeline spec={spec} lanes={lanes} current={KEY[step]} />
        </div>
      </div>
      {step === 'spec' && <SpecStep key={spec.id} spec={spec} lanes={lanes} view={view} dock={dock} />}
      {step === 'plan' && <PlanStep key={spec.id} spec={spec} lanes={lanes} dock={dock} />}
      {step === 'build' && <BuildStep key={spec.id} spec={spec} lanes={lanes} dock={dock} />}
      {step === 'verify' && <VerifyStep key={spec.id} spec={spec} lanes={lanes} dock={dock} />}
    </>
  );
}
