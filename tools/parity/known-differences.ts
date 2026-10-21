// The deliberate differences from the POC baseline (parity/KNOWN-POC-DIFFERENCES.md) that change what a parity record
// holds, applied to a Node record before it is compared with a POC golden. Each one is narrow on purpose: it removes
// exactly what the difference changes and nothing else, so everything around it is still compared byte for byte.
//
// - D-02: the compose-pages prompts (prompt-02.4-<n>.md and their -retry<k> continuations) list each page once with
//   its path, design and source, where the POC listed seven .NET property names per page. Only the page-list lines of
//   those prompts are dropped, on both sides.
// - D-14: a gate pass runs every gate whose needed gates passed instead of stopping at the first failed gate. The Node
//   record is projected onto the POC's stop-at-first-failure view: per pass, the gate events after the first failure,
//   the results of gates the POC would not have run, and their blocks in the fix brief (with the brief's verify
//   command and the fix event's blocker count recomputed) are dropped. What remains must equal the POC exactly.
import type { ParityRecord } from './normalise.ts';

type Json = Record<string, unknown>;

const PAGE_LIST_PROMPT = /(^|\/)prompt-02\.4-\d+(-retry\d+)?\.md$/;
const PAGE_LINE = /^- `[^`]*` \([^)]*\) at `[^`]*`, design `[^`]*`, source .*$/;

/** D-02: drops the page-list lines of the compose-pages prompts. Apply to both records. */
export function withoutPageLists(record: ParityRecord): ParityRecord {
  const texts = Object.fromEntries(Object.entries(record.texts).map(([name, body]) =>
    [name, PAGE_LIST_PROMPT.test(name) ? body.split('\n').filter((line) => !PAGE_LINE.test(line)).join('\n') : body]));
  return { ...record, texts };
}

interface PassView {
  /** Gate ids the POC would have run in this pass. */
  kept: Set<string>;
  /** Whether a journaled (sequential) gate failed, after which the POC ran nothing more. */
  failed: boolean;
}

const BRIEF = /^(.+)\/FIX-BRIEF-(\d+)\.md$/;
const VERIFY = /`pwsh -File scripts\/verify\.ps1 -Gate (\S+) > claude-local-artifacts\/verify\.log 2>&1; cat claude-local-artifacts\/verify\.log`/;
const REPORTED_BY = /^ {2}Reported by: gate (\S+) /m;

/**
 * D-14: the record as the POC's gate passes would have left it. `parallelGates` are the gate ids the harness runs
 * concurrently (not journaled; the POC ran them only after every sequential gate of the pass passed).
 */
export function pocGatePassView(record: ParityRecord, parallelGates: ReadonlySet<string>): ParityRecord {
  const journal: unknown[] = [];
  // Per stage, one view per gate pass, in order; index 0 is the pass the mcp gate opens with pass 1.
  const passes = new Map<string, PassView[]>();
  const current = (stageId: string) => {
    const list = passes.get(stageId) ?? [];
    if (!passes.has(stageId)) passes.set(stageId, list);
    if (list.length === 0) list.push({ kept: new Set(), failed: false });
    return list[list.length - 1];
  };
  const fixEvents: { index: number; stageId: string; attempt: number }[] = [];

  for (const event of record.journal as Json[]) {
    const stageId = String(event.stageId ?? '');
    if (event.event === 'stage-start') passes.set(stageId, [{ kept: new Set(), failed: false }]);
    if (event.event === 'gate') {
      const pass = current(stageId);
      if (pass.failed) continue;
      pass.kept.add(String(event.gate));
      if (event.passed !== true) pass.failed = true;
    }
    if (event.event === 'fix') {
      fixEvents.push({ index: journal.length, stageId, attempt: Number(event.attempt) });
      const pass = current(stageId);
      if (!pass.failed) for (const gate of parallelGates) pass.kept.add(gate);
      passes.get(stageId)!.push({ kept: new Set(), failed: false });
    }
    if (event.event === 'stage-end') {
      const pass = current(stageId);
      if (!pass.failed) for (const gate of parallelGates) pass.kept.add(gate);
    }
    journal.push(event);
  }

  const keptInStage = (stageId: string) => new Set((passes.get(stageId) ?? []).flatMap((p) => [...p.kept]));

  // Fix briefs: only the blocks of gates the POC's pass ran, and the verify command over those gates.
  const texts = { ...record.texts };
  const briefBlockers = new Map<string, number>();
  for (const [name, body] of Object.entries(record.texts)) {
    const match = BRIEF.exec(name);
    if (!match) continue;
    const kept = passes.get(match[1])?.[Number(match[2]) - 1]?.kept;
    if (!kept) continue;
    const [head, ...rest] = body.split('\n\n- Requirement: ');
    const lastIndex = rest.length - 1;
    // The last block runs into the brief's closing lines.
    const tailAt = lastIndex >= 0 ? rest[lastIndex].indexOf('\n\n') : -1;
    const tail = tailAt >= 0 ? rest[lastIndex].slice(tailAt) : '';
    if (lastIndex >= 0 && tailAt >= 0) rest[lastIndex] = rest[lastIndex].slice(0, tailAt);
    const blocks = rest.filter((block) => {
      const gate = REPORTED_BY.exec(block)?.[1];
      return !gate || kept.has(gate);
    });
    const gates = [...new Set(blocks.map((block) => REPORTED_BY.exec(block)?.[1]).filter((g): g is string => Boolean(g)))];
    const closing = tail
      .split('\n\n')
      .filter((paragraph) => !paragraph.startsWith('Not checked yet, because a gate they need did not pass'))
      .join('\n\n')
      .replace(VERIFY, (whole) => (gates.length > 0 ? whole.replace(/-Gate \S+/, `-Gate ${gates.join(',')}`) : whole));
    texts[name] = [head, ...blocks].join('\n\n- Requirement: ') + closing;
    briefBlockers.set(`${match[1]}#${match[2]}`, blocks.length);
  }
  for (const { index, stageId, attempt } of fixEvents) {
    const count = briefBlockers.get(`${stageId}#${attempt}`);
    if (count !== undefined) journal[index] = { ...(journal[index] as Json), blockerCount: count };
  }

  // gate-<id>.json files: only the gates the POC ran at some point in the stage.
  const gates: ParityRecord['gates'] = {};
  for (const [stageId, byGate] of Object.entries(record.gates)) {
    const kept = keptInStage(stageId);
    gates[stageId] = Object.fromEntries(Object.entries(byGate).filter(([gate]) => kept.has(gate)));
  }

  // build-result.json: the last pass's gate results, cut where the POC stopped.
  let result = record.result;
  if (result && typeof result === 'object' && Array.isArray((result as Json).stages)) {
    const stages = ((result as Json).stages as Json[]).map((stage) => {
      if (!Array.isArray(stage.gateResults)) return stage;
      const out: Json[] = [];
      let failed = false;
      // Sequential results come first; after a failed one the POC ran neither the rest nor the parallel gates.
      for (const gate of stage.gateResults as Json[]) {
        if (failed) break;
        out.push(gate);
        if (!parallelGates.has(String(gate.gate)) && gate.passed !== true) failed = true;
      }
      return { ...stage, gateResults: out };
    });
    result = { ...(result as Json), stages };
  }

  return { ...record, journal, texts, gates, result };
}

/** The gate ids the packs run concurrently. */
export async function parallelGateIds(): Promise<Set<string>> {
  const { loadPackSet } = await import('../../src/packs/loader.ts');
  const set = await loadPackSet();
  return new Set(Object.entries(set.gates).filter(([, gate]) => gate.parallel).map(([id]) => id));
}

/** Both records with every deliberate difference applied: D-02 on both sides, D-14 on the Node record. */
export function applyKnownDifferences(golden: ParityRecord, node: ParityRecord, parallelGates: ReadonlySet<string>): { golden: ParityRecord; node: ParityRecord } {
  return { golden: withoutPageLists(golden), node: withoutPageLists(pocGatePassView(node, parallelGates)) };
}
