// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'New-PromptValueMap' and 'THEME_TOGGLE'.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { newPromptValueMap, newRequirementBullet, setPromptValue } from '../../src/template/values.ts';
import { northwindSpec } from '../spec/northwind-spec.ts';

describe('New-PromptValueMap', () => {
  const spec = northwindSpec();

  it('fills the contract placeholders from the spec', () => {
    const map = newPromptValueMap(spec);
    assert.equal(map.get('BRAND'), 'Northwind Bikes');
    assert.equal(map.get('PREFIX'), 'Northwind');
    assert.equal(map.get('CHANNEL_CODE'), 'NorthwindWeb');
    assert.equal(map.get('ROUTE_COUNT'), '1');
    assert.equal(map.get('LANGUAGES'), 'en-US');
  });

  it('lists only the judge-graded items in ACCEPTANCE_JUDGE', () => {
    const map = newPromptValueMap(spec);
    assert.match(String(map.get('ACCEPTANCE_JUDGE')), /A-02-05/);
    assert.doesNotMatch(String(map.get('ACCEPTANCE_JUDGE')), /A-02-01/);
  });

  // Port-specific.
  it('falls back the way the POC does when the spec has no second channel, search or invariants', () => {
    const map = newPromptValueMap(spec);
    assert.equal(map.get('SECOND_CHANNEL_CODE'), '(none)');
    assert.equal(map.get('SECOND_CHANNEL_ORIGIN'), '(none)');
    assert.equal(map.get('SEARCH_SCOPE'), '(no search in this stage)');
    assert.equal(map.get('SEED_TERMS'), '');
    assert.equal(map.get('CARRIED_INVARIANTS'), '(none - this is the first graded stage)');
    assert.equal(map.get('DESIGN_FILES'), '- `build_resources/html_design/design/home.html` (home)');
    assert.equal(map.get('CONTENT_MODEL_DOCS'), '- `build_resources/content_model/content-model.md`');
    assert.equal(map.get('LOCATION_COUNT'), '0');
  });

  it('counts archetypes without regard to case and matches port roles without regard to case', () => {
    const map = newPromptValueMap({
      routes: [{ archetype: 'Home' }, { archetype: 'home' }, { archetype: 'inner' }, {}],
      channels: [{ codeName: 'A', portRole: 'Secondary' }, { codeName: 'B', portRole: 'PRIMARY' }],
    });
    assert.equal(map.get('ARCHETYPE_COUNT'), '2');
    assert.equal(map.get('CHANNEL_CODE'), 'B');
    assert.equal(map.get('SECOND_CHANNEL_CODE'), 'A');
  });

  it('lets extra values override standard ones without regard to case, keeping their position', () => {
    const map = newPromptValueMap(spec, { brand: 'Other', WORKSPACE_TOOLS: 'x' });
    assert.equal(map.get('BRAND'), 'Other');
    assert.equal([...map.keys()][0], 'BRAND');
    assert.equal([...map.keys()].at(-1), 'WORKSPACE_TOOLS');
    setPromptValue(map, 'wp_id', '02.1');
    assert.equal(map.get('wp_id'), '02.1');
  });

  it('caps carried invariants at ten', () => {
    const map = newPromptValueMap({ invariantsFromPreviousStages: Array.from({ length: 12 }, (_, i) => `I${i}`) });
    assert.equal(String(map.get('CARRIED_INVARIANTS')).split('\n').length, 10);
  });

  it('writes one bullet per acceptance item, or says there are none', () => {
    assert.equal(newRequirementBullet([]), '(no acceptance items)');
    assert.equal(newRequirementBullet([{ id: 'A-1', gate: 'build', severity: 'blocker', text: 'Builds' }]), '- **A-1** (build, blocker): Builds');
  });
});

describe('THEME_TOGGLE', () => {
  it('builds a theme toggle only when the source has one', () => {
    assert.match(String(newPromptValueMap({ ...northwindSpec(), themeToggle: true }).get('THEME_TOGGLE')), /has a light\/dark theme toggle, so build one/);
    assert.match(String(newPromptValueMap({ ...northwindSpec(), themeToggle: false }).get('THEME_TOGGLE')), /no theme toggle, so build none/);
    assert.match(String(newPromptValueMap(northwindSpec()).get('THEME_TOGGLE')), /only if the source design/);
  });

  // Port-specific: PowerShell's switch matches a boolean's string form too, but not a number.
  it('treats "true"/"false" strings as booleans and anything else as unknown', () => {
    assert.match(String(newPromptValueMap({ themeToggle: 'TRUE' }).get('THEME_TOGGLE')), /so build one/);
    assert.match(String(newPromptValueMap({ themeToggle: 1 }).get('THEME_TOGGLE')), /only if the source design/);
  });
});
