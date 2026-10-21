// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'Split-PageShard' (which also covers
// Format-PageShard).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatPageShard, splitPageShard } from '../../src/template/shards.ts';

const route = (key: string) => ({
  routeKey: key,
  variants: { 'en-US': { path: `/${key}`, designFile: `design/${key.split('/').at(-1)}.html`, sourceUrl: `https://example.org/${key}` } },
});

describe('Split-PageShard', () => {
  it('keeps a section in one shard and balances the shards by page count', () => {
    const routes = ['home', 'about', 'about/team', 'about/board', 'news', 'news/a', 'news/b', 'news/c', 'events', 'contact'].map(route);
    const shards = splitPageShard({ routes }, 3);
    assert.equal(shards.length, 3);
    assert.deepEqual(shards.map((s) => s.length).sort(), [3, 3, 4]);
    const keys = (shard: unknown[]) => shard.map((r) => (r as { routeKey: string }).routeKey);
    const newsShard = shards.filter((s) => keys(s).includes('news'));
    assert.equal(newsShard.length, 1);
    assert.equal(keys(newsShard[0]).filter((k) => k.startsWith('news')).length, 4);
    assert.equal(shards.flat().length, 10);
  });

  it('returns one shard per section for a three-page site, each shard an array of routes', () => {
    const shards = splitPageShard({ routes: ['home', 'about', 'contact'].map(route) }, 3);
    assert.equal(shards.length, 3);
    assert.equal(shards[0].length, 1);
  });

  it('makes no more shards than there are sections', () => {
    assert.equal(splitPageShard({ routes: ['news', 'news/a'].map(route) }, 3).length, 1);
  });

  it('lists each page with its path, design file and source (the default since D-02)', () => {
    // The POC's test passes a PSCustomObject, whose variants it lists; see the next test for what its pipeline does.
    assert.equal(formatPageShard([route('about/team')]), formatPageShard([route('about/team')], { pocHashtableVariants: false }));
    assert.equal(
      formatPageShard([route('about/team')]),
      '- `about/team` (en-US) at `/about/team`, design `build_resources/html_design/design/team.html`, source https://example.org/about/team',
    );
  });

  // Port-specific.
  it('reproduces the POC pipeline on request, which lists a hashtable\'s .NET properties instead of the variants (D-02, parity)', () => {
    const lines = formatPageShard([route('home')], { pocHashtableVariants: true }).split('\n');
    assert.deepEqual(lines.map((l) => /\((\w+)\)/.exec(l)?.[1]), ['Count', 'IsFixedSize', 'IsReadOnly', 'IsSynchronized', 'Keys', 'Values', 'SyncRoot']);
    assert.equal(lines[0], '- `home` (Count) at ``, design `build_resources/html_design/(none)`, source -');
  });

  it('orders sections largest first, then by name, and fills the lightest shard first', () => {
    const shards = splitPageShard({ routes: ['home', 'contact', 'about'].map(route) }, 3);
    assert.deepEqual(shards.map((s) => (s[0] as { routeKey: string }).routeKey), ['about', 'contact', 'home']);
    assert.deepEqual(splitPageShard({ routes: [] }, 3), []);
    assert.throws(() => splitPageShard({ routes: [] }, 17), RangeError);
  });

  it('groups a section without regard to case', () => {
    assert.equal(splitPageShard({ routes: ['News', 'news/a', 'home'].map(route) }, 3).length, 2);
  });
});
