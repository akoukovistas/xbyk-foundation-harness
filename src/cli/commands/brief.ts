// kfb init / prepare / ready / confirm / compile / resolve: the brief commands (plan sections 1-4 and 7).
// Exit codes as everywhere: 0 ok, 1 the brief is not ready (or compile or resolve refuses), 2 harness or usage error.
// init, prepare, confirm, compile and resolve take --json: exactly one object on stdout ({ schemaVersion, kind, exitCode, error, ...},
// shapes in BRIEF_USAGE), progress on stderr; an error is the same object with "error" set.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { compileBrief, CompileFailed, CompileRefused, formatStagePlan, NotImplemented, type CompileResult } from '../../brief/compile.ts';
import { confirmScope } from '../../brief/confirm.ts';
import { initBrief } from '../../brief/init.ts';
import { BriefError } from '../../brief/load.ts';
import { prepareBrief, SOURCE_KINDS, type PrepareMode, type PrepareResult } from '../../brief/adapters/index.ts';
import { runReadiness } from '../../brief/readiness/ready.ts';
import { resolveConflict, ResolveRefused, type ResolveResult } from '../../brief/resolve.ts';

export const BRIEF_USAGE = {
  init: [
    'Usage: kfb init <dir> --brand <name> --prefix <Prefix> [--source-url <url>] [--primary-language <culture>] [--json]',
    '  --json   one object on stdout: { "schemaVersion": 1, "kind": "kfb-init", "exitCode", "error", "brief", "brand",',
    '           "prefix", "primaryLanguage", "sourceUrl", "next" }',
    'Exit codes: 0 created, 2 usage error (missing brand or prefix, or the folder already holds a brief).',
  ].join('\n'),
  prepare: [
    'Usage: kfb prepare --brief <dir> --source <kind>:<path> [--source <kind>:<path> ...] [--mode passthrough|decompose]',
    '                   [--brand <name> --prefix <Prefix>] [--json]',
    'Sources are merged in the order given; disagreements go to readiness/CONFLICTS.json (settle them with kfb resolve).',
    'The same folder or file imported again (a re-run crawl, a fixed staged folder) replaces its earlier import. Kinds:',
    ...Object.entries(SOURCE_KINDS).map(([kind, what]) => `  ${kind.padEnd(14)} ${what}`),
    '  --json   one object on stdout: { "schemaVersion": 1, "kind": "kfb-prepare", "exitCode", "error", "brief",',
    '           "sources": [ { "source", "kind", "sourceId", "mode", "created", "stages": [ { "stageId", "enabled" } ],',
    '                          "counts": {}, "conflicts": { "added", "unresolved" }, "followUps": [ { "step", "reason" } ],',
    '                          "warnings": [] } ], "next" }  (on an error, the sources imported before it are listed)',
    'Exit codes: 0 imported, 2 usage or source error.',
  ].join('\n'),
  ready: 'Usage: kfb ready --brief <dir> [--json]',
  confirm: [
    'Usage: kfb confirm --brief <dir> [--languages <c,c>|none] [--second-channel none|regional|<url>|brief]',
    '                   [--second-channel-brief <file>] [--placeholders accept] [--note <text>]',
    '                   [--json]',
    'Records the owner\'s answer. Run it only after asking the owner; never pick a language or a channel for them.',
    '  --json   one object on stdout: { "schemaVersion": 1, "kind": "kfb-confirm", "exitCode", "error", "brief",',
    '           "recorded": [ { "topic", "value" } ], "next" }',
    'Exit codes: 0 recorded, 2 usage error.',
  ].join('\n'),
  compile: [
    'Usage: kfb compile --brief <dir> [--preview] [--fresh] [--dry-run] [--responses <dir>] [--json]',
    '  --preview          print the stage plan (which reasoning phases would run or reuse an answer); writes nothing',
    '  --fresh            ignore answers cached in compiled/cache (an answer that fails its check is never cached)',
    '  --dry-run          read the checked-in sample answers instead of starting paid sessions (stub sessions only)',
    '  --responses <dir>  read recorded answers from <dir> first (e.g. the spec/responses of a POC run); implies --dry-run',
    '  --json             one object on stdout, progress on stderr: { "schemaVersion": 1, "kind": "kfb-compile", "exitCode",',
    '                     "error", "brief", "mode": "precompiled"|"compiled", "verdict", "briefHash", "stagesDir", "written",',
    '                     "dryRun", "stages": [ { "stageId", "schemaVersion", "enabled", "disabledReason", "routes",',
    '                     "designFiles", "acceptance", "checks" } ], "phases": [ { "phase", "label", "status", "costUsd" } ],',
    '                     "totalCostUsd", "warnings": [], "compiledRecord", "next" }',
    'Exit codes: 0 compiled (or previewed), 1 refused (brief not ready or stale) or a phase failed, 2 usage error.',
  ].join('\n'),
  resolve: [
    'Usage: kfb resolve --brief <dir> --conflict <id> --keep <n|option text|source id> [--note <text>] [--by <who>]',
    '                   [--edited] [--json]',
    'Settles one conflict in readiness/CONFLICTS.json: records the option kept, who (--by, default "<OS user> via',
    'kfb resolve"), when and the note; readiness R-11 then lists it as resolved. Ask the owner which option is right first.',
    '  --keep      the option number (1-based), its exact text, or a source id it names ("brief" = what the brief holds',
    '              now). Option 1 is what the brief holds now. Keeping another option of a page copy or file conflict',
    '              swaps the alternate copy into the brief (the old copy moves to the alternate path); any other option',
    '              must be edited into the brief first (with the owner) and then needs --edited, or the command refuses.',
    '  --json      one object on stdout: { "schemaVersion": 1, "kind": "kfb-resolve", "exitCode", "error", "brief",',
    '              "conflictId", "topic", "kept": { "index", "option" }, "applied": { "action":',
    '              "none"|"swapped-alternate"|"edited-by-caller", "file", "alternate" }, "resolution", "resolvedBy",',
    '              "resolvedAt", "unresolved": [ids], "next" }',
    'The readiness verdict is stale afterwards: run kfb ready again.',
    'Exit codes: 0 resolved, 1 refused (already resolved, or the option needs an edit and --edited is missing),',
    '2 usage error (unknown brief, conflict or option).',
  ].join('\n'),
} as const;

type Handler = (args: string[]) => Promise<number>;

/** Commands whose errors are printed as their JSON object under --json (ready --json prints only the readiness report). */
const JSON_COMMANDS = new Set<keyof typeof BRIEF_USAGE>(['init', 'prepare', 'confirm', 'compile', 'resolve']);

/** An error carrying what a --json command had done before it failed. */
class PartialFailure extends Error {
  readonly partial: Record<string, unknown>;
  readonly inner: unknown;
  constructor(inner: unknown, partial: Record<string, unknown>) {
    super((inner as Error).message);
    this.inner = inner;
    this.partial = partial;
  }
}

function guard(name: keyof typeof BRIEF_USAGE, handler: Handler): Handler {
  return async (args) => {
    const json = JSON_COMMANDS.has(name) && args.includes('--json');
    const report = (exitCode: 1 | 2, error: string, human: string, partial: Record<string, unknown>) => {
      if (json) console.log(JSON.stringify({ schemaVersion: 1, kind: `kfb-${name}`, ...partial, exitCode, error }, null, 2));
      else console.error(human);
      return exitCode;
    };
    try {
      return await handler(args);
    } catch (caught) {
      const partial = caught instanceof PartialFailure ? caught.partial : {};
      const error = caught instanceof PartialFailure ? caught.inner : caught;
      if (error instanceof CompileRefused || error instanceof ResolveRefused) {
        return report(1, `refused: ${error.message}`, `kfb ${name}: refused: ${error.message}`, partial);
      }
      if (error instanceof CompileFailed) {
        return report(1, `failed: ${error.message}`, `kfb ${name}: failed: ${error.message}`, partial);
      }
      if (error instanceof BriefError || error instanceof NotImplemented || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
        return report(2, (error as Error).message, `kfb ${name}: ${(error as Error).message}\n\n${BRIEF_USAGE[name]}`, partial);
      }
      // Anything else is a harness defect: still one JSON object with the error, never a bare stack trace.
      if (json) return report(2, `harness error: ${(error as Error)?.message ?? String(error)}`, '', partial);
      throw error;
    }
  };
}

function requireBrief(value: string | undefined): string {
  if (!value) throw new BriefError('--brief <dir> is required');
  return value;
}

export const initCommand = guard('init', async (args) => {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, strict: true,
    options: { brand: { type: 'string' }, prefix: { type: 'string' }, 'source-url': { type: 'string' }, 'primary-language': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.init);
    return 0;
  }
  if (positionals.length !== 1) throw new BriefError('kfb init takes exactly one folder');
  const manifest = await initBrief(positionals[0], { brand: values.brand ?? '', prefix: values.prefix ?? '', sourceUrl: values['source-url'], primaryLanguage: values['primary-language'] });
  const next = `kfb prepare --brief ${positionals[0]} --source <kind>:<path>`;
  if (values.json) {
    console.log(JSON.stringify({
      schemaVersion: 1, kind: 'kfb-init', exitCode: 0, error: null, brief: positionals[0], brand: manifest.project.brand, prefix: manifest.project.prefix,
      primaryLanguage: manifest.project.primaryLanguage, sourceUrl: manifest.project.sourceUrl ?? null, next,
    }, null, 2));
    return 0;
  }
  console.log(`Brief ${manifest.project.prefix} (${manifest.project.brand}) created in ${positionals[0]}. Next: kfb prepare --brief ${positionals[0]} --source <kind>:<path>`);
  return 0;
});

export const prepareCommand = guard('prepare', async (args) => {
  const { values } = parseArgs({
    args, strict: true,
    options: {
      brief: { type: 'string' }, source: { type: 'string', multiple: true }, mode: { type: 'string' }, brand: { type: 'string' }, prefix: { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.prepare);
    return 0;
  }
  const sources = values.source ?? [];
  if (sources.length === 0) throw new BriefError('--source <kind>:<path> is required');
  const brief = requireBrief(values.brief);
  if (values.json) {
    const done: (PrepareResult & { source: string })[] = [];
    for (const source of sources) {
      try {
        done.push({ source, ...(await prepareBrief(brief, { source, mode: values.mode as PrepareMode | undefined, brand: values.brand, prefix: values.prefix })) });
      } catch (error) {
        throw new PartialFailure(error, { brief, sources: done, next: null });
      }
    }
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'kfb-prepare', exitCode: 0, error: null, brief, sources: done, next: `kfb ready --brief ${brief}` }, null, 2));
    return 0;
  }
  for (const source of sources) {
    const result = await prepareBrief(brief, { source, mode: values.mode as PrepareMode | undefined, brand: values.brand, prefix: values.prefix });
    console.log(`Prepared ${brief} from ${source}${result.mode ? ` (${result.mode})` : ''} as source '${result.sourceId}'${result.created ? '; the brief was created' : ''}.`);
    if (result.stages.length > 0) console.log(`  stages: ${result.stages.map((s) => `${s.stageId}${s.enabled ? '' : ' (disabled)'}`).join(', ')}`);
    const counts = Object.entries(result.counts).map(([k, v]) => `${k} ${v}`).join(', ');
    if (counts) console.log(`  ${counts}`);
    if (result.conflicts.added > 0) console.log(`  conflicts: ${result.conflicts.added} recorded, ${result.conflicts.unresolved} unresolved (readiness/CONFLICTS.json)`);
    for (const followUp of result.followUps) console.log(`  needs the ${followUp.step} step: ${followUp.reason}`);
    for (const warning of result.warnings) console.warn(`  warning: ${warning}`);
  }
  console.log(`Next: kfb ready --brief ${brief}`);
  return 0;
});

export const readyCommand = guard('ready', async (args) => {
  const { values } = parseArgs({ args, strict: true, options: { brief: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(BRIEF_USAGE.ready);
    return 0;
  }
  const { report, mdPath } = await runReadiness(requireBrief(values.brief));
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const decide = report.findings.filter((f) => f.group === 'decide').length;
    console.log(`Readiness: ${report.verdict} (${report.counts.blockers} blocker(s), ${report.counts.warnings} warning(s); ${decide} decision(s) for the owner). Report: ${mdPath}`);
    for (const finding of report.findings.filter((f) => f.severity === 'blocker').slice(0, 15)) {
      console.log(`  ${finding.group === 'decide' ? 'DECIDE ' : 'BLOCKER'} [${finding.check}] ${finding.message}`);
    }
  }
  return report.verdict === 'not-ready' ? 1 : 0;
});

export const confirmCommand = guard('confirm', async (args) => {
  const { values } = parseArgs({
    args, strict: true,
    options: {
      brief: { type: 'string' }, languages: { type: 'string', multiple: true }, 'second-channel': { type: 'string' },
      'second-channel-brief': { type: 'string' }, placeholders: { type: 'string' }, note: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.confirm);
    return 0;
  }
  const added = await confirmScope(requireBrief(values.brief), {
    languages: values.languages, secondChannel: values['second-channel'], secondChannelBrief: values['second-channel-brief'] ? await readFile(values['second-channel-brief'], 'utf8') : undefined, placeholders: values.placeholders, note: values.note,
  });
  if (values.json) {
    console.log(JSON.stringify({
      schemaVersion: 1, kind: 'kfb-confirm', exitCode: 0, error: null, brief: values.brief,
      recorded: added.map((entry) => ({ topic: entry.topic, value: entry.value })), next: `kfb ready --brief ${values.brief}`,
    }, null, 2));
    return 0;
  }
  for (const entry of added) console.log(`Recorded: ${entry.topic} = ${entry.value}`);
  console.log(`The readiness verdict is now stale. Next: kfb ready --brief ${values.brief}`);
  return 0;
});

export const compileCommand = guard('compile', async (args) => {
  const { values } = parseArgs({
    args, strict: true,
    options: {
      brief: { type: 'string' }, preview: { type: 'boolean' }, fresh: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, responses: { type: 'string' }, json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.compile);
    return 0;
  }
  const json = values.json ?? false;
  const brief = requireBrief(values.brief);
  const result = await compileBrief(brief, {
    preview: values.preview ?? false, fresh: values.fresh ?? false, dryRun: values['dry-run'] ?? false, ...(values.responses ? { responsesDir: values.responses } : {}),
    log: (line) => (json ? console.error(line) : console.log(line)),
  });
  if (json) {
    console.log(JSON.stringify(compileSummary(brief, result), null, 2));
    return 0;
  }
  console.log(formatStagePlan(result));
  if (result.written) console.log(`Compiled. Next: kfb build --brief ${values.brief}${result.record?.dryRun ? ' --dry-run' : ''}`);
  return 0;
});

/** What `kfb compile --json` prints. schemaVersion changes only when a field changes meaning or goes away. */
export function compileSummary(brief: string, result: CompileResult): Record<string, unknown> {
  const record = result.record;
  return {
    schemaVersion: 1,
    kind: 'kfb-compile',
    exitCode: 0,
    error: null,
    brief,
    mode: result.mode,
    verdict: result.verdict,
    briefHash: result.briefHash,
    stagesDir: result.stagesDir,
    written: result.written,
    dryRun: record?.dryRun ?? false,
    stages: result.stages,
    phases: (record?.phases ?? []).map((p) => ({ phase: p.phase, label: p.label, status: p.status, costUsd: p.costUsd, ...(p.note ? { note: p.note } : {}) })),
    totalCostUsd: record?.totalCostUsd ?? 0,
    warnings: record?.warnings ?? [],
    compiledRecord: result.written ? path.join(path.resolve(brief), 'compiled', 'COMPILED.json') : null,
    next: result.written ? `kfb build --brief ${brief}${record?.dryRun ? ' --dry-run' : ''}` : null,
  };
}

export const resolveCommand = guard('resolve', async (args) => {
  const { values } = parseArgs({
    args, strict: true,
    options: {
      brief: { type: 'string' }, conflict: { type: 'string' }, keep: { type: 'string' }, note: { type: 'string' }, by: { type: 'string' },
      edited: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.resolve);
    return 0;
  }
  const brief = requireBrief(values.brief);
  if (!values.conflict) throw new BriefError('--conflict <id> is required');
  if (values.keep === undefined) throw new BriefError('--keep <option number|text|source id> is required');
  const result: ResolveResult = await resolveConflict(brief, { conflictId: values.conflict, keep: values.keep, note: values.note, by: values.by, edited: values.edited ?? false });
  const next = `kfb ready --brief ${brief}`;
  if (values.json) {
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'kfb-resolve', exitCode: 0, error: null, ...result, next }, null, 2));
    return 0;
  }
  console.log(`Resolved ${result.conflictId} (${result.topic}): ${result.resolution}; by ${result.resolvedBy}.`);
  if (result.applied.action === 'swapped-alternate') console.log(`  ${result.applied.file} now holds the kept copy; the previous one is in ${result.applied.alternate}`);
  console.log(`  ${result.unresolved.length} unresolved conflict(s) left${result.unresolved.length ? `: ${result.unresolved.join(', ')}` : ''}. The readiness verdict is stale. Next: ${next}`);
  return 0;
});
