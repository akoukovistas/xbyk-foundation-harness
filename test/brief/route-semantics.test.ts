// Readiness of a stage spec's routes: titles the smoke gate can accept and paths Xperience can produce
// (Kentico/xbyk-foundation-poc#16, #17).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkRouteSemantics } from '../../src/brief/readiness/stage-checks.ts';
import type { StageSpec } from '../../src/spec/validate.ts';
import { northwindSpec } from '../spec/northwind-spec.ts';

const route = (routeKey: string, path: string, title: string, parentRouteKey: string | null = null, extra: Record<string, unknown> = {}) => ({
  routeKey, archetype: 'content', channel: 'NorthwindWeb', pageType: 'Northwind.Page', inSitemap: true, container: false, parentRouteKey,
  variants: { 'en-US': { path, title } }, ...extra,
});

const findings = (routes: unknown[]) => {
  const spec = { ...northwindSpec(), routes: [route('home', '/', 'Home'), ...routes] } as unknown as StageSpec;
  return checkRouteSemantics(spec).findings.filter((f) => /title|child path/.test(f.requirement));
};

test('two pages of a channel and language with one title block; a container is not a page (POC #17)', () => {
  const [shared] = findings([route('search', '/search', 'Countysite'), route('childcare', '/childcare', 'Countysite'), route('folder', '/folder', 'Countysite', null, { container: true })]);
  assert.equal(shared.severity, 'blocker');
  assert.match(shared.evidence, /"search" and "childcare" on NorthwindWeb\/en-US are both titled "Countysite"/);
  assert.deepEqual(findings([route('search', '/search', 'Countysite | Search'), route('childcare', '/childcare', 'Countysite | Find Childcare Services')]), []);
});

test('a child path that differs from its parent only in case blocks; one under another path is a warning (POC #16)', () => {
  const parents = [route('visit-countysite', '/visit-countysite', 'Visit'), route('visit-countysite/discover', '/visit-countysite/discover-countysite', 'Discover', 'visit-countysite')];
  const [cased] = findings([...parents, route('whats-on', '/Visit-Countysite/Discover-Countysite/What-s-On', "What's On", 'visit-countysite/discover')]);
  assert.equal(cased.severity, 'blocker');
  assert.match(cased.evidence, /differ only in case/);
  const [elsewhere] = findings([...parents, route('whats-on', '/events/whats-on', "What's On", 'visit-countysite/discover')]);
  assert.equal(elsewhere.severity, 'minor');
  assert.deepEqual(findings([...parents, route('whats-on', '/visit-countysite/discover-countysite/What-s-On', "What's On", 'visit-countysite/discover')]), []);
  // Under the home page ('/') any path continues the parent's.
  assert.deepEqual(findings([route('about', '/about', 'About', 'home')]), []);
});
