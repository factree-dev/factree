import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillPattern, sharedPattern, ticketOf, type MergedBranch } from '../src/server/ship/branch-style.ts';

const by = (author: string, ...branches: string[]): MergedBranch[] => branches.map((branch) => ({ branch, author }));
const many = (count: number, prefix: string): MergedBranch[] =>
  by('maya', ...Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`));
const id = 'link-report';

test('a ticket is written in, or left out with its separator [R1.S2, R1.S3]', () => {
  const pattern = 'feat/{ticket}-{id}';
  assert.equal(fillPattern(pattern, { id, ticket: ticketOf(['ABC-123', 'ABC-200']) }), 'feat/ABC-123-link-report');
  assert.equal(fillPattern(pattern, { id, ticket: ticketOf(['conversation 2026-12-02']) }), 'feat/link-report');
  assert.equal(fillPattern('feat/{id}_{ticket}', { id }), 'feat/link-report');
  assert.equal(fillPattern('feat/{ticket}/{id}', { id }), 'feat/link-report');
  assert.equal(fillPattern('feat-{ticket}/{id}', { id }), 'feat/link-report');
  assert.equal(fillPattern('{id}/{ticket}', { id }), 'link-report');
});

test('a ticket the id already starts with is not written twice', () => {
  assert.equal(fillPattern('feat/{ticket}-{id}', { id: 'abc-123-links', ticket: 'ABC-123' }), 'feat/abc-123-links');
  assert.equal(fillPattern('feat/{ticket}-{id}', { id: 'abc-123-links', ticket: 'ABC-12' }), 'feat/ABC-12-abc-123-links');
});

test('a pattern that cannot be filled in gives null', () => {
  assert.equal(fillPattern('{user}/{id_}', { id, user: 'priya' }), 'priya/link_report');
  for (const pattern of ['{user}/{id}', 'feat/{ticket}', 'feat/x', 'feat/{name}-{id}', 'feat/{{id}}', 'feat/{id', 'my feat/{id}', '{id}\n']) {
    assert.equal(fillPattern(pattern, { id, ticket: 'ABC-1' }), null, pattern);
  }
});

test('the ticket is the first key in the sources, also inside a URL', () => {
  assert.equal(ticketOf(['a chat', 'https://acme.atlassian.net/browse/ABC-123?focus=1', 'ABC-200']), 'ABC-123');
  assert.equal(ticketOf(['https://linear.app/acme/issue/ENG-7/link-report']), 'ENG-7');
  assert.equal(ticketOf(['conversation 2026-12-02', 'patch-1', 'ABC-12x']), undefined);
  assert.equal(ticketOf([]), undefined);
});

test('the style of more than half is followed, word separator included [R2.S1]', () => {
  const features = by('maya', 'feature/login_page', 'feature/team_list', 'feature/a_b', 'feature/c_d', 'feature/e_f', 'feature/g_h');
  const pattern = sharedPattern([...by('john', 'patch-1', 'patch-2'), ...features], 'feat');
  assert.equal(pattern, 'feature/{id_}');
  assert.equal(fillPattern(pattern!, { id }), 'feature/link_report');
});

test('branches of Factree and of bots do not count [R2.S2]', () => {
  const merged = [...many(12, 'factree/spec-'), ...many(8, 'dependabot/npm-'), ...many(3, 'renovate/x-'), ...many(5, 'feature/login-page-')];
  assert.equal(sharedPattern(merged, 'feat'), 'feature/{id}');
});

test("branches that start with their author's login [R2.S3]", () => {
  const merged = [...by('Maya', 'maya/login-page', 'maya/a-b', 'maya/c-d'), ...by('john', 'john/team-list', 'john/e-f', 'john/g-h')];
  const pattern = sharedPattern(merged, 'feat');
  assert.equal(pattern, '{user}/{id}');
  assert.equal(fillPattern(pattern!, { id, user: 'priya' }), 'priya/link-report');
});

test('fewer than 5 counted branches have no style [R3.S3]', () => {
  assert.equal(sharedPattern(many(4, 'feature/login-page-'), 'feat'), null);
  assert.equal(sharedPattern([], 'feat'), null);
});

test('exactly half is not a shared style [R3.S4]', () => {
  const merged = [...many(5, 'feature/login-page-'), ...many(5, 'login_page_')];
  assert.equal(sharedPattern(merged, 'feat'), null);
  assert.equal(sharedPattern([...merged, ...many(1, 'feature/x-')], 'feat'), 'feature/{id}');
});

test('type words are one style, and the type gets the word the repo uses most for it', () => {
  const merged = by('maya', 'feature/a-b', 'bugfix/c-d', 'fix/e-f', 'bugfix/g-h', 'docs/i-j');
  assert.equal(sharedPattern(merged, 'feat'), 'feature/{id}');
  assert.equal(sharedPattern(merged, 'fix'), 'bugfix/{id}');
  assert.equal(sharedPattern(merged, 'refactor'), 'refactor/{id}');
});

test('a description of one word fits either separator, and a dash wins a tie', () => {
  assert.equal(sharedPattern(by('maya', 'feat/login', 'feat/teams', 'feat/links', 'feat/a_b', 'x'), 'feat'), 'feat/{id_}');
  assert.equal(sharedPattern(by('maya', 'feat/login', 'feat/teams', 'feat/links', 'feat/a_b', 'feat/a-b'), 'feat'), 'feat/{id}');
  assert.equal(sharedPattern(by('maya', 'feat/a_b-c', 'feat/d_e-f', 'feat/g_h-i', 'feat/a-b', 'feat/c-d'), 'feat'), null);
});

test('a shared ticket is part of the style, where the repo puts it', () => {
  assert.equal(sharedPattern(many(5, 'x/ABC-12-login-page-'), 'feat'), 'x/{ticket}-{id}');
  assert.equal(sharedPattern(by('maya', 'fix/AB-1_a-b', 'feat/AB-2_c-d', 'feat/AB-3_e', 'feat/AB-4', 'feat/AB-5_f-g'), 'feat'), 'feat/{ticket}_{id}');
  assert.equal(sharedPattern(by('maya', 'a-b-AB-1', 'c-d-AB-2', 'e-f-AB-3', 'g-AB-4', 'h-AB-5'), 'feat'), '{id}-{ticket}');
  assert.equal(sharedPattern(by('maya', 'AB-1/a-b', 'AB-2/c-d', 'AB-3/e-f', 'AB-4/g', 'AB-5/h'), 'feat'), '{ticket}/{id}');
  assert.equal(sharedPattern([...many(3, 'feat/AB-1-x-'), ...many(3, 'feat/login-')], 'feat'), null);
});
