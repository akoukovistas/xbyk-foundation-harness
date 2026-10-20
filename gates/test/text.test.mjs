import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normalise, similarity, itemText, nearDuplicates } from '../lib/text.mjs';

test('normalise strips markup, entities, punctuation and case', () => {
  assert.equal(normalise('<p>Hello, <b>World</b>&nbsp;!</p>'), 'hello world');
  assert.equal(normalise('   A   B  '), 'a b');
  assert.equal(normalise(null), '');
});

test('a text is identical to itself and unrelated to a different one', () => {
  const a = 'Acme Ltd opens its spring season with a new line of quiet, repairable machines.';
  const b = 'Our warranty covers every part of the drive train for ten years from the day of purchase.';
  assert.equal(similarity(a, a), 1);
  assert.ok(similarity(a, b) < 0.4);
});

test('a copy with a word changed is still a copy', () => {
  const original = 'Engineered simply. Twelve years of one idea: a machine you can open, understand and keep.';
  const copy = 'Engineered simple. Twelve years of one idea: a machine you can open, understand and keep.';
  assert.ok(similarity(original, copy) > 0.85, `similarity was ${similarity(original, copy)}`);
});

test('a genuine translation is not reported as a copy', () => {
  const english = 'Engineered simply. Twelve years of one idea: a machine you can open, understand and keep.';
  const german = 'Einfach konstruiert. Zwölf Jahre eine Idee: eine Maschine, die man öffnen, verstehen und behalten kann.';
  assert.ok(similarity(english, german) < 0.85, `similarity was ${similarity(english, german)}`);
});

test('itemText is stable regardless of field order', () => {
  assert.equal(itemText({ b: 'two', a: 'one' }), itemText({ a: 'one', b: 'two' }));
  assert.equal(itemText({ a: 'one', empty: '   ' }), 'one');
});

test('nearDuplicates finds the pair and ignores items with too little text', () => {
  const long = 'Acme Ltd opens its spring season with a new line of quiet, repairable machines built in the same workshop as the first one.';
  const pairs = nearDuplicates([
    { key: 'HeroHomeBanner', text: long },
    { key: 'HeroHomeBannerDe', text: long.replace('quiet', 'quieter') },
    { key: 'Tiny', text: 'short' },
    { key: 'TinyToo', text: 'short' },
  ]);
  assert.equal(pairs.length, 1);
  assert.deepEqual([pairs[0].a.key, pairs[0].b.key].sort(), ['HeroHomeBanner', 'HeroHomeBannerDe']);
  assert.ok(pairs[0].score > 0.85);
});
