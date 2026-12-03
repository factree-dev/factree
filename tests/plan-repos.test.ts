// specs/multi-repo-workspace: each task of a plan in exactly one repo. A scripted planner; no model is called.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/server/app.ts';
import type { Runtime } from '../src/server/runtime/runtime.ts';
import { parsePlan, planProblem, withRepos } from '../src/server/specs/plan.ts';
import { specFile, specFolder } from '../src/shared/home.ts';
import { projectLine } from '../src/shared/lanes.ts';
import { projectSpecs } from '../src/shared/specs.ts';
import { standing } from '../src/web/standing.ts';
import { initRepo, tempRepo, tempWorkspace, waitFor } from './helpers.ts';

type Scope = { after: (fn: () => Promise<void> | void) => void };

const SPEC = `---
id: links
title: Links
owner: maya
sources:
  - conversation
retired: []
---
# Links

## Purpose
List a team's links.

## Scope
**In:** a list. **Out:** import.
**Anti-goals:** dropped rows.

## Requirements

### Requirement: R1 List
The service SHALL list the links of a team.

#### Scenario: S1 Two links
- **GIVEN** a team with 2 links
- **WHEN** the list is opened
- **THEN** it has 2 rows
`;

const design = (cited: string) => `## Approach\nBuild it.\n\n## Patterns followed\n- New code sits beside \`${cited}\`.\n\n## Decisions\n- One task per repo, because a pull request lives in one.\n`;
const tasks = (...touches: string[]) => touches.map((files, index) => `## T${index + 1} · Task ${index + 1}\ncovers: R1.S1\ntouches: ${files}\ndepends_on:\n`).join('\n');

/** A factory on `root` with the spec `links` approved, and what a planner that writes these tasks leaves. */
async function planned(t: Scope, { root, cleanup }: { root: string; cleanup: () => void }, text: string, cited: string, meanwhile = () => {}) {
  mkdirSync(path.join(root, specFolder('links')), { recursive: true });
  writeFileSync(path.join(root, specFile('links')), SPEC);
  const said: string[] = [];
  let brief = '';
  const runtime: Runtime = {
    name: 'scripted',
    async run(request) {
      const check = request.tools?.find((tool) => tool.name === 'check_plan');
      if (!check) return { ok: false, error: 'only the plan matters here' };
      brief = request.prompt;
      meanwhile();
      writeFileSync(path.join(root, specFile('links', 'design.md')), design(cited));
      writeFileSync(path.join(root, specFile('links', 'tasks.md')), text);
      said.push(await check.handle({}));
      return { ok: true };
    },
  };
  const app = await createApp({ repoRoot: root, runtime, permissionMode: 'acceptEdits', webRoot: path.join(root, 'no-web'), pullRequests: false });
  t.after(async () => {
    await app.close();
    cleanup();
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as { port: number };
  app.approvals.approve('links', 'Test');
  await fetch(`http://127.0.0.1:${port}/api/specs/links/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await waitFor(app.log, (event) => event.type === 'spec.planned');
  await app.settled();
  const spec = projectSpecs(app.log.since(0)).specs[0]!;
  const { lanes } = projectLine(app.log.since(0));
  return { plan: spec.plan!, said: said[0], brief, planStep: standing(spec, lanes).find((station) => station.name === 'Plan')!.text, builders: lanes.filter((lane) => lane.role === 'build').length };
}

test('tasks in two repos: the plan is ready and each task has its repo [R4.S1]', async (t) => {
  const text = tasks('backend/app/links.rb, backend/spec/links_spec.rb', 'frontend/src/Links.tsx');
  const { plan, said, brief } = await planned(t, tempWorkspace(['backend', 'frontend']), text, 'backend/README.md');
  assert.equal(plan.problem, null);
  assert.deepEqual(plan.tasks.map((task) => task.repo), ['backend', 'frontend']);
  assert.equal(said, 'Ready: 2 tasks, every scenario covered.');
  assert.match(brief, /it holds the repositories backend, frontend\./);
});

test('a task that is not in exactly one repo stops the build, and the plan says why [R4.S2, R4.S3, R4.S4]', async (t) => {
  const refused: [touches: string, why: string][] = [
    ['backend/app/links.rb, frontend/src/Links.tsx', 'T1 touches two repos: backend and frontend'],
    ['docs/notes.md', 'T1 touches docs/notes.md, which is in no repo'],
    ['', 'T1 touches no file, so it has no repo'],
  ];
  for (const [touches, why] of refused) {
    const folder = tempWorkspace(['backend', 'frontend']);
    mkdirSync(path.join(folder.root, 'docs'));
    const result = await planned(t, folder, tasks(touches), 'backend/README.md');
    assert.equal(result.plan.problem, why);
    assert.equal(result.said, `Not ready: ${why}.`);
    assert.ok(result.planStep.includes(why), result.planStep);
    assert.equal(result.plan.tasks[0]!.repo, undefined);
    assert.equal(result.builders, 0);
  }
});

test('a repo that appears while Factree runs can have a task [R2.S4]', async (t) => {
  const folder = tempWorkspace(['backend']);
  const { plan } = await planned(t, folder, tasks('mobile/src/app.ts'), 'mobile/README.md', () => initRepo(path.join(folder.root, 'mobile')));
  assert.equal(plan.problem, null);
  assert.equal(plan.tasks[0]!.repo, 'mobile');
});

test('in one repo a task may touch anything, and has no repo [R13.S1]', async (t) => {
  const { plan, brief } = await planned(t, tempRepo(), tasks('./src/a.ts, docs/notes.md'), 'README.md');
  assert.equal(plan.problem, null);
  assert.deepEqual(plan.tasks, [{ id: 'T1', name: 'Task 1', covers: ['R1.S1'], touches: ['./src/a.ts', 'docs/notes.md'], dependsOn: [] }]);
  assert.doesNotMatch(brief, /repositories/);
});

test('a path is read as the file it leads to, not by how it is spelled', () => {
  const repos = ['api', 'backend', 'frontend'];
  const read = (touches: string) => {
    const plan = parsePlan(design('README.md'), tasks(touches));
    const [task] = withRepos(plan.tasks, repos);
    return [planProblem(plan, ['R1.S1'], () => true, repos), task!.repo, task!.touches];
  };
  assert.deepEqual(read('./backend/a.ts, backend/lib/../b.ts'), [null, 'backend', ['backend/a.ts', 'backend/b.ts']]);
  assert.deepEqual(read('backend/../frontend/a.ts, backend/a.ts')[0], 'T1 touches two repos: frontend and backend');
  assert.deepEqual(read('api/a, backend/a, frontend/a')[0], 'T1 touches 3 repos: api, backend and frontend');
  for (const stray of ['../backend/a.ts', '/backend/a.ts', 'backend-old/a.ts', 'docker-compose.yml']) assert.equal(read(`backend/a.ts, ${stray}`)[0], `T1 touches ${stray}, which is in no repo`);
});
