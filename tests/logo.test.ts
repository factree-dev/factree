// One logo everywhere: the README, the top bar and the browser tab.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the README, the top bar and the tab show the same logo', () => {
  assert.equal(read('src/web/public/logo.svg'), read('docs/logo.svg'));
  assert.match(read('README.md'), /<img src="docs\/logo\.svg"/);
  assert.match(read('src/web/components/Header.tsx'), /<img src="\/logo\.svg"/);
  assert.match(read('src/web/index.html'), /<link rel="icon" href="\/logo\.svg"/);
});
