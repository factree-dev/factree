// Which name is wanted (the rule, the history, the fallback), and which is free on `origin`.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { branchName } from '../src/server/ship/branch-name.ts';
import { freeBranch, isOwn, originHeads } from '../src/server/ship/free-branch.ts';
import type { Gh } from '../src/server/ship/pull-requests.ts';
import { tempRepo } from './helpers.ts';

const repo = tempRepo();
const origin = realpathSync(mkdtempSync(path.join(tmpdir(), 'factree-origin-')));
after(() => {
  repo.cleanup();
  rmSync(origin, { recursive: true, force: true });
});
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.root, stdio: 'pipe' }).toString().trim();
execFileSync('git', ['init', '-q', '--bare'], { cwd: origin });
git('remote', 'add', 'origin', origin);

const spec = { id: 'link-report', sources: ['conversation'] };
const none: Gh = async () => '';
/** Merged pull requests as `gh` lists them: the first is the newest. */
const history = (branches: string[], login = 'priya'): Gh => async (args) =>
  args[0] === 'api' ? login : JSON.stringify(branches.map((headRefName, at) => ({ headRefName, author: { login: /^(maya|john)\//.exec(headRefName)?.[1] ?? 'ana' }, mergedAt: new Date(Date.UTC(2026, 10, 30) - at * 3_600_000).toISOString() })));
const times = (count: number, name: (n: number) => string) => Array.from({ length: count }, (_, n) => name(n));

test('a written rule is filled in, the first of them, and the history is not asked', async () => {
  const never: Gh = () => Promise.reject(new Error('not asked'));
  assert.equal(await branchName(repo.root, spec, { type: 'feat', rules: ['work/{id}', 'topic/{id}'] }, never), 'work/link-report');
  const ticket = { type: 'feat' as const, rules: ['feat/{ticket}-{id}'] };
  assert.equal(await branchName(repo.root, { ...spec, sources: ['ABC-123', 'ABC-200'] }, ticket, never), 'feat/ABC-123-link-report');
  assert.equal(await branchName(repo.root, spec, ticket, never), 'feat/link-report');
});

test('a rule that gives no valid name falls to the type, not to the history', async () => {
  const shared = history(times(10, (n) => `topic/page-${n}`));
  for (const rule of ['feat/..{id}', '-{id}', 'feat/{id}.lock', 'no description', '{id}~1']) assert.equal(await branchName(repo.root, spec, { type: 'fix', rules: [rule] }, shared), 'fix/link-report', rule);
  assert.equal(await branchName(repo.root, spec, { type: 'fix', rules: ['{user}/{id}'] }, () => Promise.reject(new Error('signed out'))), 'fix/link-report');
});

test('with no rule, the style of the 30 pull requests merged last decides', async () => {
  const name = (cli: Gh) => branchName(repo.root, spec, { type: 'feat', rules: [] }, cli);
  assert.equal(await name(history([...times(6, (n) => `feature/team_list${n}`), 'patch-1', 'patch-2'])), 'feature/link_report');
  assert.equal(await name(history([...times(12, (n) => `factree/a-${n}`), ...times(8, (n) => `dependabot/b-${n}`), ...times(5, (n) => `feature/login-page${n}`)])), 'feature/link-report');
  assert.equal(await name(history([...times(5, (n) => `maya/login-page${n}`), ...times(5, (n) => `john/team-list${n}`)])), 'priya/link-report');
  assert.equal(await name(history(times(4, (n) => `feature/login-page${n}`))), 'feat/link-report');
  assert.equal(await name(history([...times(5, (n) => `feature/login-page${n}`), ...times(5, (n) => `login_page${n}`)])), 'feat/link-report');
  // However gh orders them, the older ones past the 30th have no say.
  const old: Gh = async (args) => {
    const merged = JSON.parse(await history([...times(30, (n) => `topic/a-b${n}`), ...times(40, (n) => `old_${n}`)])(args, '')) as unknown[];
    return JSON.stringify(merged.reverse());
  };
  assert.equal(await name(old), 'topic/link-report');
});

test('no report, no history or an unreadable one: the type and the id', async () => {
  assert.equal(await branchName(repo.root, spec, null, history(times(10, (n) => `topic/page-${n}`))), 'feat/link-report');
  for (const cli of [none, (async () => 'not json') as Gh, (() => Promise.reject(new Error('rate limit'))) as Gh]) {
    assert.equal(await branchName(repo.root, spec, { type: 'docs', rules: [] }, cli), 'docs/link-report');
  }
});

test('a name is free when origin has neither it nor anything under it, and never sits under a branch', async () => {
  const free = (names: string[], wanted: string) => freeBranch(repo.root, new Map(names.map((name) => [name, 'c0'])), wanted, []);
  assert.equal(await free([], 'feat/x'), 'feat/x');
  assert.equal(await free(['feat/x', 'feat/x-2'], 'feat/x'), 'feat/x-3');
  assert.equal(await free(['feat/x/y'], 'feat/x'), 'feat/x-2');
  assert.equal(await free(['feat'], 'feat/x'), 'feat-x');
  assert.equal(await free(['feat', 'feat-x'], 'feat/x'), 'feat-x-2');
  assert.equal(await free(['a/b'], 'a/b/c'), 'a/b-c');
});

test('a branch is the spec\'s own by the commits on it, and looking moves no ref here', async () => {
  const commit = (message: string) => (git('commit', '-q', '--allow-empty', '-m', message), git('rev-parse', 'HEAD'));
  git('checkout', '-q', '-b', 'ours');
  const ours = commit('ours');
  const pushed = [{ branch: 'feat/x', commit: ours }];
  const own = async () => isOwn(repo.root, await originHeads(repo.root), 'feat/x', pushed);
  assert.equal(await own(), false, 'not there');
  git('push', '-q', origin, 'ours:feat/x');
  assert.equal(await own(), true);

  // Someone else's clone adds to it: this repo has never seen that commit.
  const clone = mkdtempSync(path.join(tmpdir(), 'factree-clone-'));
  const there = (...args: string[]) => execFileSync('git', ['-c', 'user.name=m', '-c', 'user.email=m@x', '-c', 'commit.gpgsign=false', ...args], { cwd: clone, stdio: 'pipe' });
  there('clone', '-q', '-b', 'feat/x', origin, '.');
  there('commit', '-q', '--allow-empty', '-m', 'on top');
  there('push', '-q', 'origin', 'feat/x');
  rmSync(clone, { recursive: true, force: true });
  const refs = git('for-each-ref');
  assert.equal(await own(), true, 'work added on top of ours');
  assert.equal(git('for-each-ref'), refs);

  // Merged, deleted, and the name reused by a person from main.
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge', 'ours');
  commit('a person\'s own');
  git('push', '-q', '--force', origin, 'main:feat/x');
  assert.equal(await own(), false, 'it only has ours merged in');
  assert.equal(await freeBranch(repo.root, await originHeads(repo.root), 'feat/x', pushed), 'feat/x-2');
  assert.equal(await isOwn(repo.root, await originHeads(repo.root), 'feat/x', [{ branch: 'feat/x' }]), false, 'a name alone shows nothing');
});
