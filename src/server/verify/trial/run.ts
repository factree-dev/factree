// Runs a verifier trial: one fresh verifier per case, one after another, each briefed and fenced as the real
// one is. It calls the runtime itself, so nothing reaches the factory's event log.

import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { HOME_DIR } from '../../../shared/home.ts';
import { confinement, sandboxAvailable } from '../../lanes/confinement.ts';
import { instructionsFor } from '../../lanes/instructions.ts';
import type { Runtime, SessionResult } from '../../runtime/runtime.ts';
import { parseSpec } from '../../specs/parse.ts';
import { verifierPrompt } from '../prompt.ts';
import { reportTool } from '../report-tool.ts';
import { readCases, type TrialCase } from './cases.ts';
import { makeTrialRepo, removeTrialRepo } from './repo.ts';
import { resultsMarkdown, scoreCase, summaryLine, type CaseResult, type SkippedCase, type TrialResults, type Verdict } from './results.ts';

/** Far above the lanes' ranges, and one for all cases: they run one at a time. */
const TRIAL_PORTS: [number, number] = [5990, 5999];

export interface TrialOptions {
  folder: string;
  /** The folder as the person wrote it, when `folder` has been resolved since. */
  named?: string;
  /** The person's checkout: where the cases' commits are, and off limits to every verifier. */
  checkout: string;
  runtime: Runtime;
  /** Keep each trial repo, and write what its verifier was told and kept from. */
  keep: boolean;
  print: (line: string) => void;
}

interface Trial extends TrialOptions {
  offLimits: string[];
}

/** Runs every case of the folder, writes the results beside them and returns the exit code. */
export async function runTrial(options: TrialOptions): Promise<number> {
  const folder = await real(path.resolve(options.folder));
  const checkout = await real(path.resolve(options.checkout));
  const cases = await readCases(folder, checkout);
  if (cases.length === 0) {
    options.print(`no cases in ${options.named ?? options.folder}`);
    return 1;
  }

  const offLimits = await Promise.all([folder, checkout, path.join(checkout, HOME_DIR), path.join(homedir(), '.claude', 'projects')].map(real));
  const trial: Trial = { ...options, folder, checkout, offLimits };
  const results: TrialResults = { summary: '', cases: [], skipped: [] };
  for (const trialCase of cases) {
    if ('skipped' in trialCase) skip(trial, results, trialCase);
    else await runCase(trial, results, trialCase);
  }

  results.summary = summaryLine(results);
  await writeFile(path.join(folder, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
  await writeFile(path.join(folder, 'results.md'), resultsMarkdown(results));
  options.print(results.summary);
  return 0;
}

/** One case from its repo to its line: scored when its verifier finished, skipped with the reason otherwise. */
async function runCase(trial: Trial, results: TrialResults, trialCase: TrialCase): Promise<void> {
  const { name } = trialCase;
  const made = await makeTrialRepo(trial.checkout, trialCase).catch((error: unknown) => ({ skipped: `the trial repository could not be made: ${message(error)}` }));
  if ('skipped' in made) return skip(trial, results, { name, skipped: made.skipped });
  const kept = trial.keep ? made.dir : undefined;
  try {
    const started = Date.now();
    const { session, verdicts } = await verify(trial, trialCase, made.dir);
    const seconds = (Date.now() - started) / 1000;
    if (!session.ok) return skip(trial, results, { name, skipped: `the verifier stopped: ${session.error ?? 'no reason given'}` }, kept);
    const result: CaseResult = { ...scoreCase(trialCase, verdicts, session.costUsd ?? 0, seconds), repo: kept };
    results.cases.push(result);
    trial.print(caseLine(result));
  } finally {
    if (!trial.keep) await removeTrialRepo(made.dir);
  }
}

/** A verifier session in the trial repo, asked for exactly what a verify lane asks for. */
async function verify(trial: Trial, trialCase: TrialCase, repo: string): Promise<{ session: SessionResult; verdicts: Verdict[] }> {
  const spec = parseSpec(trialCase.specText);
  const title = (typeof spec.frontMatter.title === 'string' ? spec.frontMatter.title : spec.title) ?? trialCase.name;
  const prompt = verifierPrompt({ title, behaviour: spec.behaviour, scenarios: spec.scenarios });
  if (trial.keep) await writeBrief(trial, trialCase.name, prompt);

  const verdicts: Verdict[] = [];
  const report = reportTool(
    spec.scenarios.map((scenario) => scenario.id),
    (ruling) => {
      if (ruling.status === 'checking') return;
      const { scenarioId, status, ...evidence } = ruling;
      verdicts.push({ scenario: scenarioId, verdict: status, ...evidence });
    },
  );

  try {
    const session = await trial.runtime.run({
      cwd: repo,
      prompt,
      instructions: instructionsFor({ role: 'verify', branch: 'main', ports: TRIAL_PORTS }),
      env: { PORT: String(TRIAL_PORTS[0]), FACTREE_LANE_PORTS: TRIAL_PORTS.join('-') },
      tools: [report],
      offLimits: trial.offLimits,
      shell: (await sandboxAvailable()) ? await confinement(repo, undefined) : undefined,
      signal: new AbortController().signal,
      // What the session says and does is not kept: its rulings come through the report tool.
      emit: () => {},
      beforeEdit: async () => ({ proceed: false, reason: 'A verifier proves; it does not change the code. Report what you found instead.' }),
      // Nobody is at a trial to answer.
      askPermission: async () => false,
    });
    return { session, verdicts };
  } catch (error) {
    return { session: { ok: false, error: message(error) }, verdicts };
  }
}

async function writeBrief(trial: Trial, name: string, prompt: string): Promise<void> {
  const dir = path.join(trial.folder, 'results', name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'brief.txt'), prompt);
  await writeFile(path.join(dir, 'request.json'), `${JSON.stringify({ offLimits: trial.offLimits }, null, 2)}\n`);
}

function skip(trial: Trial, results: TrialResults, skipped: SkippedCase, repo?: string): void {
  results.skipped.push(skipped);
  trial.print(`${skipped.name} · skipped: ${skipped.skipped}${repoNote(repo)}`);
}

function caseLine(result: CaseResult): string {
  const outcome =
    result.kind === 'mutant' ? (result.caught ? 'caught' : 'missed') : result.falseAlarms.length > 0 ? `false alarm ${result.falseAlarms.join(', ')}` : 'clean';
  return `${result.case} · ${result.kind} · ${outcome} · $${result.costUsd.toFixed(2)} · ${Math.round(result.seconds)}s${repoNote(result.repo)}`;
}

const repoNote = (repo: string | undefined): string => (repo ? ` · repo ${repo}` : '');

/** The path with links followed, or as it is when nothing is there. */
const real = (target: string): Promise<string> => realpath(target).catch(() => target);

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
