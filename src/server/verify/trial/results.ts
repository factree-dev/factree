// Scores a verifier trial and words its results: pure, no I/O and no clock. A skipped
// case is listed with its reason and counts neither as caught nor as clean.

export interface Verdict {
  scenario: string;
  verdict: 'pass' | 'fail';
  method: string;
  detail: string;
  expected?: string;
  got?: string;
}

/** What scoring needs to know of a case that ran. */
export interface ScoredCase {
  name: string;
  kind: 'mutant' | 'control';
  /** The scenarios the planted bug breaks; none for a control. */
  breaks: string[];
}

export interface CaseResult {
  case: string;
  kind: 'mutant' | 'control';
  breaks: string[];
  verdicts: Verdict[];
  /** A mutant with at least one of its `breaks` failed. */
  caught: boolean;
  /** Failed scenarios that are not in `breaks`. */
  falseAlarms: string[];
  costUsd: number;
  seconds: number;
  /** The trial repository, when it was kept. */
  repo?: string;
}

export interface SkippedCase {
  name: string;
  skipped: string;
}

export interface TrialResults {
  summary: string;
  cases: CaseResult[];
  skipped: SkippedCase[];
}

/** `verdicts` in the order they were given: a later ruling on a scenario replaces the earlier one. */
export function scoreCase(trialCase: ScoredCase, verdicts: Verdict[], costUsd: number, seconds: number): CaseResult {
  const ruled = [...new Map(verdicts.map((verdict) => [verdict.scenario, verdict])).values()];
  const failed = ruled.filter((verdict) => verdict.verdict === 'fail').map((verdict) => verdict.scenario);
  return {
    case: trialCase.name,
    kind: trialCase.kind,
    breaks: trialCase.breaks,
    verdicts: ruled,
    caught: trialCase.kind === 'mutant' && failed.some((id) => trialCase.breaks.includes(id)),
    falseAlarms: failed.filter((id) => !trialCase.breaks.includes(id)),
    costUsd,
    seconds,
  };
}

export function summaryLine(results: TrialResults): string {
  const mutants = results.cases.filter((result) => result.kind === 'mutant');
  const controls = results.cases.filter((result) => result.kind === 'control');
  const caught = mutants.filter((result) => result.caught).length;
  const clean = controls.filter((result) => result.verdicts.every((verdict) => verdict.verdict !== 'fail')).length;
  const cost = results.cases.reduce((sum, result) => sum + result.costUsd, 0);
  const skipped = results.skipped.length > 0 ? ` · ${results.skipped.length} skipped` : '';
  return `Caught ${caught} of ${mutants.length} planted bugs · ${clean} of ${controls.length} control builds passed clean · cost ${dollars(cost)}${skipped}`;
}

export function resultsMarkdown(results: TrialResults): string {
  const rows = results.cases.map((result) =>
    row([
      result.case,
      result.kind,
      listed(result.breaks),
      result.kind === 'control' ? '—' : result.caught ? 'yes' : 'no',
      listed(result.falseAlarms),
      dollars(result.costUsd),
      String(Math.round(result.seconds)),
    ]),
  );
  const skipped = results.skipped.map((skip) => `- ${oneLine(skip.name)} skipped: ${oneLine(skip.skipped)}`);
  return [
    summaryLine(results),
    '',
    row(['Case', 'Kind', 'Breaks', 'Caught', 'False alarms', 'Cost', 'Seconds']),
    row(Array<string>(7).fill('---')),
    ...rows,
    // A blank line, so the list is not read as part of the table.
    ...(skipped.length > 0 ? ['', ...skipped] : []),
    '',
  ].join('\n');
}

const dollars = (usd: number): string => `$${usd.toFixed(2)}`;
const listed = (ids: string[]): string => (ids.length > 0 ? ids.join(', ') : '—');
const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ');
const row = (cells: string[]): string => `| ${cells.map((cell) => oneLine(cell).replaceAll('|', '\\|')).join(' | ')} |`;
