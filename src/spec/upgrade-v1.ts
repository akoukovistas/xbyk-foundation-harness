// stage-spec v1 -> v2. v2 only loosens v1 (sourceUrl optional; stage ids, stage numbers and acceptance ids open to
// feature-pack stages), so every valid v1 spec is a valid v2 spec once its schemaVersion says 2. Nothing else
// changes: key order and values are kept, so a POC ingest run's spec upgrades without loss. Not wired into the
// pipeline yet (it still reads v1 as the POC wrote it); that happens after parity.
import type { StageSpec } from './validate.ts';

export function isStageSpecV1(spec: unknown): boolean {
  return (spec as { schemaVersion?: unknown } | null)?.schemaVersion === 1;
}

/** Returns a v2 copy of a v1 spec (the input is not changed). A v2 spec comes back as a copy; anything else throws. */
export function upgradeStageSpecV1(spec: unknown): StageSpec {
  const version = (spec as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version !== 1 && version !== 2) throw new Error(`not a stage spec v1 or v2 (schemaVersion ${JSON.stringify(version)})`);
  const copy = structuredClone(spec) as Record<string, unknown>;
  // Assigning an existing key keeps its position, so the upgraded file diffs as one line.
  copy.schemaVersion = 2;
  return copy as StageSpec;
}
