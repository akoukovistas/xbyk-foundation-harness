// Split-PageShard and Format-PageShard (POC scripts/modules/workspace.psm1): the page shards a fanned-out compose
// package works on, and the markdown list of a shard's pages that goes into its prompt.
import { getPropertyValue, isPlainObject, psArray, psString } from '../core/json.ts';
import { compareText } from '../core/text.ts';

/**
 * Splits the spec's routes into up to `count` (1-16) shards of whole site sections, balanced by page count. A section
 * is the route key's first segment (grouped without regard to case), so a parent and its children share a session.
 * Sections go largest first, then by name; each goes to the lightest shard, the earliest on a tie. Empty shards are
 * dropped.
 */
export function splitPageShard(spec: unknown, count: number): unknown[][] {
  if (!Number.isInteger(count) || count < 1 || count > 16) {
    throw new RangeError(`Cannot validate argument on parameter 'Count'. The ${count} argument is not in the range 1-16.`);
  }
  const routes = psArray(getPropertyValue(spec, 'routes', []));
  const sections: { name: string; group: unknown[] }[] = [];
  for (const route of routes) {
    const key = psString(getPropertyValue(route, 'routeKey')).split('/')[0];
    const section = sections.find((s) => compareText(s.name, key) === 0);
    if (section) section.group.push(route);
    else sections.push({ name: key, group: [route] });
  }
  sections.sort((a, b) => b.group.length - a.group.length || compareText(a.name, b.name));

  const shardCount = Math.max(1, Math.min(count, sections.length));
  const shards: unknown[][] = Array.from({ length: shardCount }, () => []);
  for (const section of sections) {
    let lightest = shards[0];
    for (const shard of shards) if (shard.length < lightest.length) lightest = shard;
    lightest.push(...section.group);
  }
  return shards.filter((shard) => shard.length > 0);
}

// PSObject.Properties of what the POC's Format-PageShard enumerates in place of the variants (see below).
const HASHTABLE_PROPERTIES = ['IsReadOnly', 'IsFixedSize', 'IsSynchronized', 'Keys', 'Values', 'SyncRoot', 'Count'];
const ORDERED_HASHTABLE_PROPERTIES = ['Count', 'IsFixedSize', 'IsReadOnly', 'IsSynchronized', 'Keys', 'Values', 'SyncRoot'];
const ARRAY_PROPERTIES = ['Length', 'LongLength', 'Rank', 'SyncRoot', 'IsReadOnly', 'IsFixedSize', 'IsSynchronized', 'Count'];

export interface FormatPageShardOptions {
  /**
   * Reproduce the POC's pipeline output (default false since D-02 was fixed; parity tests still use it to prove the
   * port renders the POC's prompts byte for byte). The POC enumerates `variants.PSObject.Properties`, which lists a
   * PSCustomObject's keys but a hashtable's .NET properties - and the pipeline reads the spec with -AsHashtable, so
   * every page renders as seven lines named Count, IsFixedSize, IsReadOnly, IsSynchronized, Keys, Values and SyncRoot
   * with no path, design or source. false lists the language variants, which is what the POC's own unit test (on a
   * PSCustomObject) and the template intend.
   */
  pocHashtableVariants?: boolean;
}

/** One markdown line per route variant: route key, culture, path, design file and source page. */
export function formatPageShard(routes: readonly unknown[], options: FormatPageShardOptions = {}): string {
  const quirk = options.pocHashtableVariants ?? false;
  const lines: string[] = [];
  for (const entry of routes) {
    const routeKey = psString(getPropertyValue(entry, 'routeKey'));
    const variants = getPropertyValue(entry, 'variants', null);
    let properties: [string, unknown][];
    if (quirk) {
      const names = variants === null ? HASHTABLE_PROPERTIES
        : typeof variants === 'string' ? ['Length']
        : Array.isArray(variants) ? ARRAY_PROPERTIES
        : isPlainObject(variants) ? ORDERED_HASHTABLE_PROPERTIES
        : [];
      properties = names.map((name) => [name, null]);
    } else {
      properties = isPlainObject(variants) ? Object.entries(variants) : [];
    }
    for (const [culture, value] of properties) {
      const path = psString(getPropertyValue(value, 'path'));
      const design = psString(getPropertyValue(value, 'designFile', '(none)'));
      const source = psString(getPropertyValue(value, 'sourceUrl', '-'));
      lines.push(`- \`${routeKey}\` (${culture}) at \`${path}\`, design \`build_resources/html_design/${design}\`, source ${source}`);
    }
  }
  return lines.join('\n');
}
