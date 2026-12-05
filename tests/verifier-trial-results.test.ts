import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resultsMarkdown, scoreCase, summaryLine, type CaseResult, type TrialResults, type Verdict } from '../src/server/verify/trial/results.ts';

const verdict = (scenario: string, ruling: 'pass' | 'fail'): Verdict => ({ scenario, verdict: ruling, method: 'fake', detail: '1. looked' });
const trial = (cases: CaseResult[], skipped: TrialResults['skipped'] = []): TrialResults => ({ summary: '', cases, skipped });

const caughtMutant = () => scoreCase({ name: 'a', kind: 'mutant', breaks: ['R1.S2'] }, [verdict('R1.S1', 'pass'), verdict('R1.S2', 'fail')], 0, 1.4);
const cleanControl = () => scoreCase({ name: 'b', kind: 'control', breaks: [] }, [verdict('R1.S1', 'pass')], 0, 2);

test('a missed bug is not caught and raises no false alarm [verifier-trial#R3.S1]', () => {
  const result = scoreCase({ name: 'm', kind: 'mutant', breaks: ['R1.S1'] }, [verdict('R1.S1', 'pass')], 0, 3);
  assert.deepEqual(result, { case: 'm', kind: 'mutant', breaks: ['R1.S1'], verdicts: [verdict('R1.S1', 'pass')], caught: false, falseAlarms: [], costUsd: 0, seconds: 3 });
  assert.equal(summaryLine(trial([result])), 'Caught 0 of 1 planted bugs · 0 of 0 control builds passed clean · cost $0.00');
});

test('a failed scenario of a control is a false alarm [verifier-trial#R3.S2]', () => {
  const result = scoreCase({ name: 'c', kind: 'control', breaks: [] }, [verdict('R2.S1', 'fail')], 0, 1);
  assert.equal(result.caught, false);
  assert.deepEqual(result.falseAlarms, ['R2.S1']);
  assert.equal(summaryLine(trial([result])), 'Caught 0 of 0 planted bugs · 0 of 1 control builds passed clean · cost $0.00');
});

test('a mutant is caught only by one of its breaks; other failures are false alarms', () => {
  const missed = scoreCase({ name: 'm', kind: 'mutant', breaks: ['R1.S1'] }, [verdict('R1.S2', 'fail')], 0, 1);
  assert.equal(missed.caught, false);
  assert.deepEqual(missed.falseAlarms, ['R1.S2']);
  const caught = scoreCase({ name: 'm', kind: 'mutant', breaks: ['R1.S1', 'R1.S3'] }, [verdict('R1.S3', 'fail'), verdict('R1.S2', 'fail')], 0, 1);
  assert.equal(caught.caught, true);
  assert.deepEqual(caught.falseAlarms, ['R1.S2']);
});

test('a later ruling on a scenario replaces the earlier one', () => {
  const result = scoreCase({ name: 'c', kind: 'control', breaks: [] }, [verdict('R1.S1', 'fail'), verdict('R1.S1', 'pass')], 0, 1);
  assert.deepEqual(result.verdicts, [verdict('R1.S1', 'pass')]);
  assert.deepEqual(result.falseAlarms, []);
});

test('the summary sums the cost and counts skipped cases as neither caught nor clean', () => {
  const results = trial([{ ...caughtMutant(), costUsd: 0.131 }, { ...cleanControl(), costUsd: 1.2 }], [{ name: 'c', skipped: 'unknown commit abc' }]);
  assert.equal(summaryLine(results), 'Caught 1 of 1 planted bugs · 1 of 1 control builds passed clean · cost $1.33 · 1 skipped');
});

test('results.md opens with the summary, then one row per run case [verifier-trial#R3.S3]', () => {
  const results = trial([caughtMutant(), cleanControl()]);
  assert.equal(
    resultsMarkdown(results),
    [
      'Caught 1 of 1 planted bugs · 1 of 1 control builds passed clean · cost $0.00',
      '',
      '| Case | Kind | Breaks | Caught | False alarms | Cost | Seconds |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| a | mutant | R1.S2 | yes | — | $0.00 | 1 |',
      '| b | control | — | — | — | $0.00 | 2 |',
      '',
    ].join('\n'),
  );
});

test('results.md lists each skipped case after the table, on one line', () => {
  const markdown = resultsMarkdown(trial([cleanControl()], [{ name: 'c', skipped: 'the verifier stopped: boom\n  at x' }]));
  assert.ok(markdown.endsWith('| b | control | — | — | — | $0.00 | 2 |\n\n- c skipped: the verifier stopped: boom at x\n'));
});
