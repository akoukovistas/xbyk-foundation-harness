import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mask, matchBracket, findCalls, findLoops, lineOf } from '../lib/jsscan.mjs';

test('mask blanks strings, template literals, comments and regexes but keeps offsets', () => {
  const source = 'const a = "for (x) {"; // for (y) {\nconst b = `for ${z} {`; const c = /for {/;';
  const masked = mask(source);
  assert.equal(masked.length, source.length);
  assert.ok(!masked.includes('for'));
  assert.ok(masked.includes('const a = '));
  assert.equal(masked.indexOf('const b'), source.indexOf('const b'));
});

test('mask leaves a division alone', () => {
  const source = 'const ratio = shared / total; const x = 1 / 2;';
  assert.equal(mask(source), source);
});

test('matchBracket finds the closing bracket across nesting', () => {
  const source = 'f(a, g(b), [c]) ;';
  const masked = mask(source);
  assert.equal(matchBracket(masked, 1), source.indexOf(')', source.indexOf('[c]')));
});

test('findCalls locates test() and test.describe() calls with their argument spans', () => {
  const source = "test('a', async () => { await page.goto('/'); });\ntest.describe('b', () => {});";
  const calls = findCalls(mask(source), ['test', 'it']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'test');
  assert.ok(source.slice(calls[0].argsStart, calls[0].argsEnd).includes('page.goto'));
});

test('a navigation inside a for loop inside a test is found', () => {
  const source = `import { test } from '@playwright/test';
test('every route renders', async ({ page }) => {
  for (const route of routes) {
    await page.goto(route.path);
  }
});`;
  const masked = mask(source);
  const [call] = findCalls(masked, ['test']);
  const loops = findLoops(masked, call.argsStart, call.argsEnd);
  assert.equal(loops.length, 1);
  assert.equal(loops[0].keyword, 'for');
  assert.ok(source.slice(loops[0].bodyStart, loops[0].bodyEnd).includes('page.goto'));
  assert.equal(lineOf(source, loops[0].headerStart), 3);
});

test('a loop outside the test is not inside it', () => {
  const source = `for (const route of routes) {
  test(\`\${route.key}\`, async ({ page }) => {
    await page.goto(route.path);
  });
}`;
  const masked = mask(source);
  const [call] = findCalls(masked, ['test']);
  assert.deepEqual(findLoops(masked, call.argsStart, call.argsEnd), []);
});

test('a forEach callback counts as a loop', () => {
  const source = `test('x', async ({ page }) => {
  routes.forEach(async (route) => { await page.goto(route.path); });
});`;
  const masked = mask(source);
  const [call] = findCalls(masked, ['test']);
  const loops = findLoops(masked, call.argsStart, call.argsEnd);
  assert.equal(loops.length, 1);
  assert.equal(loops[0].keyword, 'forEach');
});

test('a loop that only asserts is not a navigation loop', () => {
  const source = `test('x', async ({ page }) => {
  await page.goto('/');
  for (const landmark of ['header', 'footer']) {
    await expect(page.locator(landmark)).toBeVisible();
  }
});`;
  const masked = mask(source);
  const [call] = findCalls(masked, ['test']);
  const loops = findLoops(masked, call.argsStart, call.argsEnd);
  assert.equal(loops.length, 1);
  assert.ok(!/page\s*\.\s*goto/.test(source.slice(loops[0].bodyStart, loops[0].bodyEnd)));
});
