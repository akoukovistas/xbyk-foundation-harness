import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flagIconFor } from '../../src/workspace/language-flags.ts';

test('a culture maps to the admin\'s stored flag icon name', () => {
  assert.equal(flagIconFor('en-GB'), 'xp-flag-united-kingdom');
  assert.equal(flagIconFor('en-US'), 'xp-flag-united-states');
  assert.equal(flagIconFor('de-DE'), 'xp-flag-germany');
});

test('a region whose English name differs from the icon name uses the override', () => {
  assert.equal(flagIconFor('cs-CZ'), 'xp-flag-czech-republic');
  assert.equal(flagIconFor('tr-TR'), 'xp-flag-turkey');
  assert.equal(flagIconFor('zh-HK'), 'xp-flag-hong-kong');
});

test('a culture without a region takes its likely region', () => {
  assert.equal(flagIconFor('cs'), 'xp-flag-czech-republic');
});

test('no flag for a region the admin has no icon for, or a malformed culture', () => {
  assert.equal(flagIconFor('es-419'), null);
  assert.equal(flagIconFor('not a culture'), null);
});
