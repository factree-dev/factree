import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limitsOf, parseSize, shownSize } from '../src/web/panelLimits.ts';

test('the sidebar: 200 to 480 pixels, at most half the window, never under 200 [R1.S3, R1.S4, R1.S5]', () => {
  assert.deepEqual(limitsOf('sidebar', 1280), { min: 200, max: 480, initial: 256 });
  assert.deepEqual(limitsOf('sidebar', 800), { min: 200, max: 400, initial: 256 });
  assert.deepEqual(limitsOf('sidebar', 450), { min: 200, max: 225, initial: 225 });
  assert.deepEqual(limitsOf('sidebar', 300), { min: 200, max: 200, initial: 200 });
  assert.equal(shownSize(20, limitsOf('sidebar', 1280)), 200);
  assert.equal(shownSize(1000, limitsOf('sidebar', 1280)), 480);
  assert.equal(shownSize(700, limitsOf('sidebar', 800)), 400);
});

test('the dock: 260 pixels to the window less 160 [R2.S3, R2.S4]', () => {
  assert.deepEqual(limitsOf('dock', 800), { min: 260, max: 640, initial: 400 });
  assert.deepEqual(limitsOf('dock', 500), { min: 260, max: 340, initial: 260 });
  assert.deepEqual(limitsOf('dock', 420), { min: 260, max: 260, initial: 260 });
  assert.equal(shownSize(10, limitsOf('dock', 800)), 260);
  assert.equal(shownSize(800, limitsOf('dock', 800)), 640);
});

test('under 420 pixels the dock has one size, clear of the top bar [R2.S10, R6.S4]', () => {
  assert.deepEqual(limitsOf('dock', 419), { min: 260, max: 260, initial: 260 });
  assert.deepEqual(limitsOf('dock', 300), { min: 242, max: 242, initial: 242 });
  for (const set of [null, 192, 600]) assert.equal(shownSize(set, limitsOf('dock', 300)), 242);
});

test('with no size set, the default follows the window [R4.S4]', () => {
  assert.equal(shownSize(null, limitsOf('dock', 800)), 400);
  assert.equal(shownSize(null, limitsOf('dock', 1000)), 500);
});

test('a smaller window shows the set size at its limit, a larger one in full again [R6.S1, R6.S2]', () => {
  assert.deepEqual([800, 1280].map((width) => shownSize(480, limitsOf('sidebar', width))), [400, 480]);
  assert.deepEqual([500, 800].map((height) => shownSize(600, limitsOf('dock', height))), [340, 600]);
});

test('a stored size that is not a number above 0 counts as none', () => {
  assert.equal(parseSize('356'), 356);
  assert.equal(parseSize('356.5'), 356.5);
  for (const raw of [null, '', ' ', 'wide', '356px', 'NaN', 'Infinity', '0', '-5']) assert.equal(parseSize(raw), null, String(raw));
});

test('what is stored is the size the person set, and a push at a limit leaves it [R6.S2, R6.S3, R4.S4]', async (t) => {
  const stored = new Map([['factree.dock.height', '600']]);
  const browser = { innerWidth: 1280, innerHeight: 500 };
  const globals = {
    window: browser,
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : Reflect.deleteProperty(globalThis, name)));
  }
  const { resetPanelSize, setPanelSize } = await import('../src/web/panelSize.ts');
  const height = () => stored.get('factree.dock.height');

  setPanelSize('dock', 340); // a click on the edge of the dock, shown at 340
  setPanelSize('dock', 356); // an arrow key at the limit
  assert.equal(height(), '600');
  setPanelSize('dock', 324);
  assert.equal(height(), '324');
  browser.innerHeight = 800;
  setPanelSize('dock', 900);
  assert.equal(height(), '640');
  resetPanelSize('dock');
  assert.equal(height(), undefined);
  assert.equal(stored.has('factree.sidebar.width'), false);
});
