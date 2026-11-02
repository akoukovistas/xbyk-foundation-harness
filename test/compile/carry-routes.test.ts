// A stage assembled from the previous one keeps its route naming unless its own answer changes it (POC #15).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { carryRouteNaming } from '../../src/compile/carry-routes.ts';
import type { StageSpec } from '../../src/spec/validate.ts';

const spec = (pageType: string, title: string, extra: Record<string, unknown> = {}) => ({
  primaryLanguage: 'en-US',
  routes: [{ routeKey: 'blog/post', channel: 'KoukoWeb', pageType, template: 'Kouko.Detail', archetype: 'detail', variants: { 'en-US': { path: '/blog/post', title }, ...extra } }],
}) as unknown as StageSpec;

test('takes the previous stage\'s page type and titles over the pre-P4 skeleton, a new language following the primary', () => {
  const previous = spec('Thetasite.BlogPost', 'A post | Thetasite');
  const assembled = spec('Thetasite.DetailPage', 'A post', { 'cs-CZ': { path: '/cs/blog/post', title: 'A post', mode: 'translate' } });
  const { spec: carried, changed } = carryRouteNaming(assembled, previous, []);
  const route = carried.routes[0];
  assert.equal(route.pageType, 'Thetasite.BlogPost');
  assert.equal(route.variants['en-US'].title, 'A post | Thetasite');
  assert.equal(route.variants['cs-CZ'].title, 'A post | Thetasite');
  assert.equal(changed.length, 3);
});

test('a stage\'s own proposal wins, and a route the previous stage did not have is left alone', () => {
  const previous = spec('Thetasite.BlogPost', 'A post | Thetasite');
  const assembled = spec('Thetasite.Article', 'Renamed');
  const proposal = [{ routeKey: 'blog/post', pageType: 'Thetasite.Article', variants: { 'en-US': { title: 'Renamed' } } }];
  assert.deepEqual(carryRouteNaming(assembled, previous, proposal).changed, []);
  assert.deepEqual(carryRouteNaming(assembled, { primaryLanguage: 'en-US', routes: [] } as unknown as StageSpec, []).changed, []);
});
