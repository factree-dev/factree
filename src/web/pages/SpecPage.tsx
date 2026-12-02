import type { LaneView } from '../../shared/lanes.ts';
import type { SpecView } from '../../shared/specs.ts';
import { writeSpec } from '../api.ts';
import { FlowDiagram } from '../components/FlowDiagram.tsx';
import { ScenarioCard } from '../components/ScenarioCard.tsx';
import { SessionDock, type DockShared } from '../components/SessionDock.tsx';
import { NO_SESSION, specWriterOf } from '../dock.ts';
import { go, useKeys } from '../hooks.ts';
import styles from './SpecPage.module.css';

export type View = 'story' | 'scope' | 'questions' | 'flow' | 'raw';

/** The tabs of the Spec step, in order, each with its key. The session is not one of them: it is in the dock. */
export const VIEWS: { view: View; label: string; key: string }[] = [
  { view: 'story', label: 'Story', key: 'S' },
  { view: 'scope', label: 'Scope', key: 'C' },
  { view: 'questions', label: 'Open questions', key: 'Q' },
  { view: 'flow', label: 'Flow', key: 'F' },
  { view: 'raw', label: 'Raw', key: 'R' },
];

/** Step 1. Spec: read it like a story. One file underneath; Story for people, Flow for analysis, Raw for agents. */
export function SpecStep({ spec, lanes, view, dock }: { spec: SpecView; lanes: LaneView[]; view: View; dock: DockShared }) {
  // The tab is part of the address, so a tab can be linked to and Back works.
  const setView = (next: View) => (next === 'story' ? go('spec', spec.id) : go('spec', spec.id, next));

  // The tabs' keys only: no key here approves, plans or builds. A draft's one key is on its card in the dock.
  useKeys(Object.fromEntries(VIEWS.map(({ view: target, key }) => [key.toLowerCase(), () => setView(target)])));
  const general = spec.problems.filter((problem) => !problem.at);
  const about = (id: string) => spec.problems.filter((problem) => problem.at === id);

  return (
    <>
      <div className={styles.page}>
        <main className={styles.main}>
          <div className={styles.column}>
            <div className={styles.viewbar}>
              <div className={styles.views} role="group" aria-label="View as">
                {VIEWS.map(({ view: option, label, key }) => (
                  <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}>
                    {label}
                    {option === 'questions' && spec.questions.length > 0 ? ` · ${spec.questions.length}` : ''}
                    <span className={styles.viewKey}>{key}</span>
                  </button>
                ))}
              </div>
              <code className={styles.path} title="The page follows this file. Edit it here, with /factree:spec, or by hand.">
                {spec.path}
              </code>
            </div>
            {view === 'raw' && <pre className={styles.raw}>{spec.text}</pre>}
            {view === 'flow' && (
              <>
                <div className={styles.kicker}>Flow · {spec.id}</div>
                <h1 className={styles.title}>{spec.title}</h1>
                {spec.flow.length > 0 ? (
                  <div className={styles.flowCard}>
                    <FlowDiagram flow={spec.flow} />
                  </div>
                ) : (
                  <p className={styles.prose}>This spec has no flow. Specs with screens or states get one: a `flow` block under Sketch, one line per step.</p>
                )}
              </>
            )}
            {view === 'scope' && (
              <>
                <div className={styles.kicker}>Scope · {spec.id}</div>
                <h1 className={styles.title}>{spec.title}</h1>
                {spec.scope ? (
                  <dl className={styles.scope}>
                    {scopeLines(spec.scope).map(({ term, text }) => (
                      <div key={term + text} data-term={term.toLowerCase()}>
                        <dt>{term}</dt>
                        <dd>{text}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className={styles.prose}>This spec has no Scope section. It should say what is in, what is out, and what would make the work a failure even if it technically works.</p>
                )}
              </>
            )}
            {view === 'questions' && (
              <>
                <div className={styles.kicker}>Open questions · {spec.id}</div>
                <h1 className={styles.title}>{spec.questions.length === 0 ? 'Nothing is open.' : spec.questions.length === 1 ? 'One question is open.' : `${spec.questions.length} questions are open.`}</h1>
                <p className={styles.prose}>
                  {spec.questions.length === 0
                    ? 'Every question raised while writing this spec has been answered and recorded as a decision or a requirement.'
                    : 'A question that blocks a requirement holds the spec back: nothing is planned or built until it is answered. Answer one by changing the spec: press / and say the answer in the message box. A question that blocks nothing is a recorded call and holds nothing back.'}
                </p>
                <div className={styles.cards}>
                  {spec.questions.map((question) => (
                    <article key={question.id} className={styles.question} data-blocking={question.blocks.length > 0}>
                      <div className={styles.questionHead}>
                        <span className={styles.qid}>{question.id}</span>
                        <span className={styles.questionTag}>{question.blocks.length > 0 ? `blocks ${question.blocks.join(', ')}` : 'blocks nothing'}</span>
                      </div>
                      <p className={styles.questionText}>{question.text}</p>
                    </article>
                  ))}
                </div>
              </>
            )}
            {view === 'story' && (
              <>
                <div className={styles.kicker}>
                  Spec · {spec.id}
                </div>
                <h1 className={styles.title}>{spec.title}</h1>
                {spec.purpose && <p className={styles.prose}>{spec.purpose}</p>}
                {general.map((problem) => (
                  <div key={problem.message} className={styles.lint} data-level={problem.level}>
                    {problem.message}
                  </div>
                ))}

                <div>
                  {spec.requirements.map((requirement) => (
                    <section key={requirement.id} className={styles.requirement}>
                      <div className={styles.kicker}>
                        Requirement · {requirement.id} {requirement.name}
                      </div>
                      <h2 className={styles.statement}>{requirement.statement}</h2>
                      {about(requirement.id).map((problem) => (
                        <div key={problem.message} className={styles.lint} data-level={problem.level}>
                          {problem.message}
                        </div>
                      ))}
                      <div className={styles.cards}>
                        {spec.scenarios
                          .filter((scenario) => scenario.requirementId === requirement.id)
                          .map((scenario) => (
                            <ScenarioCard key={scenario.id} scenario={scenario} problems={about(scenario.id)} />
                          ))}
                      </div>
                    </section>
                  ))}
                </div>

              </>
            )}
          </div>
        </main>
      </div>
      <SessionDock {...dock} lane={specWriterOf(spec, lanes)} none={NO_SESSION.spec} change={(request) => writeSpec(request, spec.id)} />
    </>
  );
}

/** "**In:** a. **Out:** b." on one line or three: split on the bold labels. */
function scopeLines(scope: string): { term: string; text: string }[] {
  const parts = scope.split(/\*\*([^*]+?):\*\*/).map((part) => part.trim());
  const lines: { term: string; text: string }[] = [];
  if (parts[0]) lines.push({ term: '', text: parts[0] });
  for (let index = 1; index < parts.length; index += 2) lines.push({ term: parts[index]!, text: parts[index + 1] ?? '' });
  return lines;
}
