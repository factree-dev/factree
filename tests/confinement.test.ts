import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { addWorktree } from '../src/server/git/repo.ts';
import { confinement, everyOtherName, folderConfinement } from '../src/server/lanes/confinement.ts';
import type { Tree } from '../src/shared/work.ts';
import { tempRepo, tempWorkspace } from './helpers.ts';

const isPattern = (entry: string) => /[*?[\]]/.test(entry);

/**
 * How the bundled sandbox reads a pattern: inside a set it escapes special characters, `^` included, and it
 * covers whatever lies under a match. A backslash in a set may then count as an escape or as itself, so both are tried.
 */
function matches(pattern: string, target: string): boolean {
  const regex = (backslash: string) =>
    new RegExp(
      `^${pattern.replace(/\[([^\]]*)\]|\*|\?|[.^$+{}()|\\]/g, (token, members?: string) =>
        members !== undefined ? `[${members.replace(/[.^$+{}()|\\]/g, `${backslash}$&`)}]` : token === '*' ? '[^/]*' : token === '?' ? '[^/]' : `\\${token}`,
      )}(/.*)?$`,
    );
  const [escaped, literal] = [regex('\\').test(target), regex('\\\\').test(target)];
  assert.equal(escaped, literal, `${pattern} reads two ways for ${target}`);
  return escaped;
}

const covered = (entries: string[], target: string) => entries.some((entry) => matches(entry, target));

test('a lane in the checkout: everything beside its folder is protected, at every level [local-specs#R3.S1]', async () => {
  const repo = tempRepo();
  const at = (...parts: string[]) => path.join(repo.root, '.factree', ...parts);
  for (const folder of [at('worktrees', 'lane-1'), at('specs', 'x'), at('specs', 'y')]) mkdirSync(folder, { recursive: true });
  for (const file of ['events.db', 'events.db-wal']) writeFileSync(at(file), '');
  const listed = async (inPlace: string) => (await confinement(repo.root, inPlace)).protected.filter((entry) => !isPattern(entry));

  const spec = await confinement(repo.root, '.factree/specs');
  assert.deepEqual(spec.writable, []);
  for (const entry of [path.join(repo.root, 'README.md'), path.join(repo.root, '.git'), at('events.db'), at('events.db-wal'), at('worktrees')]) {
    assert.ok(spec.protected.includes(entry), entry);
  }
  for (const target of [at(), at('specs'), at('specs', 'x', 'spec.md'), at('specs', 'new', 'spec.md')]) {
    assert.equal(covered(spec.protected, target), false, `${target} stays writable`);
  }

  const planner = await confinement(repo.root, path.join('.factree', 'specs', 'x'));
  assert.ok(planner.protected.includes(at('specs', 'y')), "another spec's folder");
  assert.ok(planner.protected.includes(at('events.db')));
  assert.equal(covered(planner.protected, at('specs', 'x', 'design.md')), false);
  assert.ok((await listed('.factree/specs/')).includes(at('events.db')), 'a trailing slash changes nothing');
  repo.cleanup();
});

test('a folder on the way that does not exist yet stops nothing; a worktree lane may write the git directory', async () => {
  const repo = tempRepo();
  const { protected: entries } = await confinement(repo.root, '.factree/specs/x');
  assert.ok(entries.includes(path.join(repo.root, 'README.md')));
  assert.equal(covered(entries, path.join(repo.root, '.factree', 'specs', 'x', 'design.md')), false);
  assert.deepEqual(await confinement(repo.root, undefined), { writable: [path.join(repo.root, '.git')], protected: [] });
  repo.cleanup();
});

test('on macOS alone, names that do not exist yet are protected too [local-specs#R3.S1]', async () => {
  const repo = tempRepo();
  const { protected: entries } = await confinement(repo.root, '.factree/specs');
  const mac = process.platform === 'darwin';
  assert.equal(entries.some(isPattern), mac);
  for (const target of ['src/new.ts', '.env', '.factree/events.db-shm']) assert.equal(covered(entries, path.join(repo.root, target)), mac, target);
  repo.cleanup();
});

test('the patterns match every other name and never the folder gone into', () => {
  for (const name of ['.factree', 'specs', 'a-z09Z']) {
    const patterns = everyOtherName('/repo', name);
    assert.equal(covered(patterns, `/repo/${name}`), false, name);
    assert.equal(covered(patterns, `/repo/${name}/inside/file`), false, name);
    assert.equal(covered(patterns, '/repo'), false);
    // macOS takes the second hyphen of ` --0` for the start of a range, which JavaScript's regexes do not.
    for (const pattern of patterns) assert.doesNotMatch(pattern, /\[[^\]]*--[^\]]/, pattern);
    for (let at = 0; at < name.length; at += 1) {
      const start = name.slice(0, at);
      if (start !== '' && start !== '.') assert.ok(covered(patterns, `/repo/${start}`), `stops at ${start}`);
      for (let code = 32; code < 127; code += 1) {
        const char = String.fromCharCode(code);
        if (char === '/' || char === name[at]) continue;
        assert.ok(covered(patterns, `/repo/${start}${char}`), `${start}${char}`);
        assert.ok(covered(patterns, `/repo/${start}${char}${name.slice(at + 1)}`), `${char} at ${at} of ${name}`);
      }
    }
    assert.ok(covered(patterns, `/repo/${name}2`));
  }
});

test("a task's shell may write in its repo and not in what lies beside it [multi-repo-workspace#R6.S2]", async () => {
  const { root, cleanup } = tempWorkspace(['backend', 'front_end']);
  const folder = path.join(root, '.factree/worktrees/lane-1');
  const trees: Tree[] = ['backend', 'front_end'].map((repo) => ({ repo, dir: path.join(folder, repo), branch: repo === 'front_end' ? 'factree/lane-1' : '', baseRef: 'HEAD', base: 'HEAD' }));
  for (const tree of trees) await addWorktree(path.join(root, tree.repo), tree.dir, tree.branch, tree.baseRef);
  writeFileSync(path.join(folder, 'notes.md'), '');

  const task = await folderConfinement(folder, trees, 'front_end');
  assert.deepEqual(task.writable, [path.join(root, 'front_end/.git')]);
  for (const file of ['backend/app/links.rb', 'notes.md']) assert.ok(covered(task.protected, path.join(folder, file)), file);
  for (const file of ['front_end', 'front_end/src/Links.tsx']) assert.equal(covered(task.protected, path.join(folder, file)), false, file);

  const verifier = await folderConfinement(folder, trees.map((tree) => ({ ...tree, branch: '' })), undefined);
  assert.deepEqual(verifier, { writable: [], protected: [] });
  cleanup();
});
