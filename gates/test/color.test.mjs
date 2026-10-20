import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseColor, toHex, toLab, deltaE00, colorDistance, nearest } from '../lib/color.mjs';

test('parses the colour notations a stylesheet uses', () => {
  assert.deepEqual(parseColor('#abc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepEqual(parseColor('#B63A16'), { r: 182, g: 58, b: 22, a: 1 });
  assert.deepEqual(parseColor('rgb(182, 58, 22)'), { r: 182, g: 58, b: 22, a: 1 });
  assert.equal(parseColor('rgba(0, 0, 0, 0.5)').a, 0.5);
  assert.equal(parseColor('nonsense'), null);
  assert.equal(toHex(parseColor('rgb(182,58,22)')), '#b63a16');
});

// Sharma, Wu and Dalal (2005), "The CIEDE2000 Color-Difference Formula: Implementation Notes,
// Supplementary Test Data, and Mathematical Observations", table 1.
const SHARMA = [
  [{ L: 50, a: 2.6772, b: -79.7751 }, { L: 50, a: 0, b: -82.7485 }, 2.0425],
  [{ L: 50, a: 3.1571, b: -77.2803 }, { L: 50, a: 0, b: -82.7485 }, 2.8615],
  [{ L: 50, a: 2.8361, b: -74.02 }, { L: 50, a: 0, b: -82.7485 }, 3.4412],
  [{ L: 50, a: -1.3802, b: -84.2814 }, { L: 50, a: 0, b: -82.7485 }, 1.0],
  [{ L: 50, a: -1.1848, b: -84.8006 }, { L: 50, a: 0, b: -82.7485 }, 1.0],
  [{ L: 50, a: -0.9009, b: -85.5211 }, { L: 50, a: 0, b: -82.7485 }, 1.0],
  [{ L: 50, a: 0, b: 0 }, { L: 50, a: -1, b: 2 }, 2.3669],
  [{ L: 50, a: -1, b: 2 }, { L: 50, a: 0, b: 0 }, 2.3669],
];

test('deltaE00 matches the published reference pairs', () => {
  for (const [left, right, expected] of SHARMA) {
    assert.ok(
      Math.abs(deltaE00(left, right) - expected) < 0.0001,
      `dE00(${JSON.stringify(left)}, ${JSON.stringify(right)}) = ${deltaE00(left, right)}, expected ${expected}`,
    );
  }
});

test('deltaE00 is zero for a colour against itself and symmetric', () => {
  assert.equal(colorDistance('#b63a16', '#B63A16'), 0);
  const forward = colorDistance('#14243a', '#1a2b44');
  const backward = colorDistance('#1a2b44', '#14243a');
  assert.ok(Math.abs(forward - backward) < 1e-9);
});

test('the token bar tolerance separates a near miss from a different colour', () => {
  // A slightly darker copper is the same brand colour; a green is not.
  assert.ok(colorDistance('#b63a16', '#ae3813') < 8);
  assert.ok(colorDistance('#b63a16', '#16b63a') > 8);
  assert.ok(colorDistance('#000000', '#ffffff') > 90);
});

test('toLab and nearest pick the closest candidate', () => {
  assert.ok(Math.abs(toLab('#ffffff').L - 100) < 0.01);
  const match = nearest('#b63a16', ['#14243a', '#b83c18', '#f2a83a']);
  assert.equal(match.color, '#b83c18');
  assert.ok(match.distance < 2);
});
