import assert from 'node:assert/strict';
import { test } from 'node:test';

import { injectAdminAcceptance, ownHomePageType } from '../../src/compile/home-type.ts';
import type { StageSpec } from '../../src/spec/validate.ts';

function spec(homeType: string, contentTypes: unknown[] = []): StageSpec {
  return {
    prefix: 'Acme', stageNumber: '02', stageId: '02-brochure_site',
    contentTypes: [{ codeName: 'Acme.StandardContentPage', kind: 'page', expectedItemCount: 3, pageBuilder: true }, ...contentTypes],
    expected: { contentTypeCodeNames: ['Acme.StandardContentPage'] },
    routes: [
      { routeKey: 'home', archetype: 'home', channel: 'AcmeWeb', pageType: homeType, parentRouteKey: null },
      { routeKey: 'about', archetype: 'inner', channel: 'AcmeWeb', pageType: 'Acme.StandardContentPage', parentRouteKey: 'home' },
      { routeKey: 'contact', archetype: 'inner', channel: 'AcmeWeb', pageType: 'Acme.StandardContentPage', parentRouteKey: 'home' },
    ],
    acceptance: [{ id: 'A-02-01', text: 'builds', gate: 'build', severity: 'blocker' }],
  } as unknown as StageSpec;
}

test('a home route sharing a generic page type gets Prefix.HomePage, added to the content types', () => {
  const s = spec('Acme.StandardContentPage');
  assert.deepEqual(ownHomePageType(s), ['home: pageType Acme.StandardContentPage -> Acme.HomePage']);
  assert.equal(s.routes[0].pageType, 'Acme.HomePage');
  const types = s.contentTypes as unknown as Array<Record<string, unknown>>;
  assert.deepEqual(types.find((t) => t.codeName === 'Acme.HomePage'), { codeName: 'Acme.HomePage', displayName: 'Home page', kind: 'page', archetype: 'home', expectedItemCount: 1, pageBuilder: true });
  assert.equal(types[0].expectedItemCount, 2);
  assert.deepEqual(s.expected?.contentTypeCodeNames, ['Acme.StandardContentPage', 'Acme.HomePage']);
});

test('the model\'s own home type is used when the spec declares one', () => {
  const s = spec('Acme.StandardContentPage', [{ codeName: 'Acme.Home', kind: 'page' }]);
  ownHomePageType(s);
  assert.equal(s.routes[0].pageType, 'Acme.Home');
  assert.equal((s.contentTypes ?? []).filter((t) => t.codeName.endsWith('HomePage')).length, 0);
});

test('a home route whose type is already its own is left alone', () => {
  const s = spec('Acme.LandingPage');
  assert.deepEqual(ownHomePageType(s), []);
  assert.equal(s.routes[0].pageType, 'Acme.LandingPage');
});

test('the admin acceptance items are added once, minor, against ci-xml', () => {
  const s = spec('Acme.HomePage');
  assert.deepEqual(injectAdminAcceptance(s), ['A-02-02 homePageType', 'A-02-03 languageFlags']);
  assert.deepEqual(injectAdminAcceptance(s), []);
  const items = (s.acceptance ?? []) as Array<Record<string, unknown>>;
  assert.deepEqual(items.slice(1).map((i) => [i.gate, i.check, i.severity]), [['ci-xml', 'homePageType', 'minor'], ['ci-xml', 'languageFlags', 'minor']]);
});
