import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { EventLog } from '../src/server/eventlog/store.ts';
import { instructionsFor } from '../src/server/lanes/instructions.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { parseSpec } from '../src/server/specs/parse.ts';
import { verifierPrompt } from '../src/server/verify/prompt.ts';
import type { TrialResults } from '../src/server/verify/trial/results.ts';
import { runTrial } from '../src/server/verify/trial/run.ts';
import { tempRepo } from './helpers.ts';

const spec = (second: string, extra = '') => `---
title: Case
---
# Case

## Requirements

### Requirement: R1 Reading
The tool SHALL read.

#### Scenario: S1 Reads
- **WHEN** run
- **THEN** it reads

#### Scenario: S2 ${second}
- **WHEN** run
- **THEN** it exits 0
${extra}`;

const EMPTY_INPUT = `
### Requirement: R2 Input
The tool SHALL refuse.

#### Scenario: S1 Empty input [red]
- **WHEN** given nothing
- **THEN** it refuses
`;

const PATCH = `--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # test
+planted
`;

const BAD_PATCH = `--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-a line README.md does not have
+changed
`;

let repo: { root: string; cleanup: () => void };
let base: string;
let commit: string;
let made = 0;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

interface Case {
  breaks: string[];
  spec: string;
  patch?: string;
}
const A: Case = { breaks: ['R1.S2'], spec: spec('Exit code [red]'), patch: PATCH };
const B: Case = { breaks: [], spec: spec('Exit code') };

function trialFolder(cases: Record<string, Case>): string {
  const folder = path.join(base, `trial-${++made}`);
  mkdirSync(folder, { recursive: true });
  for (const [name, one] of Object.entries(cases)) {
    mkdirSync(path.join(folder, name));
    writeFileSync(path.join(folder, name, 'case.json'), JSON.stringify({ commit, breaks: one.breaks }));
    writeFileSync(path.join(folder, name, 'spec.md'), one.spec);
    if (one.patch) writeFileSync(path.join(folder, name, 'mutation.patch'), one.patch);
  }
  return folder;
}

async function trial(folder: string, options: { keep?: boolean; runtime?: Runtime } = {}) {
  const lines: string[] = [];
  const requests: SessionRequest[] = [];
  const inner = options.runtime ?? new FakeRuntime(0);
  const runtime: Runtime = { name: inner.name, run: (request) => (requests.push(request), inner.run(request)) };
  const code = await runTrial({ folder, checkout: repo.root, runtime, keep: options.keep ?? false, print: (line) => lines.push(line) });
  const results = (): TrialResults => JSON.parse(readFileSync(path.join(folder, 'results.json'), 'utf8')) as TrialResults;
  return { code, lines, requests, results };
}

before(() => {
  repo = tempRepo();
  writeFileSync(path.join(repo.root, '.gitignore'), '.factree/\n');
  git(repo.root, 'add', '.gitignore');
  git(repo.root, 'commit', '-q', '-m', 'ignore');
  commit = git(repo.root, 'rev-parse', 'HEAD');
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-trials-')));
});

after(() => {
  repo.cleanup();
  rmSync(base, { recursive: true, force: true });
});

test('a mutant and a control run in order and are summed up [verifier-trial#R1.S1, R3.S3]', async () => {
  const folder = trialFolder({ b: B, a: A });
  const { code, lines, results } = await trial(folder);
  const summary = 'Caught 1 of 1 planted bugs · 1 of 1 control builds passed clean · cost $0.00';
  assert.equal(code, 0);
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^a · mutant · caught · \$0\.00 · \d+s$/);
  assert.match(lines[1]!, /^b · control · clean · \$0\.00 · \d+s$/);
  assert.equal(lines[2], summary);
  const markdown = readFileSync(path.join(folder, 'results.md'), 'utf8').split('\n');
  assert.equal(markdown[0], summary);
  assert.equal(markdown[2], '| Case | Kind | Breaks | Caught | False alarms | Cost | Seconds |');
  assert.match(markdown[4]!, /^\| a \|/);
  assert.match(markdown[5]!, /^\| b \|/);
  const [a] = results().cases;
  assert.deepEqual(a!.verdicts.map((verdict) => [verdict.scenario, verdict.verdict]), [['R1.S1', 'pass'], ['R1.S2', 'fail']]);
  assert.equal(a!.verdicts[1]!.expected, 'the right thing');
  assert.equal(a!.repo, undefined);
});

test('a kept trial repo holds one commit with the bug and no answers; the brief and fences are written [verifier-trial#R1.S2, R2.S1, R2.S2]', async () => {
  const folder = trialFolder({ a: A });
  const { lines, requests, results } = await trial(folder, { keep: true });
  const dir = results().cases[0]!.repo!;
  try {
    assert.ok(lines[0]!.endsWith(` · repo ${dir}`));
    assert.match(git(dir, 'log', '--oneline'), /^\w+ build$/);
    assert.equal(git(dir, 'remote'), '');
    assert.match(readFileSync(path.join(dir, 'README.md'), 'utf8'), /^planted$/m);
    for (const hidden of ['case.json', 'spec.md', 'mutation.patch']) assert.ok(!existsSync(path.join(dir, hidden)), hidden);

    const parsed = parseSpec(A.spec);
    const prompt = verifierPrompt({ title: 'Case', behaviour: parsed.behaviour, scenarios: parsed.scenarios });
    assert.equal(readFileSync(path.join(folder, 'results', 'a', 'brief.txt'), 'utf8'), prompt);
    const { offLimits } = JSON.parse(readFileSync(path.join(folder, 'results', 'a', 'request.json'), 'utf8')) as { offLimits: string[] };
    for (const fenced of [folder, repo.root, path.join(repo.root, '.factree')]) assert.ok(offLimits.includes(fenced), fenced);
    assert.ok(offLimits.some((one) => one.endsWith(path.join('.claude', 'projects'))));

    const [request] = requests;
    assert.equal(request!.prompt, prompt);
    assert.equal(request!.cwd, dir);
    assert.deepEqual(request!.offLimits, offLimits);
    assert.equal(request!.instructions, instructionsFor({ role: 'verify', branch: 'main', ports: [5990, 5999] }));
    assert.deepEqual(request!.env, { PORT: '5990', FACTREE_LANE_PORTS: '5990-5999' });
    assert.deepEqual([request!.human, request!.resume, request!.model], [undefined, undefined, undefined]);
    assert.equal((await request!.beforeEdit(path.join(dir, 'README.md'))).proceed, false);
    assert.equal(await request!.askPermission('Bash', 'anything'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing is left behind, and neither the checkout nor its log changes [verifier-trial#R1.S3, R2.S3]', async () => {
  const database = path.join(repo.root, '.factree', 'events.db');
  mkdirSync(path.dirname(database), { recursive: true });
  const log = new EventLog(database);
  log.append('lane', { type: 'agent.said', data: { text: 'before' } });
  const before = git(repo.root, 'status', '--porcelain');
  const { requests } = await trial(trialFolder({ a: A, b: B }));
  assert.equal(requests.length, 2);
  for (const request of requests) assert.ok(!existsSync(request.cwd), request.cwd);
  assert.equal(git(repo.root, 'status', '--porcelain'), before);
  assert.equal(log.since(0).length, 1);
  log.close();
});

test('a missed bug and a false alarm are told apart [verifier-trial#R3.S1, R3.S2]', async () => {
  const missed = await trial(trialFolder({ m: { breaks: ['R1.S1'], spec: spec('Exit code'), patch: PATCH } }));
  assert.match(missed.lines[0]!, /^m · mutant · missed /);
  assert.deepEqual([missed.results().cases[0]!.caught, missed.results().cases[0]!.falseAlarms], [false, []]);
  assert.equal(missed.results().summary, 'Caught 0 of 1 planted bugs · 0 of 0 control builds passed clean · cost $0.00');

  const alarm = await trial(trialFolder({ c: { breaks: [], spec: spec('Exit code', EMPTY_INPUT) } }));
  assert.match(alarm.lines[0]!, /^c · control · false alarm R2\.S1 /);
  assert.deepEqual(alarm.results().cases[0]!.falseAlarms, ['R2.S1']);
  assert.equal(alarm.results().summary, 'Caught 0 of 0 planted bugs · 0 of 1 control builds passed clean · cost $0.00');
});

test('a bad case is skipped, starts no verifier and counts for nothing [verifier-trial#R4.S1, R4.S2]', async () => {
  const folder = trialFolder({ a: A, b: B, c: { breaks: ['R1.S1'], spec: spec('Exit code'), patch: BAD_PATCH }, d: { breaks: ['R9.S9'], spec: spec('Exit code'), patch: PATCH } });
  const { code, lines, requests, results } = await trial(folder);
  assert.equal(code, 0);
  assert.equal(requests.length, 2);
  assert.equal(lines[2], `c · skipped: mutation.patch does not apply to ${commit}`);
  assert.equal(lines[3], 'd · skipped: breaks names R9.S9, which spec.md does not have');
  assert.equal(results().summary, 'Caught 1 of 1 planted bugs · 1 of 1 control builds passed clean · cost $0.00 · 2 skipped');
});

test('a verifier that stops short leaves its case skipped, and the next still runs [verifier-trial#R4]', async () => {
  const fake = new FakeRuntime(0);
  let calls = 0;
  const runtime: Runtime = {
    name: 'stops',
    run: async (request) => {
      calls += 1;
      if (calls === 1) return { ok: false, error: 'out of turns' };
      if (calls === 2) throw new Error('lost');
      return fake.run(request);
    },
  };
  const { lines, requests, results } = await trial(trialFolder({ a: A, b: B, c: B }), { runtime });
  assert.deepEqual(lines.slice(0, 2), ['a · skipped: the verifier stopped: out of turns', 'b · skipped: the verifier stopped: lost']);
  assert.equal(results().summary, 'Caught 0 of 0 planted bugs · 1 of 1 control builds passed clean · cost $0.00 · 2 skipped');
  for (const request of requests) assert.ok(!existsSync(request.cwd));
});

test('the command resolves the folder from where it was typed, and refuses an empty one [verifier-trial#R4.S3, R1.S1]', async () => {
  const script = path.resolve(import.meta.dirname, '../src/server/verify/trial/main.ts');
  const run = (from: string, folder: string) =>
    promisify(execFile)(process.execPath, ['--import', import.meta.resolve('tsx'), script, folder], {
      cwd: repo.root,
      env: { ...process.env, FACTREE_RUNTIME: 'fake', INIT_CWD: from },
    });

  const empty = path.join(base, 'empty');
  mkdirSync(empty);
  await assert.rejects(run(base, 'empty'), (error: { code: number; stdout: string }) => error.code === 1 && error.stdout === 'no cases in empty\n');
  assert.deepEqual(readdirSync(empty), []);

  const folder = trialFolder({ a: A, b: B });
  const { stdout } = await run(base, path.basename(folder));
  assert.match(stdout, /^a · mutant · caught .*\nb · control · clean .*\nCaught 1 of 1 planted bugs · 1 of 1 control builds passed clean · cost \$0\.00\n$/);
});
