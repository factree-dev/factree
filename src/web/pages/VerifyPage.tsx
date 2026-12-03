import { useRef, useState } from 'react';
import type { LaneView } from '../../shared/lanes.ts';
import { score, type ScenarioView, type SpecView } from '../../shared/specs.ts';
import { sendBack, verifyLane } from '../api.ts';
import { KeyHints, VERIFY_HINTS } from '../components/KeyHints.tsx';
import { ScenarioDetail } from '../components/ScenarioDetail.tsx';
import { ScenarioTile } from '../components/ScenarioTile.tsx';
import { SessionDock, type DockShared } from '../components/SessionDock.tsx';
import { NO_SESSION, verifyAgentOf } from '../dock.ts';
import { go, useKeys } from '../hooks.ts';
import { isOffered, pullRequests, specHold, unopened } from '../standing.ts';
import { specKey } from '../tone.ts';
import styles from './VerifyPage.module.css';

/**
 * Step 4. Verify: each scenario of the spec, proved or not by a verifier that never saw the build.
 * The session dock holds the spec's latest verifier (or, while it runs, the agent that names the pull request's
 * branch) and the step's two buttons.
 */
export function VerifyStep({ spec, lanes, dock }: { spec: SpecView; lanes: LaneView[]; dock: DockShared }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const { attempt } = dock;

  const { passed, failed, total } = score(spec);
  const scenario: ScenarioView | undefined =
    spec.scenarios.find((candidate) => candidate.id === chosen) ??
    spec.scenarios.find((candidate) => candidate.status === 'fail') ??
    spec.scenarios.find((candidate) => candidate.status === 'checking') ??
    spec.scenarios[0];
  const checking = spec.scenarios.find((candidate) => candidate.status === 'checking');
  const verifiedLane = lanes.find((lane) => lane.id === spec.verifiedLaneId);
  const canVerify = !spec.verifying && verifiedLane?.state === 'landed' && verifiedLane.closed !== 'discarded';

  const headline = spec.verifying
    ? checking
      ? `Proving ${checking.id}…`
      : 'The verifier is starting…'
    : failed > 0
      ? failed === 1
        ? 'One scenario is still red.'
        : `${failed} scenarios are still red.`
      : total > 0 && passed === total
        ? 'Every scenario holds.'
        : spec.run === 0
          ? 'Not verified yet.'
          : `${total - passed} of ${total} scenarios are unproven.`;

  const step = (delta: number) => {
    const index = spec.scenarios.findIndex((candidate) => candidate.id === scenario?.id);
    const next = spec.scenarios[Math.min(spec.scenarios.length - 1, Math.max(0, index + delta))];
    if (next) setChosen(next.id);
  };
  // One press, one request: a second press while the first is on its way does nothing.
  const sent = useRef(false);
  const once = async (action: () => Promise<unknown>) => {
    if (sent.current) return;
    sent.current = true;
    await attempt(action());
    sent.current = false;
  };
  const red = scenario?.status === 'fail' ? scenario : undefined;
  const back = () => red && void once(() => sendBack(spec.id, red.id).then(() => go('spec', spec.id, 'build')));
  const again = () => canVerify && verifiedLane && void once(() => verifyLane(verifiedLane.id));
  // While a draft waits for its one key, B is that card's: a draft has to be approved before anything is sent back.
  const keyHeld = specHold(spec, lanes)?.kind === 'key';
  useKeys({ j: () => step(1), k: () => step(-1), ...(keyHeld ? {} : { b: back }), v: again });

  return (
    <>
      <main className={styles.main}>
        <div className={styles.top}>
          <div className={styles.score} aria-label={`${passed} of ${total} scenarios pass`}>
            <span className={styles.passed}>{passed}</span>
            <span className={styles.total}>/{total}</span>
          </div>
          <div className={styles.titles}>
            <div className={styles.kicker}>
              Verify · {specKey(spec.id)} · {spec.run > 0 ? `run #${spec.run} · fresh context` : 'no run yet'}
            </div>
            <h1 className={styles.headline}>{headline}</h1>
            <p className={styles.lede}>
              The verifier reads only the spec and the running app. It never saw how the code was written, so it cannot grade its own homework.
            </p>
            <Shipped spec={spec} proved={total > 0 && passed === total} />
          </div>
        </div>

        <div className={styles.columns}>
          <section aria-label="Scenarios" className={styles.board}>
            <div className={styles.label}>Scenarios · {spec.title}</div>
            <div className={styles.grid}>
              {spec.scenarios.map((candidate) => (
                <ScenarioTile key={candidate.id} scenario={candidate} selected={candidate.id === scenario?.id} onSelect={() => setChosen(candidate.id)} />
              ))}
            </div>
            {spec.scenarios.length === 0 && <div className={styles.empty}>{spec.path} has no <code>#### Scenario:</code> blocks yet.</div>}
            <div className={styles.hints}>
              <KeyHints hints={VERIFY_HINTS} />
            </div>
          </section>
          <aside className={styles.aside}>
            {scenario && <ScenarioDetail scenario={scenario} />}
            {spec.run === 0 && (
              <p className={styles.lede}>
                {verifiedLane || spec.buildLaneId ? 'The verifier starts by itself when the build lands.' : 'Nothing to verify yet: build the spec first.'}{' '}
                <a href={`#/spec/${encodeURIComponent(spec.id)}/build`}>Go to Build →</a>
              </p>
            )}
          </aside>
        </div>
      </main>
      <SessionDock
        {...dock}
        lane={verifyAgentOf(spec, lanes)}
        none={NO_SESSION.verify}
        actions={
          <>
            {red && (
              <button type="button" onClick={back} title="Start an agent that fixes this scenario on top of the build">
                Send back to build{!keyHeld && <span className={styles.key}>B</span>}
              </button>
            )}
            <button type="button" onClick={again} disabled={!canVerify} title="Start a new verifier on the finished build">
              Verify again<span className={styles.key}>V</span>
            </button>
          </>
        }
      />
    </>
  );
}

/** The pull requests that opened by themselves, in the order to merge them, and why any did not. */
function Shipped({ spec, proved }: { spec: SpecView; proved: boolean }) {
  const { lines, together } = pullRequests(spec);
  const offered = isOffered(spec);
  const [only] = lines;
  return (
    <>
      {!offered && proved && spec.prSkipped && <p className={styles.unshipped}>No pull request was opened: {spec.prSkipped}.</p>}
      {only && lines.length === 1 && (
        <p className={styles.shipped}>
          {offered ? 'Every scenario is proved, so a pull request opened by itself:' : 'Opened for an earlier run:'}{' '}
          <a href={only.url} target="_blank" rel="noreferrer">
            {only.name} on GitHub →
          </a>
        </p>
      )}
      {lines.length > 1 && (
        <div className={styles.shipped}>
          {offered ? `Every scenario is proved, so ${lines.length} pull requests opened by themselves. Merge them in this order:` : 'Opened for an earlier run, to merge in this order:'}
          <ol className={styles.prs}>
            {lines.map((line) => (
              <li key={line.name}>
                <a href={line.url} target="_blank" rel="noreferrer">
                  {line.name}
                </a>
                {line.after.length > 0 && <span className={styles.after}>after {line.after.join(', ')}</span>}
              </li>
            ))}
          </ol>
          {together.map((note) => (
            <div key={note}>{note}</div>
          ))}
        </div>
      )}
      {proved &&
        unopened(spec).map((line) => (
          <p key={line} className={styles.unshipped}>
            {line}
          </p>
        ))}
    </>
  );
}
