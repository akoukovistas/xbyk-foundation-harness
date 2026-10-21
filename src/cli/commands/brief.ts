// kfb init / prepare / ready / confirm / compile: the brief commands (plan sections 1-4 and 7).
// Exit codes as everywhere: 0 ok, 1 the brief is not ready (or compile refuses it), 2 harness or usage error.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { compileBrief, CompileFailed, CompileRefused, formatStagePlan, NotImplemented } from '../../brief/compile.ts';
import { confirmScope } from '../../brief/confirm.ts';
import { initBrief } from '../../brief/init.ts';
import { BriefError } from '../../brief/load.ts';
import { prepareBrief, SOURCE_KINDS, type PrepareMode } from '../../brief/adapters/index.ts';
import { runReadiness } from '../../brief/readiness/ready.ts';

export const BRIEF_USAGE = {
  init: 'Usage: kfb init <dir> --brand <name> --prefix <Prefix> [--source-url <url>] [--primary-language <culture>]',
  prepare: [
    'Usage: kfb prepare --brief <dir> --source <kind>:<path> [--source <kind>:<path> ...] [--mode passthrough|decompose]',
    '                   [--brand <name> --prefix <Prefix>]',
    'Sources are merged in the order given; disagreements go to readiness/CONFLICTS.json. Kinds:',
    ...Object.entries(SOURCE_KINDS).map(([kind, what]) => `  ${kind.padEnd(14)} ${what}`),
  ].join('\n'),
  ready: 'Usage: kfb ready --brief <dir> [--json]',
  confirm: [
    'Usage: kfb confirm --brief <dir> [--languages <c,c>|none] [--second-channel none|regional|<url>|brief]',
    '                   [--second-channel-brief <file>] [--placeholders accept] [--note <text>]',
    'Records the owner\'s answer. Run it only after asking the owner; never pick a language or a channel for them.',
  ].join('\n'),
  compile: [
    'Usage: kfb compile --brief <dir> [--preview] [--dry-run] [--responses <dir>]',
    '  --preview          print the stage plan (which reasoning phases would run or reuse an answer); writes nothing',
    '  --dry-run          read the checked-in sample answers instead of starting paid sessions (stub sessions only)',
    '  --responses <dir>  read recorded answers from <dir> first (e.g. the spec/responses of a POC run); implies --dry-run',
  ].join('\n'),
} as const;

type Handler = (args: string[]) => Promise<number>;

function guard(name: keyof typeof BRIEF_USAGE, handler: Handler): Handler {
  return async (args) => {
    try {
      return await handler(args);
    } catch (error) {
      if (error instanceof CompileRefused) {
        console.error(`kfb ${name}: refused: ${error.message}`);
        return 1;
      }
      if (error instanceof CompileFailed) {
        console.error(`kfb ${name}: failed: ${error.message}`);
        return 1;
      }
      if (error instanceof BriefError || error instanceof NotImplemented || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
        console.error(`kfb ${name}: ${(error as Error).message}\n\n${BRIEF_USAGE[name]}`);
        return 2;
      }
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
    options: { brand: { type: 'string' }, prefix: { type: 'string' }, 'source-url': { type: 'string' }, 'primary-language': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.init);
    return 0;
  }
  if (positionals.length !== 1) throw new BriefError('kfb init takes exactly one folder');
  const manifest = await initBrief(positionals[0], { brand: values.brand ?? '', prefix: values.prefix ?? '', sourceUrl: values['source-url'], primaryLanguage: values['primary-language'] });
  console.log(`Brief ${manifest.project.prefix} (${manifest.project.brand}) created in ${positionals[0]}. Next: kfb prepare --brief ${positionals[0]} --source <kind>:<path>`);
  return 0;
});

export const prepareCommand = guard('prepare', async (args) => {
  const { values } = parseArgs({
    args, strict: true,
    options: {
      brief: { type: 'string' }, source: { type: 'string', multiple: true }, mode: { type: 'string' }, brand: { type: 'string' }, prefix: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.prepare);
    return 0;
  }
  const sources = values.source ?? [];
  if (sources.length === 0) throw new BriefError('--source <kind>:<path> is required');
  const brief = requireBrief(values.brief);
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
      'second-channel-brief': { type: 'string' }, placeholders: { type: 'string' }, note: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.confirm);
    return 0;
  }
  const added = await confirmScope(requireBrief(values.brief), {
    languages: values.languages, secondChannel: values['second-channel'], secondChannelBrief: values['second-channel-brief'] ? await readFile(values['second-channel-brief'], 'utf8') : undefined, placeholders: values.placeholders, note: values.note,
  });
  for (const entry of added) console.log(`Recorded: ${entry.topic} = ${entry.value}`);
  console.log(`The readiness verdict is now stale. Next: kfb ready --brief ${values.brief}`);
  return 0;
});

export const compileCommand = guard('compile', async (args) => {
  const { values } = parseArgs({
    args, strict: true,
    options: { brief: { type: 'string' }, preview: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, responses: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(BRIEF_USAGE.compile);
    return 0;
  }
  const result = await compileBrief(requireBrief(values.brief), {
    preview: values.preview ?? false, dryRun: values['dry-run'] ?? false, ...(values.responses ? { responsesDir: values.responses } : {}),
    log: (line) => console.log(line),
  });
  console.log(formatStagePlan(result));
  if (result.written) console.log(`Compiled. Next: kfb build --brief ${values.brief}${result.record?.dryRun ? ' --dry-run' : ''}`);
  return 0;
});
