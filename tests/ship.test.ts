// The last step: a proved build is pushed and a pull request opened for it, by itself.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime } from '../src/server/runtime/runtime.ts';
import type { Gh } from '../src/server/ship/pull-requests.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { projectSpecs, score } from '../src/shared/specs.ts';
import { nextMove, standing } from '../src/web/standing.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { tempRepo, waitFor } from './helpers.ts';

const SPEC = (sources = ['conversation'], purpose = "Export a team's links.", then = 'the report has 2 data rows') => `---
id: link-report
title: Link report
owner: maya
sources:
${sources.map((source) => `  - ${source}`).join('\n')}
retired: []
---
# Link report

## Purpose
${purpose}

## Scope
**In:** export. **Out:** import.
**Anti-goals:** dropped rows.

## Requirements

### Requirement: R1 Export
The export service SHALL include one row per active link.

#### Scenario: S1 Two links
- **GIVEN** a team with 2 active links
- **WHEN** an admin exports the team
- **THEN** ${then}

## Code
Not built yet.

## Decisions
None yet.

## Open questions
None yet.
`;

/** A repo with a spec saved by hand, optionally with a GitHub-like remote, and the app on it with a stubbed `gh`. */
async function world(t: { after: (fn: () => Promise<void>) => void }, remote: boolean, text = SPEC(), runtime: Runtime = new FakeRuntime()) {
  const repo = tempRepo();
  const origin = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-origin-')));
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  if (remote) {
    sh(origin, 'init', '-q', '--bare');
    sh(repo.root, 'remote', 'add', 'origin', origin);
    sh(repo.root, 'push', '-q', 'origin', 'main');
  }
  mkdirSync(path.join(repo.root, specFolder('link-report')), { recursive: true });
  writeFileSync(path.join(repo.root, specFile('link-report')), text);

  const calls: string[][] = [];
  /** GitHub, as far as `gh` shows it. A pull request is open until a test says otherwise. */
  const github = { prs: [] as { number: number; url: string; head: string; open: boolean; isCrossRepository?: boolean }[], merged: [] as string[], failCreate: false };
  const gh: Gh = async (args) => {
    calls.push(args);
    const value = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (args[0] === 'api') return 'priya';
    if (args[1] === 'list' && value('--state') === 'merged') return JSON.stringify(github.merged.map((headRefName) => ({ headRefName, author: { login: 'maya' }, mergedAt: '2026-11-30T10:00:00Z' })));
    if (args[1] === 'list') return JSON.stringify(github.prs.filter((pr) => pr.open && pr.head === value('--head')));
    if (github.failCreate) throw new Error('GitHub is down');
    const number = 7 + github.prs.length;
    const url = `https://github.com/acme/web/pull/${number}`;
    github.prs.push({ number, url, head: value('--head'), open: true });
    return `Creating pull request\n${url}`;
  };
  const app = await createApp({ repoRoot: repo.root, runtime, permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web'), pullRequests: gh });
  t.after(async () => {
    await app.close();
    repo.cleanup();
    rmSync(origin, { recursive: true, force: true });
  });
  const spec = () => projectSpecs(app.log.since(0)).specs[0]!;
  const proved = async (run: number) => {
    await waitFor(app.log, () => spec().run === run && !spec().verifying && score(spec()).passed === 1, 15000);
    await waitFor(app.log, (event) => (event.type === 'pr.opened' || event.type === 'pr.skipped') && event.seq > (app.log.since(0).findLast((e) => e.type === 'lane.created' && e.data.role === 'verify')?.seq ?? 0), 15000);
  };
  /** The first build, from the one key that a spec saved by hand waits for, to its pull request. */
  const build = async () => {
    await app.specs.scan();
    await fetch(`http://127.0.0.1:${await listen(app)}/api/specs/link-report/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await proved(1);
  };
  /** A later build: one agent adds a commit to the last one, and the verifier proves it again. */
  const buildAgain = async () => {
    const run = spec().run + 1;
    await app.lanes.start('Improve it', { specId: 'link-report', from: projectLine(app.log.since(0)).lanes.find((lane) => lane.id === spec().verifiedLaneId)!.branch });
    const asked = await waitFor(app.log, (event) => event.type === 'permission.requested' && !app.log.since(0).some((other) => other.type === 'permission.resolved' && other.data.requestId === event.data.requestId), 15000);
    if (asked.type === 'permission.requested') app.lanes.answer(asked.laneId, asked.data.requestId, true);
    await proved(run);
  };
  const branches = () => sh(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter((name) => name !== 'main');
  const opened = () => app.log.since(0).flatMap((event) => (event.type === 'pr.opened' ? [event.data] : []));
  /** A branch on origin that a person pushed. Returns its commit. */
  const personal = (name: string) => {
    const commit = sh(repo.root, 'commit-tree', '-p', 'main', '-m', `by hand: ${name}`, 'main^{tree}');
    sh(repo.root, 'push', '-q', 'origin', `${commit}:refs/heads/${name}`);
    return commit;
  };
  const write = (file: string, body: string) => writeFileSync(path.join(repo.root, file), body);
  const at = (branch: string) => sh(origin, 'rev-parse', `refs/heads/${branch}`);
  const head = () => sh(repo.root, 'rev-parse', projectLine(app.log.since(0)).lanes.find((lane) => lane.id === spec().verifiedLaneId)!.branch);
  return { app, repo, origin, sh, calls, github, spec, proved, build, buildAgain, branches, opened, personal, write, at, head };
}

test('when every scenario is proved the build is pushed and a pull request opens by itself, with no spec file in it [local-specs#R2.S1]', async (t) => {
  const w = await world(t, true);
  await w.app.specs.scan();
  // One key for a spec saved by hand; everything after it happens by itself.
  await fetch(`http://127.0.0.1:${await listen(w.app)}/api/specs/link-report/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await w.proved(1);

  const opened = w.app.log.since(0).find((event) => event.type === 'pr.opened')!;
  assert.ok(opened.type === 'pr.opened');
  assert.deepEqual({ number: opened.data.number, url: opened.data.url, branch: opened.data.branch, base: opened.data.base, updated: opened.data.updated }, { number: 7, url: 'https://github.com/acme/web/pull/7', branch: 'feat/link-report', base: 'main', updated: false });

  // What the reviewer gets: the build, and nothing of Factree's own, in any of its commits.
  const files = w.sh(w.origin, 'ls-tree', '-r', '--name-only', 'feat/link-report').split('\n');
  const touched = w.sh(w.origin, 'log', '--name-only', '--format=', 'main..feat/link-report').split('\n');
  for (const file of [...files, ...touched]) assert.doesNotMatch(file, /^\.factree\/|(^|\/)(spec|design|tasks)\.md$/);
  assert.ok(files.some((file) => file.startsWith('fake/')), 'the work is there');
  assert.equal(w.sh(w.repo.root, 'rev-parse', 'main'), w.sh(w.origin, 'rev-parse', 'main'), 'nothing was merged into the person\'s branch or pushed to it');

  const create = w.calls.find((args) => args[1] === 'create')!;
  assert.deepEqual(create.slice(0, 8), ['pr', 'create', '--base', 'main', '--head', 'feat/link-report', '--title', 'Link report']);
  const body = create[create.indexOf('--body') + 1]!;
  assert.match(body, /1 of 1 scenarios/);
  assert.match(body, /\| R1\.S1 Two links \| fake · 0\.1s \|/);
  assert.match(body, /Export a team's links\./);
  // multi-repo-workspace R13.S1: in one repo nothing is linked together, and no event names a repo.
  assert.doesNotMatch(body, /Merge in this order/);
  assert.ok(!w.calls.some((args) => args[1] === 'edit'));
  assert.ok(w.app.log.since(0).every((event) => !(event.type === 'branch.pushing' || event.type === 'pr.opened') || !('repo' in event.data)));

  // The pages say so.
  assert.equal(w.spec().pr?.number, 7);
  assert.equal(standing(w.spec(), projectLine(w.app.log.since(0)).lanes).at(-1)!.text, '1/1 proved · PR #7');
});

test('with no remote there is no pull request, and the page says why', async (t) => {
  const w = await world(t, false);
  await w.app.specs.scan();
  await fetch(`http://127.0.0.1:${await listen(w.app)}/api/specs/link-report/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await w.proved(1);
  assert.equal(w.spec().pr, undefined);
  // needs-you R6.S4: the Verify step prints this reason after "No pull request was opened:", so it names no key.
  assert.equal(w.spec().prSkipped, 'this repo has no remote called origin');
  // R6.S6: Home's row for it is done and does not say "merge". The build is still on its branch.
  const lanes = projectLine(w.app.log.since(0)).lanes;
  assert.deepEqual(nextMove(w.spec(), lanes), { group: 'done', hint: 'proved · no PR', href: '#/spec/link-report/build' });
  const built = lanes.find((lane) => lane.id === w.spec().verifiedLaneId)!;
  assert.equal(built.closed, undefined);
  assert.notEqual(w.sh(w.repo.root, 'rev-parse', built.branch), w.sh(w.repo.root, 'rev-parse', 'main'));
  assert.equal(w.calls.length, 0, 'the GitHub CLI was never called');
});

const RULE = (form: string) => `# Rules\n\nName branches ${form}.\n`;

test('a written rule names the branch, and the person is asked nothing', async (t) => {
  const cases: { name: string; text?: string; files: Record<string, string>; merged?: string[]; branch: string }[] = [
    { name: 'R1.S1', files: { 'CONTRIBUTING.md': RULE('`feature/<description>` or `bugfix/<description>`') }, branch: 'feature/link-report' },
    { name: 'R1.S2', text: SPEC(['ABC-123', 'ABC-200']), files: { 'CLAUDE.md': 'Branches: `feat/<TICKET>-<description>`\n' }, branch: 'feat/ABC-123-link-report' },
    { name: 'R1.S3', files: { 'CLAUDE.md': 'Branches: `feat/<TICKET>-<description>`\n' }, branch: 'feat/link-report' },
    { name: 'R1.S4', files: { 'CLAUDE.md': RULE('`work/<description>`'), 'CONTRIBUTING.md': RULE('`topic/<description>`') }, branch: 'work/link-report' },
    { name: 'R1.S5', files: { 'CONTRIBUTING.md': RULE('`topic/<description>`') }, merged: Array(10).fill('feat/login-page'), branch: 'topic/link-report' },
    { name: 'R2.S1', files: {}, merged: [...Array(6).fill('feature/login_page'), 'patch-1', 'patch-2'], branch: 'feature/link_report' },
    { name: 'R3.S2', text: SPEC(undefined, 'Fix the bug that lets expired links still open.'), files: {}, merged: Array(6).fill('factree/x'), branch: 'fix/link-report' },
  ];
  for (const { name, text, files, merged, branch } of cases) {
    await t.test(name, async (t) => {
      const w = await world(t, true, text);
      for (const [file, body] of Object.entries(files)) w.write(file, body);
      w.github.merged = merged ?? [];
      await w.build();
      assert.deepEqual(w.branches(), [branch]);
      assert.equal(w.opened()[0]!.branch, branch);
      const events = w.app.log.since(0);
      const namer = projectLine(events).lanes.find((lane) => lane.role === 'name')!;
      assert.equal(namer.state, 'landed');
      assert.ok(!events.some((event) => event.laneId === namer.id && (event.type === 'question.asked' || event.type === 'permission.requested')));
    });
  }
});

test('R3.S5 an agent that fails, or names nothing usable, costs the style and not the pull request', async (t) => {
  t.after(() => void delete process.env.FACTREE_FAKE_NAMING);
  for (const scripted of ['fail', JSON.stringify({ type: 'feat', claude_rule: 'feat/..{id}' })]) {
    process.env.FACTREE_FAKE_NAMING = scripted;
    const w = await world(t, true);
    await w.build();
    assert.deepEqual(w.branches(), ['feat/link-report']);
    assert.equal(w.spec().pr?.number, 7);
  }
});

test('R4 a person\'s branches are left as they were', async (t) => {
  const w = await world(t, true);
  const theirs = [w.personal('feat/link-report'), w.personal('feat/link-report-2')];
  await w.build();
  assert.equal(w.opened()[0]!.branch, 'feat/link-report-3');
  assert.deepEqual([w.at('feat/link-report'), w.at('feat/link-report-2')], theirs);
  assert.equal(w.at('feat/link-report-3'), w.head());
});

test('R4 a branch that appears just before the push is not overwritten', async (t) => {
  const w = await world(t, true);
  let theirs = '';
  // Appending is synchronous: this runs after the name was found free and before the push.
  w.app.log.subscribe((event) => {
    if (event.type === 'branch.pushing' && theirs === '') theirs = w.personal('feat/link-report');
  });
  await w.build();
  assert.equal(w.opened()[0]!.branch, 'feat/link-report-2');
  assert.equal(w.at('feat/link-report'), theirs);

  // Their pull request from the name that was tried is not the spec's, though the log names the branch.
  w.github.prs[0]!.open = false;
  w.github.prs.push({ number: 90, url: 'https://github.com/acme/web/pull/90', head: 'feat/link-report', open: true });
  await w.buildAgain();
  assert.equal(w.opened()[1]!.updated, false);
  assert.equal(w.opened()[1]!.branch, 'feat/link-report-2');
  assert.equal(w.at('feat/link-report'), theirs);
});

test('R4.S3 the spec\'s own earlier branch is used again, also when its pull request never opened', async (t) => {
  const w = await world(t, true);
  w.github.failCreate = true;
  await w.build();
  assert.equal(w.spec().prSkipped, 'GitHub is down');
  assert.deepEqual(w.branches(), ['feat/link-report']);
  w.github.failCreate = false;
  await w.buildAgain();
  assert.equal(w.spec().pr?.number, 7);

  w.github.prs[0]!.open = false; // merged, its branch still there
  await w.buildAgain();
  assert.equal(w.spec().pr?.number, 8);
  assert.deepEqual(w.branches(), ['feat/link-report']);
  assert.equal(w.at('feat/link-report'), w.head());
});

test('R5 an open pull request keeps its branch, and nothing is named', async (t) => {
  const w = await world(t, true);
  await w.build();
  w.write('CLAUDE.md', RULE('`work/<description>`'));
  // A person rewrote the branch meanwhile: it is still that pull request's.
  w.sh(w.repo.root, 'push', '-q', '--force', 'origin', `${w.sh(w.repo.root, 'commit-tree', '-p', 'main', '-m', 'rebased', 'main^{tree}')}:refs/heads/feat/link-report`);
  await w.buildAgain();
  assert.deepEqual(w.branches(), ['feat/link-report']);
  assert.equal(w.at('feat/link-report'), w.head());
  assert.deepEqual(w.opened().map(({ number, updated }) => ({ number, updated })), [{ number: 7, updated: false }, { number: 7, updated: true }]);
  assert.equal(projectLine(w.app.log.since(0)).lanes.filter((lane) => lane.role === 'name').length, 1);
});

test('R5.S2 a pull request from before this change is found on factree/<id>; a fork\'s is not', async (t) => {
  const w = await world(t, true);
  w.personal('factree/link-report');
  w.github.prs.push({ number: 3, url: 'https://github.com/acme/web/pull/3', head: 'factree/link-report', open: true, isCrossRepository: true });
  w.github.prs.push({ number: 7, url: 'https://github.com/acme/web/pull/7', head: 'factree/link-report', open: true });
  await w.build();
  assert.deepEqual(w.branches(), ['factree/link-report']);
  assert.equal(w.at('factree/link-report'), w.head());
  assert.equal(w.spec().pr?.number, 7);
  assert.ok(!w.calls.some((args) => args[1] === 'create'));
});

/** The scripted runtime, with a branch namer that works until it is stopped or let go. */
function slowNamer(): { runtime: Runtime; letGo: () => void } {
  const fake = new FakeRuntime();
  let letGo = () => {};
  const gone = new Promise<void>((resolve) => (letGo = resolve));
  return {
    letGo,
    runtime: {
      name: 'fake',
      run: async (request) => {
        if (!request.signal.aborted && request.tools?.some((lent) => lent.name === 'report_naming')) {
          await Promise.race([gone, new Promise((resolve) => request.signal.addEventListener('abort', resolve, { once: true }))]);
        }
        return fake.run(request);
      },
    },
  };
}

test('a spec deleted, or a build discarded, while its branch is being named is not pushed', async (t) => {
  for (const what of ['delete', 'discard'] as const) {
    const { runtime, letGo } = slowNamer();
    const w = await world(t, true, undefined, runtime);
    await w.app.specs.scan();
    const api = `http://127.0.0.1:${await listen(w.app)}/api`;
    await fetch(`${api}/specs/link-report/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await waitFor(w.app.log, (event) => event.type === 'lane.created' && event.data.role === 'name', 15000);
    if (what === 'delete') w.app.log.append('spec:link-report', { type: 'spec.deleted', data: { specId: 'link-report' } });
    else w.app.log.append(w.spec().verifiedLaneId!, { type: 'lane.discarded', data: {} });
    letGo();
    await w.app.settled();
    assert.deepEqual(w.branches(), [], what);
    assert.equal(w.opened().length, 0);
    if (what === 'discard') assert.equal(w.spec().prSkipped, 'the build was discarded');
  }
});

test('shutting down stops the branch namer, and the pull request still opens', async (t) => {
  const { runtime } = slowNamer();
  const w = await world({ after: () => {} }, true, undefined, runtime);
  t.after(() => {
    w.repo.cleanup();
    rmSync(w.origin, { recursive: true, force: true });
  });
  await w.app.specs.scan();
  await fetch(`http://127.0.0.1:${await listen(w.app)}/api/specs/link-report/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await waitFor(w.app.log, (event) => event.type === 'lane.created' && event.data.role === 'name', 15000);
  await w.app.close();
  assert.deepEqual(w.branches(), ['feat/link-report']);
  assert.equal(w.github.prs.length, 1);
});

const listen = (app: Awaited<ReturnType<typeof createApp>>): Promise<number> =>
  new Promise((resolve) => app.server.listen(0, '127.0.0.1', () => resolve((app.server.address() as { port: number }).port)));
