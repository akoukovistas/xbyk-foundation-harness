import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMPARE_TEXT_GENERATED, generatedArchetypes, injectDesignAcceptance, LIKENESS_TEXT_GENERATED, TOKEN_BAR_TEXT } from '../../src/compile/acceptance.ts';
import type { StageSpec } from '../../src/spec/validate.ts';

// The design gate's own lookup (gates/ stays plain .mjs without type declarations).
const { severityFor } = (await import(new URL('../../gates/lib/gate.mjs', import.meta.url).href)) as {
  severityFor: (spec: unknown, gate: string, check: string, fallback?: string) => string;
};

function spec(acceptance: StageSpec['acceptance'], archetypes = ['home', 'inner']): StageSpec {
  return {
    schemaVersion: 1, stageId: '02-brochure_site', stageNumber: '02', enabled: true, prefix: 'Northwind', brand: 'Northwind Bikes',
    primaryLanguage: 'en-US', languages: [], channels: [], routes: [], contentModelDocs: [], expected: { pageItemsPerChannel: {} },
    designFiles: archetypes.map((archetype) => ({ archetype, file: `design/${archetype}.html` })),
    acceptance,
  };
}

const item = (n: number, extra: Partial<StageSpec['acceptance'][number]> = {}) => ({ id: `A-02-${String(n).padStart(2, '0')}`, text: `check number ${n} of the stage`, gate: 'ci-xml', severity: 'blocker' as const, ...extra });

test('captured references: the token bar becomes a blocker, the comparison keeps the gate default', () => {
  const s = spec([item(1), item(2)]);
  const changes = injectDesignAcceptance(s, new Set());
  assert.deepEqual(changes, [{ stageId: '02-brochure_site', check: 'token-bar', severity: 'blocker', action: 'added', ids: ['A-02-03'] }]);
  assert.deepEqual(s.acceptance[2], { id: 'A-02-03', text: TOKEN_BAR_TEXT, gate: 'design', check: 'token-bar', severity: 'blocker' });
  // What the design gate will read.
  assert.equal(severityFor(s, 'design', 'token-bar', 'minor'), 'blocker');
  assert.equal(severityFor(s, 'design', 'compare'), 'blocker');
  assert.equal(severityFor(s, 'design', 'likeness'), 'blocker');
});

test('a generated reference this stage compares against makes the comparison minor', () => {
  const s = spec([item(1)]);
  const generated = generatedArchetypes({
    schemaVersion: 1,
    archetypes: [
      { id: 'home', status: 'captured', _prov: { source: 's', method: 'deterministic', confidence: 'high' } },
      { id: 'inner', status: 'generated', _prov: { source: 's', method: 'agentic', confidence: 'medium' } },
      { id: 'listing', status: 'generated', _prov: { source: 's', method: 'agentic', confidence: 'medium' } },
    ],
  });
  assert.deepEqual([...generated], ['inner', 'listing']);
  const changes = injectDesignAcceptance(s, generated);
  assert.deepEqual(changes.map((c) => [c.check, c.severity, c.action, c.ids, c.generated]), [
    ['compare', 'minor', 'added', ['A-02-02'], ['inner']],
    ['likeness', 'minor', 'added', ['A-02-03'], ['inner']],
    ['token-bar', 'blocker', 'added', ['A-02-04'], undefined],
  ]);
  assert.equal(s.acceptance[1].text, COMPARE_TEXT_GENERATED);
  assert.equal(s.acceptance[2].text, LIKENESS_TEXT_GENERATED);
  assert.equal(severityFor(s, 'design', 'compare'), 'minor');
  // A generated reference carries sample copy: a longer real page is not a blocker.
  assert.equal(severityFor(s, 'design', 'likeness'), 'minor');
  assert.equal(severityFor(s, 'design', 'token-bar', 'minor'), 'blocker');
});

test('existing items are re-graded, not duplicated; two items for one check are reported', () => {
  const s = spec([item(1, { gate: 'design', check: 'compare', severity: 'blocker' }), item(2, { gate: 'design', check: 'token-bar', severity: 'minor' })]);
  const changes = injectDesignAcceptance(s, new Set(['home']));
  assert.deepEqual(changes.map((c) => [c.check, c.severity, c.action, c.ids]), [['compare', 'minor', 'set', ['A-02-01']], ['likeness', 'minor', 'added', ['A-02-03']], ['token-bar', 'blocker', 'set', ['A-02-02']]]);
  assert.equal(s.acceptance.length, 3);

  const warnings: string[] = [];
  const twice = spec([item(1, { gate: 'design', check: 'token-bar' }), item(2, { gate: 'design', check: 'token-bar && compare' })]);
  injectDesignAcceptance(twice, new Set(['home']), warnings);
  assert.match(warnings[0], /2 acceptance items name design\/token-bar \(A-02-01, A-02-02\)/);
});

test('a stage with no generated representative leaves the comparison alone', () => {
  const s = spec([item(1)], ['home']);
  const changes = injectDesignAcceptance(s, new Set(['inner']));
  assert.deepEqual(changes.map((c) => c.check), ['token-bar']);
});
