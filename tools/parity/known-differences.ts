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
// - D-24: POC fixes carried over after the baseline (af8653b, c7ae6ad). The golden is moved forward to what the POC
//   records since: the 02.5 compose prompt's bounded design pass, the demo-3page fixture's `Channel:culture` route
//   count key, and stage 02's ceiling of $700 ($4 dry run) instead of $650 ($2) in each fix pass's budget.
// - D-27: a judge stopped by a usage limit resumes its own session, so its verdict comes from
//   judge-<kind>-<n>-limit<k>.out.jsonl. The Node record's judge stdoutFile is mapped back to the first run's.
// - D-29: a stage's cost counts every attempt of a work package; the POC counted only the last. The Node record's
//   stage-end costUsd drops the attempts a later attempt of the same package superseded. Fix passes are left alone:
//   both harnesses count each of their sessions.
// - D-36: stage 02's model package (prompt-02.1.md) has an admin-polish step before docs/content-bootstrapping.md: the
//   home page's own page type, content type icons and language flags. The golden's prompt gains that step.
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

// D-24: the compose template text c7ae6ad replaced, as the golden's prompts render it.
const CARRIED_TEXT: [string, string][] = [
  [
    'changes they asked for, checks every page against its design, and writes the tests.',
    'changes they asked for, writes the tests, and then checks every page against its design once.',
  ],
  [
    [
      '2. **Every page as its design, 1:1.** `pwsh -File scripts/verify.ps1 -Gate design > claude-local-artifacts/verify.log 2>&1`',
      '   runs the likeness check over every page (length, pictures, scroll animation, and content both ways) and names',
      '   each page that differs. Fix the page, not the design, until it names none. Compare them rendered, not as source: serve `build_resources/html_design` (for example',
      '   `npx http-server build_resources/html_design`) and open `/design/<file>.html` beside the built page, scrolled to',
      '   the bottom, at 1440 px. Every section the design shows, with its photos, logos and background images, is on the',
      "   built page in the same arrangement. The `design` gate's likeness check measures page height, the pictures shown",
      '   and the scroll animations against the design and leaves both screenshots in `.harness/design-shots/`.',
    ].join('\n'),
    [
      '2. **Every page as its design, 1:1 — one bounded pass, done last.** Do items 1, 3, 4 and 5 first, so the site is',
      '   built, tested, serialized and committed before any polishing. Then run',
      '   `pwsh -File scripts/verify.ps1 -Gate design > claude-local-artifacts/verify.log 2>&1` **once**. It runs the',
      '   likeness check over every page (length, pictures, scroll animation, and content both ways), names each page',
      '   that differs and leaves both screenshots in `.harness/design-shots/`; look at those, not at source. Fix what it',
      '   names that is structural: a missing or extra section, missing copy, missing photos or logos, a band in the wrong',
      '   colour. Run it a second time to confirm, and stop there: whatever is still named goes into',
      "   `docs/design-deviations.md`, and the harness's own gate and fix passes take it from there. Do not write your own",
      "   measuring scripts, and do not tune pixel heights or spacing. The design files are a mirror without the site's",
      '   scripts, so a carousel or slider in them lays out unstyled and too wide; build it as the carousel the live site',
      '   has. After any content change here, re-serialize (`--kxp-ci-store`, site stopped) and commit before you finish.',
    ].join('\n'),
  ],
];
const COMPOSE_PROMPT = /(^|\/)prompt-02\.5(-retry\d+)?\.md$/;
const RESOLVED_SPEC = /(^|\/)stage-spec\.resolved\.json$/;
const STAGE_02 = '02-brochure_site';
/** Stage 02's ceiling before and after af8653b: the real manifest, then the dry-run profile. */
const STAGE_02_CEILINGS: [number, number][] = [[650, 700], [2, 4]];
const FIX_FRACTIONS = [0.4, 0.3];

const cents = (value: number) => Math.round(value * 100) / 100;

/** A fix pass's budget under the old stage 02 ceiling, as it is under the new one; anything else unchanged. */
function carriedFixBudget(value: number, attempt: number): number {
  const fraction = FIX_FRACTIONS[attempt - 1];
  if (fraction === undefined) return value;
  const pair = STAGE_02_CEILINGS.find(([from]) => cents(from * fraction) === value);
  return pair ? cents(pair[1] * fraction) : value;
}

// D-36: the admin-polish step packs/kentico.brochure-site/package-model.md.tmpl adds as item 7.
const MODEL_PROMPT = /(^|\/)prompt-02\.1(-retry\d+)?\.md$/;
const ADMIN_POLISH_BEFORE = '7. **Write `docs/content-bootstrapping.md`**';
const ADMIN_POLISH_AFTER = [
  '7. **Admin polish an editor sees first.**',
  "   - The home page has a page content type of its own: the one the spec's home route names, used by no other",
  '     page, with the `xp-home` icon. If the content model documents put the home page on a shared type, the spec',
  '     wins: create the home type with the fields the home design needs, and record it in `docs/design-deviations.md`.',
  '   - Every content type gets an `xp-*` icon that fits what it holds, never the default.',
  '   - Every content language has a flag icon (`xp-flag-united-kingdom` for en-GB, `xp-flag-united-states` for',
  "     en-US). Step 01 sets the primary language's; set any that is still empty through the language update.",
  '8. **Write `docs/content-bootstrapping.md`**',
].join('\n');

/** D-24: the golden as the POC records it since af8653b and c7ae6ad. Apply to the golden only. */
export function withCarriedPocChanges(record: ParityRecord): ParityRecord {
  const texts = Object.fromEntries(Object.entries(record.texts).map(([name, body]) => {
    let text = body;
    if (COMPOSE_PROMPT.test(name)) for (const [from, to] of CARRIED_TEXT) text = text.split(from).join(to);
    if (MODEL_PROMPT.test(name)) text = text.split(ADMIN_POLISH_BEFORE).join(ADMIN_POLISH_AFTER);
    if (RESOLVED_SPEC.test(name)) text = text.replace(/"NorthwindWeb\|en-US"/g, '"NorthwindWeb:en-US"');
    return [name, text];
  }));
  const journal = (record.journal as Json[]).map((event) => {
    const fix = /^fix(\d+)$/.exec(String(event.workPackageId ?? ''));
    if (event.stageId !== STAGE_02 || !fix || typeof event.maxBudgetUsd !== 'number') return event;
    return { ...event, maxBudgetUsd: carriedFixBudget(event.maxBudgetUsd, Number(fix[1])) };
  });
  const claudeCalls = record.claudeCalls.map((call) => {
    const fix = new RegExp(`/${STAGE_02}/builder-fix(\\d+)-`).exec(call.arguments);
    if (!fix) return call;
    return { ...call, arguments: call.arguments.replace(/--max-budget-usd (\S+)/, (_whole, value: string) => `--max-budget-usd ${carriedFixBudget(Number(value), Number(fix[1]))}`) };
  });
  return { ...record, texts, journal, claudeCalls };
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

const LIMIT_RETRY_OUTPUT = /-limit\d+(\.out\.jsonl)$/;

/** D-27: a judge's stdoutFile names the first run, as the POC's did. Apply to the Node record. */
export function withFirstJudgeOutput(record: ParityRecord): ParityRecord {
  const judges = Object.fromEntries(Object.entries(record.judges).map(([name, judge]) => {
    const stdoutFile = (judge as Json | null)?.stdoutFile;
    return [name, typeof stdoutFile === 'string' ? { ...(judge as Json), stdoutFile: stdoutFile.replace(LIMIT_RETRY_OUTPUT, '$1') } : judge];
  }));
  return { ...record, judges };
}

const FIX_SESSION = /^fix\d+$/;

/**
 * D-29: each stage's cost, and each work package's in build-result.json, as the POC summed them: from the last attempt
 * of each work package. Apply to the Node record.
 */
export function withLastAttemptStageCost(record: ParityRecord): ParityRecord {
  const superseded = new Map<string, number>();
  const lastCost = new Map<string, number>();
  const stageCost = new Map<string, number>();
  const journal = record.journal.map((entry) => {
    const event = entry as Json;
    const stageId = String(event.stageId ?? '');
    if (event.event === 'stage-start') {
      superseded.set(stageId, 0);
    } else if (event.event === 'wp-end' && !FIX_SESSION.test(String(event.workPackageId ?? ''))) {
      const key = `${stageId}/${String(event.workPackageId)}`;
      if (lastCost.has(key)) superseded.set(stageId, (superseded.get(stageId) ?? 0) + lastCost.get(key)!);
      lastCost.set(key, Number(event.costUsd ?? 0));
    } else if (event.event === 'stage-end' && typeof event.costUsd === 'number' && superseded.get(stageId)) {
      const costUsd = Number((event.costUsd - superseded.get(stageId)!).toFixed(4));
      stageCost.set(stageId, costUsd);
      return { ...event, costUsd };
    }
    return entry;
  });
  const result = record.result as Json | null;
  const stages = Array.isArray(result?.stages) ? (result.stages as Json[]) : null;
  if (!result || !stages) return { ...record, journal };
  const projected = stages.map((stage) => {
    const stageId = String(stage.id ?? '');
    if (!stageCost.has(stageId)) return stage;
    const workPackages = Array.isArray(stage.workPackages) ? (stage.workPackages as Json[]).map((wp) => {
      const key = `${stageId}/${String(wp.id)}`;
      return lastCost.has(key) && !FIX_SESSION.test(String(wp.id)) ? { ...wp, costUsd: lastCost.get(key) } : wp;
    }) : stage.workPackages;
    return { ...stage, costUsd: stageCost.get(stageId), workPackages };
  });
  return { ...record, journal, result: { ...result, stages: projected } };
}

/** Both records with every deliberate difference applied: D-02 on both sides, D-14, D-27 and D-29 on the Node record, D-24 on the golden. */
export function applyKnownDifferences(golden: ParityRecord, node: ParityRecord, parallelGates: ReadonlySet<string>): { golden: ParityRecord; node: ParityRecord } {
  return { golden: withoutPageLists(withCarriedPocChanges(golden)), node: withoutPageLists(withLastAttemptStageCost(withFirstJudgeOutput(pocGatePassView(node, parallelGates)))) };
}
