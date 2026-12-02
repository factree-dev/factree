// specs/local-specs: specs, designs and tasks live in .factree/specs, which git ignores.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import { FakeRuntime } from '../src/server/runtime/fake.ts';
import type { Runtime, SessionRequest } from '../src/server/runtime/runtime.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { losses } from '../src/web/deletion.ts';
import { tempRepo, waitFor } from './helpers.ts';

const SPEC = `---
id: link-report
title: Link report
owner: maya
sources:
  - conversation
retired: []
---
# Link report

## Purpose
Export a team's links.

## Scope
**In:** export. **Out:** import.
**Anti-goals:** dropped rows.

## Requirements

### Requirement: R1 Export
The export service SHALL include one row per active link.

#### Scenario: S1 Two links
- **GIVEN** a team with 2 active links
- **WHEN** an admin exports the team
- **THEN** the report has 2 data rows

## Code
Not built yet.

## Decisions
None yet.

## Open questions
None yet.
`;

type Scope = { after: (fn: () => Promise<void> | void) => void };

const save = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const status = (root: string) => execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: root }).toString();

/** The app on `repo`, with every session's request kept. */
async function start(t: Scope, repo: ReturnType<typeof tempRepo>) {
  const requests: SessionRequest[] = [];
  const fake = new FakeRuntime();
  const runtime: Runtime = { name: 'fake', run: (request) => (requests.push(request), fake.run(request)) };
  const app = await createApp({ repoRoot: repo.root, runtime, permissionMode: 'acceptEdits', webRoot: path.join(repo.root, 'no-web'), pullRequests: false });
  t.after(async () => {
    await app.close();
    repo.cleanup();
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return { app, requests, base: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, specs: () => projectSpecs(app.log.since(0)).specs };
}

test('written and planned by agents: three files in .factree/specs, a clean git status, and no other file writable [local-specs#R1.S1, R3.S2, R3.S3]', async (t) => {
  const repo = tempRepo();
  const { app, requests, base, specs } = await start(t, repo);
  const post = (url: string, body: unknown) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const { laneId } = (await (await post('/api/specs', { request: 'Link report' })).json()) as { laneId: string };
  const asked = await waitFor(app.log, (event) => event.type === 'question.asked');
  assert.ok(asked.type === 'question.asked');
  await post(`/api/lanes/${laneId}/questions/${asked.data.questionId}`, { answer: 'retry once' });
  await waitFor(app.log, (event) => event.type === 'spec.planned');
  // The build follows by itself: let it end, so nothing is left running when the app closes.
  await waitFor(app.log, () => specs()[0]!.run === 1 && !specs()[0]!.verifying, 15000);

  assert.deepEqual(readdirSync(path.join(repo.root, specFolder('link-report'))).sort(), ['design.md', 'spec.md', 'tasks.md']);
  assert.equal(specs()[0]!.plan?.problem, null);
  assert.equal(specs()[0]!.path, '.factree/specs/link-report/spec.md');
  assert.equal(status(repo.root), '');
  assert.equal(existsSync(path.join(repo.root, 'specs')), false);

  const may = async (request: SessionRequest, file: string) => (await request.beforeEdit(path.join(repo.root, file))).proceed;
  const [writer, planner] = [requests[0]!, requests[1]!];
  for (const file of ['README.md', '.factree/events.db', 'specs/link-report/spec.md']) assert.equal(await may(writer, file), false, file);
  assert.equal(await may(writer, specFile('link-report')), true);
  for (const file of ['README.md', '.factree/events.db', specFile('link-report'), specFile('other', 'design.md')]) assert.equal(await may(planner, file), false, file);
  assert.equal(await may(planner, specFile('link-report', 'design.md')), true);
});

test('a spec saved by hand is listed within 5 seconds [local-specs#R1.S2]', async (t) => {
  const repo = tempRepo();
  const { app, specs } = await start(t, repo);
  assert.deepEqual(specs(), []);
  save(repo.root, specFile('link-report'), SPEC);
  await waitFor(app.log, (event) => event.type === 'spec.loaded', 5000);
  assert.deepEqual(specs().map((spec) => spec.id), ['link-report']);
});

test("the repo's own specs folder is not read [local-specs#R1.S3]", async (t) => {
  const repo = tempRepo();
  save(repo.root, 'specs/link-report/spec.md', SPEC);
  const { app, specs } = await start(t, repo);
  await app.specs.scan();
  assert.deepEqual(specs(), []);
});

test('factree check reads .factree/specs, fails on an error, and keeps the folder out of git status [local-specs#R1.S4]', (t) => {
  const repo = tempRepo();
  t.after(repo.cleanup);
  const cli = path.resolve(import.meta.dirname, '../src/server/cli.ts');
  const check = (...args: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), cli, 'check', ...args], { cwd: repo.root, encoding: 'utf8' });

  assert.match(check().stdout, /A spec lives at \.factree\/specs\/<capability>\/spec\.md/);
  save(repo.root, specFile('link-report'), SPEC.replace(/- \*\*THEN\*\*.*\n/, ''));
  assert.notEqual(status(repo.root), '');
  const failed = check('link-report');
  assert.match(failed.stdout, /ERROR .*R1\.S1/);
  assert.equal(failed.status, 1);
  assert.equal(status(repo.root), '');

  save(repo.root, specFile('link-report'), SPEC);
  assert.equal(check().status, 0);
});

test('the delete confirmation says the files are not in git and cannot be brought back [local-specs#R5.S1]', () => {
  assert.equal(losses('link-report', [])[0], '.factree/specs/link-report/ · not in git, cannot be brought back');
});
