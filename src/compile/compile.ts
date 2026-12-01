// kfb compile for a decomposed or assembled brief (plan section 4, M6 part 2): the brief becomes a run-folder shim
// (shim.ts), and the POC's ingest phases from "fragments" to "check" run on it in Invoke-Ingest.ps1's order, with the
// POC's own scripts (compile/poc/):
//
//   fragments    render-webpage-items.mjs (brief routes win, fragments.ts) + render-asset-table.mjs
//   conventions  P3 design conventions (skipped when the brief supplies design/conventions.md), checked by
//                check-design-conventions.mjs, one corrective resume
//   spec         P4 spec writer
//   assemble-02  assemble-stage.mjs --stage 02 --write-profile --skill
//   assemble-NN  P5 stage delta per stage 03-06, assemble-stage.mjs --previous; a document set over the 1200-line cap
//                gets one "shorten it" turn in the same session (paid sessions only, as in the POC)
//   assemble-07  forms: no session - write-forms-delta.mjs writes the delta from discovery/FORMS.json (the brief's
//                inventory or the forms detected on its pages, shim.ts) and the owner's forms brief
//   design       design acceptance severities from design/archetypes.json (acceptance.ts)
//   check        check-build-resources.mjs per stage (gating), check-spec-literals.mjs and check-acceptance.mjs
//                (advisory: the POC never ran them in its pipeline)
//
// Reasoning phases run as tool-less headless sessions (session.ts) or, in a dry run, read the POC's checked-in sample
// responses (or a --responses folder, e.g. a POC run's spec/responses for a replay) after a stub session exercises
// the session plumbing for $0. Real answers are cached in compiled/cache/ by the sha256 of the rendered prompt, which
// is a function of every brief section the phase reads, so an unchanged input is never paid for twice.
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ClaudeCommandOptions } from '../claude/runner.ts';
import { loadPackSet } from '../packs/loader.ts';
import { STAGE_SPEC_SCHEMAS, validateStageSpec, type StageSpec } from '../spec/validate.ts';
import { BRIEF_PATHS, briefPath, hashFile, isDirectory, isFile, listFilesRecursive, readJson, writeJson, type LoadedBrief } from '../brief/load.ts';
import { CORE_ARCHETYPES } from '../brief/types.ts';
import { generatedArchetypes, injectDesignAcceptance, type DesignSeverityChange } from './acceptance.ts';
import { carryRouteNaming, type RouteProposal } from './carry-routes.ts';
import { injectAdminAcceptance, ownHomePageType } from './home-type.ts';
import { renderFragments } from './fragments.ts';
import { evidenceNeedles } from '../brief/readiness/stage-checks.ts';
import { MIGRATION_STAGE_ID, migrationScope, writeMigrationStage } from './migration.ts';
import { MAX_DOC_LINES, POC_SAMPLES, POC_STAGE_IDS, runPocScript, sortKeys } from './poc.ts';
import { invokeIngestSession, SESSION_DEFAULTS, type AnswerKind, type IngestSessionOptions, type SessionRecord, type SessionSettings } from './session.ts';
import { designFileOf, writeShim, type ShimResult } from './shim.ts';

export class CompileFailed extends Error {}

export type ResponseMode = 'session' | 'samples';

export interface DecomposedCompileOptions {
  /** Plan only: no session, nothing written to the brief. */
  preview?: boolean;
  /** Ignore answers cached in compiled/cache: every phase runs a session again. */
  fresh?: boolean;
  /** Reasoning phases read sample responses; the session plumbing runs on the stub. */
  dryRun?: boolean;
  /** Recorded or sample responses to read first (implies a dry run); the POC's samples fill any gap. */
  responsesDir?: string;
  /** Which claude for real sessions (tests: the stub through KFB_CLAUDE_COMMAND or `command`). */
  claude?: ClaudeCommandOptions;
  settings?: SessionSettings;
  /** Replaces invokeIngestSession (tests). */
  runSession?: (options: IngestSessionOptions) => Promise<SessionRecord>;
  log?: (line: string) => void;
}

export interface PhaseRecord {
  phase: 'P3' | 'P4' | 'P5' | 'P5-trim';
  label: string;
  stage?: string;
  status: 'session' | 'cached' | 'sample' | 'supplied' | 'would-run';
  promptSha256?: string;
  promptKb?: number;
  /** The response the phase consumed: relative to compiled/ for sessions and cache hits, absolute for a sample. */
  response?: string;
  sessionId?: string;
  costUsd: number;
  wallClockSeconds?: number;
  retried?: boolean;
  continued?: boolean;
  /** The dry run's session ran on the stub (its cost is simulated and not counted). */
  stub?: boolean;
  note?: string;
}

export interface CompiledStage {
  stageId: string;
  schemaVersion: number | null;
  enabled: boolean;
  disabledReason?: string;
  routes: number;
  designFiles: number;
  acceptance: number;
  documents: number;
  documentLines: number;
  checks: { passed: boolean; blockers: number; minors: number; summary: string; gating: boolean };
  advisory: { literals?: string; acceptance?: string };
}

export interface CompiledRecord {
  schemaVersion: 1;
  mode: 'compiled';
  ok: boolean;
  briefHash: string;
  compiledAt: string;
  dryRun: boolean;
  responses: ResponseMode;
  responsesDir?: string;
  sessionSettings: SessionSettings;
  sectionHashes: Record<string, string>;
  phases: PhaseRecord[];
  totalCostUsd: number;
  stages: CompiledStage[];
  /** Stage 07's input: where the forms inventory came from and what it holds. */
  forms?: ShimResult['forms'];
  designSeverities: DesignSeverityChange[];
  warnings: string[];
  failures: string[];
  poc: { scripts: string; commit: string };
}

const POC_COMMIT = '2e335aefa53e7f4981413cda0c46fc12b4e4aef4';

function sha256(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

/** sha256 per brief section, over the files the compile reads from it (what the cache is a function of). */
export async function sectionHashes(dir: string): Promise<Record<string, string>> {
  const groups: Record<string, (relative: string) => boolean> = {
    scope: (r) => r === BRIEF_PATHS.scope,
    instructions: (r) => r === BRIEF_PATHS.instructions,
    sitemap: (r) => r.startsWith('sitemap/'),
    design: (r) => r.startsWith('design/') && r !== 'design/conventions.md',
    conventions: (r) => r === 'design/conventions.md',
    content: (r) => r.startsWith('content/'),
    contentModel: (r) => r.startsWith('content-model/'),
    project: (r) => r === BRIEF_PATHS.manifest,
  };
  const lines: Record<string, string[]> = Object.fromEntries(Object.keys(groups).map((k) => [k, []]));
  for (const relative of await listFilesRecursive(dir)) {
    for (const [name, accepts] of Object.entries(groups)) {
      if (!accepts(relative)) continue;
      // brief.json carries the readiness block, which changes on every `kfb ready`: only the project counts.
      const digest = relative === BRIEF_PATHS.manifest
        ? sha256(JSON.stringify((await readJson<{ project: unknown }>(path.join(dir, relative))).project))
        : await hashFile(path.join(dir, ...relative.split('/')));
      lines[name].push(`${relative}\u0000${digest}\n`);
    }
  }
  return Object.fromEntries(Object.entries(lines).map(([name, entries]) => [name, entries.length === 0 ? 'none' : sha256(entries.join(''))]));
}

/** The response a dry run reads: the --responses folder first, then the POC's samples; a file or a directory form. */
export function findSample(name: string, dirs: string[]): string | undefined {
  for (const dir of dirs) {
    for (const candidate of [name, `${name}.json`, `${name}.md`]) {
      const file = path.join(dir, candidate);
      if (isFile(file) || isFile(path.join(file, 'stageSpec.json'))) return file;
    }
  }
  return undefined;
}

/** Line count of the documents an assembled stage names, as check-build-resources counts them (Get-DocumentSetSize). */
export async function documentSetSize(stageDir: string): Promise<{ lines: number; documents: string[] }> {
  const spec = await readJson<StageSpec>(path.join(stageDir, 'stage-spec.json'));
  let lines = 0;
  for (const document of spec.contentModelDocs ?? []) {
    const file = path.join(stageDir, 'build_resources', 'content_model', document);
    if (isFile(file)) lines += (await readFile(file, 'utf8')).split(/\r?\n/).length;
  }
  return { lines, documents: spec.contentModelDocs ?? [] };
}

interface Context {
  brief: LoadedBrief;
  shim: ShimResult;
  compiledDir: string;
  cacheDir: string;
  mode: ResponseMode;
  sampleDirs: string[];
  options: DecomposedCompileOptions;
  settings: SessionSettings;
  phases: PhaseRecord[];
  warnings: string[];
  sessionDir: string;
  log: (line: string) => void;
}

interface CacheEntry {
  label: string;
  promptSha256: string;
  model: string;
  effort: string;
  response: string;
  sessionId: string;
  costUsd: number;
  cachedAt: string;
  sectionHashes: Record<string, string>;
}

async function renderPrompt(ctx: Context, phase: 'P3' | 'P4' | 'P5', stage?: string): Promise<{ file: string; text: string; kb: number }> {
  const args = ['--run', ctx.shim.runDir, '--phase', phase, ...(stage ? ['--stage', stage] : [])];
  const result = await runPocScript('render-prompt.mjs', args, { logDir: path.join(ctx.shim.runDir, 'logs'), logName: `render-prompt-${phase}${stage ? `-${stage}` : ''}` });
  const file = String(result.summary?.out);
  return { file, text: await readFile(file, 'utf8'), kb: Number(result.summary?.kb ?? 0) };
}

/**
 * Invoke-ReasoningPhase: the answer to one rendered prompt, from the cache, a session or a sample. Returns the path the
 * next step reads (a file, or a sample's directory form).
 */
async function respond(ctx: Context, input: {
  phase: 'P3' | 'P4' | 'P5'; label: string; stage?: string; prompt: { file: string; text: string; kb: number };
  kind: AnswerKind; sampleName: string; destination: string; validate?: (body: string) => Promise<string[]>;
}): Promise<{ response: string; record: PhaseRecord; session?: SessionRecord }> {
  const promptSha256 = sha256(input.prompt.text);
  const base = { phase: input.phase, label: input.label, ...(input.stage ? { stage: input.stage } : {}), promptSha256, promptKb: input.prompt.kb };
  const runSession = ctx.options.runSession ?? invokeIngestSession;

  if (ctx.mode === 'samples') {
    const sample = findSample(input.sampleName, ctx.sampleDirs);
    if (!sample) throw new CompileFailed(`no sample response ${input.sampleName} in ${ctx.sampleDirs.join(' or ')}`);
    let stubRecord: SessionRecord | undefined;
    if (!ctx.options.preview) {
      // The POC read the sample without a session; here the stub stands in for the CLI so the arguments, the evidence
      // and the record of a real session are exercised for $0.
      stubRecord = await runSession({
        runDir: ctx.shim.runDir, promptFile: input.prompt.file, destination: input.destination, kind: input.kind, label: input.label,
        settings: ctx.settings, claude: { ...ctx.options.claude, dryRun: true }, recordOnly: true, workingDirectory: ctx.sessionDir,
      });
    }
    ctx.log(`    ${input.label}: sample ${sample}`);
    return { response: sample, record: { ...base, status: 'sample', response: sample, costUsd: 0, ...(stubRecord ? { sessionId: stubRecord.sessionId, stub: true } : {}) } };
  }

  const cacheFile = path.join(ctx.cacheDir, `${input.label}.json`);
  const cached = !ctx.options.fresh && isFile(cacheFile) ? await readJson<CacheEntry>(cacheFile).catch(() => undefined) : undefined;
  const cachedResponse = cached ? path.join(ctx.cacheDir, cached.response) : undefined;
  // A cached answer is reused only while it still passes the phase's checks (an answer cached before checks were
  // re-run on retries, or under older checks, would otherwise fail every compile the same way).
  const cachedStillPasses = async () => !input.validate || !cachedResponse
    || (await input.validate(await readFile(cachedResponse, 'utf8'))).filter(Boolean).length === 0;
  if (cached && cachedResponse && cached.promptSha256 === promptSha256 && cached.model === ctx.settings.model && cached.effort === ctx.settings.effort && isFile(cachedResponse)
    && await cachedStillPasses()) {
    await mkdir(path.dirname(input.destination), { recursive: true });
    await cp(cachedResponse, input.destination);
    ctx.log(`    ${input.label}: unchanged input, answer reused from ${path.relative(ctx.compiledDir, cachedResponse)}`);
    return { response: input.destination, record: { ...base, status: 'cached', response: path.relative(ctx.compiledDir, cachedResponse).split(path.sep).join('/'), sessionId: cached.sessionId, costUsd: 0 } };
  }
  if (ctx.options.preview) return { response: input.destination, record: { ...base, status: 'would-run', costUsd: 0 } };

  ctx.log(`    ${input.label}: session (${ctx.settings.model}/${ctx.settings.effort}, cap ${ctx.settings.maxBudgetUsd} USD)`);
  const session = await runSession({
    runDir: ctx.shim.runDir, promptFile: input.prompt.file, destination: input.destination, kind: input.kind, label: input.label,
    settings: ctx.settings, claude: ctx.options.claude, validate: input.validate, workingDirectory: ctx.sessionDir,
  });
  if ((session.checkProblems ?? []).length === 0) await cacheAnswer(ctx, input.label, promptSha256, input.destination, session);
  else ctx.log(`    ${input.label}: the answer still fails its checks after ${session.retried ? 'its corrections' : 'one attempt'}; not cached, the next compile asks again`);
  return {
    response: input.destination,
    session,
    record: {
      ...base, status: 'session', sessionId: session.sessionId, costUsd: session.stub ? 0 : session.totalCostUsd, wallClockSeconds: session.wallClockSeconds,
      retried: session.retried, ...(session.continued ? { continued: true } : {}), ...(session.stub ? { stub: true } : {}),
    },
  };
}

async function cacheAnswer(ctx: Context, label: string, promptSha256: string, responseFile: string, session: SessionRecord): Promise<void> {
  const responseName = `responses/${label}${path.extname(responseFile) || '.txt'}`;
  await mkdir(path.join(ctx.cacheDir, 'responses'), { recursive: true });
  await cp(responseFile, path.join(ctx.cacheDir, ...responseName.split('/')));
  const entry: CacheEntry = {
    label, promptSha256, model: ctx.settings.model, effort: ctx.settings.effort, response: responseName, sessionId: session.sessionId,
    costUsd: session.totalCostUsd, cachedAt: new Date().toISOString(), sectionHashes: await sectionHashes(ctx.brief.dir),
  };
  await writeJson(path.join(ctx.cacheDir, `${label}.json`), entry);
}

async function conventionsPhase(ctx: Context): Promise<void> {
  const runDir = ctx.shim.runDir;
  const skillPath = path.join(runDir, 'out', 'agent-resources', 'design-conventions', 'SKILL.md');
  if (ctx.shim.conventionsSupplied) {
    ctx.phases.push({ phase: 'P3', label: 'P3', status: 'supplied', response: 'design/conventions.md', costUsd: 0, note: 'the brief supplies design/conventions.md; P3 did not run' });
    ctx.log('  conventions  (supplied by the brief)');
    return;
  }
  ctx.log('  conventions');
  if (!ctx.shim.hasTokens) throw new CompileFailed('P3 (design conventions) needs design/tokens.json, or supply design/conventions.md');
  const checksPath = path.join(runDir, 'design', 'CHECKS.design-conventions.json');
  const checkArgs = [
    '--skill', skillPath, '--tokens', path.join(runDir, 'design', 'DESIGN-TOKENS.json'),
    '--inventory', path.join(runDir, 'design', 'COMPONENT-INVENTORY.json'), '--brand', ctx.shim.brand, '--prefix', ctx.shim.prefix, '--out', checksPath,
  ];
  const logDir = path.join(runDir, 'logs');
  await mkdir(path.dirname(skillPath), { recursive: true });
  // councilsite: a 97-line skill against the 80-line budget ended the run; the session now gets to shorten it.
  const validate = async (text: string): Promise<string[]> => {
    await writeFile(skillPath, text, 'utf8');
    await runPocScript('check-design-conventions.mjs', checkArgs, { logDir, allowExitCodes: [0, 1] });
    const report = await readJson<{ checks: { findings: { severity: string; requirement: string; evidence: string }[] }[] }>(checksPath);
    return report.checks.flatMap((check) => check.findings.filter((f) => f.severity === 'blocker').map((f) => `${f.requirement} (${f.evidence})`));
  };
  const prompt = await renderPrompt(ctx, 'P3');
  const { response, record } = await respond(ctx, {
    phase: 'P3', label: 'P3', prompt, kind: 'markdown', sampleName: 'P3-design-conventions.md',
    destination: path.join(runDir, 'design', 'responses', 'P3-design-conventions.md'), validate,
  });
  ctx.phases.push(record);
  if (ctx.options.preview && record.status === 'would-run') return;
  await cp(response, skillPath);
  try {
    await runPocScript('check-design-conventions.mjs', checkArgs, { logDir });
  } catch (error) {
    throw new CompileFailed(`the design-conventions skill fails its check: ${(error as Error).message}`);
  }
}

async function assemble(ctx: Context, stage: string, response: string | undefined, previous?: string): Promise<void> {
  const runDir = ctx.shim.runDir;
  const args = ['--run', runDir, '--stage', stage];
  if (previous) args.push('--previous', previous);
  if (response) args.push('--response', response);
  if (stage === '02') args.push('--write-profile', '--skill', path.join(runDir, 'out', 'agent-resources', 'design-conventions', 'SKILL.md'));
  const result = await runPocScript('assemble-stage.mjs', args, { logDir: path.join(runDir, 'logs'), logName: `assemble-${stage}` });
  for (const warning of (result.summary?.warnings as string[] | undefined) ?? []) ctx.warnings.push(`assemble ${stage}: ${warning}`);
  if (previous) await carryPreviousRouteNaming(ctx, stage, previous, response);
}

/** home-type.ts: stage 02's home route gets a page type of its own; later stages carry it forward. */
async function giveHomeItsOwnType(ctx: Context): Promise<void> {
  const specPath = path.join(ctx.shim.runDir, 'stages', POC_STAGE_IDS['02'], 'stage-spec.json');
  if (!isFile(specPath)) return;
  const spec = await readJson<StageSpec>(specPath);
  const changed = ownHomePageType(spec);
  if (changed.length === 0) return;
  await writeJson(specPath, sortKeys(spec));
  ctx.log(`    stage 02: ${changed.join('; ')}`);
}

/** carry-routes.ts: the assembled stage keeps the previous stage's page types, templates and titles (POC #15). */
async function carryPreviousRouteNaming(ctx: Context, stage: string, previous: string, response: string | undefined): Promise<void> {
  const stagesDir = path.join(ctx.shim.runDir, 'stages');
  const specPath = path.join(stagesDir, POC_STAGE_IDS[stage], 'stage-spec.json');
  const previousPath = path.join(stagesDir, POC_STAGE_IDS[previous], 'stage-spec.json');
  if (!isFile(specPath) || !isFile(previousPath)) return;
  const answer = response && isFile(response) ? await readJson<{ stageSpec?: { routes?: RouteProposal[] } }>(response).catch(() => null) : null;
  const proposals = answer?.stageSpec?.routes ?? [];
  const { spec, changed } = carryRouteNaming(await readJson<StageSpec>(specPath), await readJson<StageSpec>(previousPath), proposals);
  if (changed.length === 0) return;
  await writeJson(specPath, sortKeys(spec));
  ctx.log(`    stage ${stage}: ${changed.length} route name(s) carried from stage ${previous}`);
}

async function deltaPhase(ctx: Context, stage: string, previous: string): Promise<void> {
  const runDir = ctx.shim.runDir;
  ctx.log(`  assemble-${stage}`);
  // Rendered after the previous stage is assembled on purpose: stage 06 reuses stage 05's document set, so its prompt
  // has nothing to say until 05 exists (the POC's concurrent pre-render of 03-05 only surfaced errors early).
  const prompt = await renderPrompt(ctx, 'P5', stage);
  const destination = path.join(runDir, 'spec', 'responses', `P5-${stage}.json`);
  const { response, record, session } = await respond(ctx, { phase: 'P5', label: `P5-${stage}`, stage, prompt, kind: 'json', sampleName: `P5-${stage}`, destination });
  ctx.phases.push(record);
  if (ctx.options.preview) return;
  await dropNonTextDocuments(ctx, `P5-${stage}`, response);
  await assemble(ctx, stage, response, previous);
  const stageDir = path.join(runDir, 'stages', POC_STAGE_IDS[stage]);
  const set = await documentSetSize(stageDir);
  if (set.lines > MAX_DOC_LINES && session && ctx.mode === 'session') {
    // The prompt states the budget, but a writer can still overshoot by a few lines (eventsite 05 and 06: 1208 of
    // 1200), and preflight then refuses the stage. One follow-up turn in the same conversation asks it to shorten
    // what it wrote; the stage is assembled again from that answer.
    const overBy = set.lines - MAX_DOC_LINES;
    ctx.log(`    stage ${stage} documents total ${set.lines} lines, ${overBy} over the cap; asking the writer to shorten them`);
    const trimPrompt = path.join(runDir, 'prompts', `P5-${stage}-trim.prompt.md`);
    await writeFile(trimPrompt, [
      `Assembled, this stage's document set (${set.documents.join(', ')}) totals ${set.lines} lines; the cap is ${MAX_DOC_LINES}, so it is ${overBy} over and the stage cannot be built.`,
      `Reply with the complete JSON object again, with the documents you wrote shortened by at least ${overBy + 20} lines in total: cut repetition and restated stage 02 material, never a requirement or an acceptance check.`,
      'Change nothing else. You have no tools; reply with the JSON object only.',
    ].join('\n') + '\n', 'utf8');
    const runSession = ctx.options.runSession ?? invokeIngestSession;
    const trim = await runSession({
      runDir, promptFile: trimPrompt, destination: response, kind: 'json', label: `P5-${stage}-trim`, settings: ctx.settings,
      claude: ctx.options.claude, resumeSessionId: session.sessionId, workingDirectory: ctx.sessionDir,
    });
    ctx.phases.push({ phase: 'P5-trim', label: `P5-${stage}-trim`, stage, status: 'session', sessionId: trim.sessionId, costUsd: trim.stub ? 0 : trim.totalCostUsd, wallClockSeconds: trim.wallClockSeconds, note: `document set ${set.lines} lines, ${overBy} over the cap`, ...(trim.stub ? { stub: true } : {}) });
    await cacheAnswer(ctx, `P5-${stage}`, record.promptSha256!, response, trim);
    await assemble(ctx, stage, response, previous);
  }
}

/**
 * Stage 07 (forms): its delta is written from the forms inventory, not by a model - what to build is exactly what was
 * read off the pages, and a model asked to describe a form adds fields the source never had (POC Invoke-Ingest.ps1).
 */
async function formsPhase(ctx: Context, previous: string): Promise<void> {
  const runDir = ctx.shim.runDir;
  ctx.log(`  assemble-07  (forms: ${ctx.shim.forms.forms} from the ${ctx.shim.forms.source === 'brief' ? "brief's inventory" : 'design reference pages'}, ${ctx.shim.forms.external} external${ctx.shim.forms.briefed ? ', owner brief' : ''})`);
  const response = path.join(runDir, 'spec', 'responses', 'P5-07.json');
  await runPocScript('write-forms-delta.mjs', [
    '--run', runDir, '--previous', path.join(runDir, 'stages', POC_STAGE_IDS[previous], 'stage-spec.json'), '--out', response,
  ], { logDir: path.join(runDir, 'logs'), logName: 'forms-delta' });
  await assemble(ctx, '07', response, previous);
  const dropped = await fitFormsDocuments(path.join(runDir, 'stages', POC_STAGE_IDS['07']));
  if (dropped.length > 0) ctx.log(`    stage 07 documents over the ${MAX_DOC_LINES}-line cap; no longer named: ${dropped.join(', ')}`);
}

/**
 * Stage 07 carries every document of stage 06 and adds forms.md, and has no writer to shorten them (stages 03-06 get a
 * "shorten it" turn). A set over the cap stops naming the largest carried documents until it fits: what they describe
 * was built by the stages before, which the invariants hold; forms.md is always named. The files stay in content_model/.
 */
export async function fitFormsDocuments(stageDir: string, keep: readonly string[] = ['forms.md']): Promise<string[]> {
  const file = path.join(stageDir, 'stage-spec.json');
  const spec = await readJson<StageSpec>(file);
  const sizes = new Map<string, number>();
  for (const document of spec.contentModelDocs ?? []) {
    const full = path.join(stageDir, 'build_resources', 'content_model', document);
    sizes.set(document, isFile(full) ? (await readFile(full, 'utf8')).split(/\r?\n/).length : 0);
  }
  let total = [...sizes.values()].reduce((sum, lines) => sum + lines, 0);
  const dropped: string[] = [];
  for (const [document, lines] of [...sizes].filter(([d]) => !keep.includes(d)).sort((a, b) => b[1] - a[1])) {
    if (total <= MAX_DOC_LINES) break;
    dropped.push(document);
    total -= lines;
  }
  if (dropped.length === 0) return dropped;
  spec.contentModelDocs = (spec.contentModelDocs ?? []).filter((d) => !dropped.includes(d));
  spec.notes = [...((spec.notes as string[] | undefined) ?? []), `Built by earlier stages and left out of this stage's document set to fit the ${MAX_DOC_LINES}-line judge budget: ${dropped.join(', ')} (still in content_model/).`];
  await writeJson(file, sortKeys(spec));
  return dropped;
}

/**
 * Stage 08 (migration): every live page of an ingested site outside the slice, from the ingest's records
 * (src/compile/migration.ts). Written from stage 07, after it; no model is asked which pages exist.
 */
async function migrationPhase(ctx: Context): Promise<void> {
  const scope = migrationScope(ctx.brief);
  ctx.log(`  assemble-08  (migration: ${scope.decision}, ${scope.decidedBy})`);
  const stagesDir = path.join(ctx.shim.runDir, 'stages');
  const result = await writeMigrationStage({
    previousStageDir: path.join(stagesDir, POC_STAGE_IDS['07']), stageDir: path.join(stagesDir, MIGRATION_STAGE_ID), scope, log: ctx.log,
  });
  if (!result.enabled) {
    ctx.log(`    stage 08 disabled: ${result.reason}`);
    return;
  }
  const dropped = await fitFormsDocuments(path.join(stagesDir, MIGRATION_STAGE_ID), ['migration.md']);
  if (dropped.length > 0) ctx.log(`    stage 08 documents over the ${MAX_DOC_LINES}-line cap; no longer named: ${dropped.join(', ')}`);
}

async function designGateStages(): Promise<Set<string>> {
  const packs = await loadPackSet();
  return new Set(packs.stages.filter((s) => (s.gates?.order ?? []).includes('design')).map((s) => s.stageId));
}

interface CheckReport { passed: boolean; counts: { blockers: number; minors: number }; summary: string; checks: { id: string; findings: { severity: string; requirement: string; evidence: string }[] }[] }

async function checkStage(ctx: Context, stageId: string, failures: string[]): Promise<CompiledStage> {
  const stageDir = path.join(ctx.shim.runDir, 'stages', stageId);
  const logDir = path.join(ctx.shim.runDir, 'logs');
  const spec = await readJson<StageSpec>(path.join(stageDir, 'stage-spec.json'));
  const { version, errors } = validateStageSpec(spec);
  const result = await runPocScript('check-build-resources.mjs', [
    '--stage', stageDir, '--out', path.join(stageDir, 'CHECKS.json'), '--schema', STAGE_SPEC_SCHEMAS[version ?? 1], '--quiet',
  ], { logDir, logName: `check-${stageId}`, allowExitCodes: [0, 1, 2] });
  const report = await readJson<CheckReport>(path.join(stageDir, 'CHECKS.json'));
  const enabled = spec.enabled !== false;
  // The pinned check counts any exemplar string as copied, even one the customer's own inputs carry (a site set in
  // Manrope names Manrope): those findings are not blocking here.
  const own = await evidenceNeedles(path.join(stageDir, 'build_resources'), { brand: spec.brand, prefix: spec.prefix });
  const copied = (check: CheckReport['checks'][number], f: CheckReport['checks'][number]['findings'][number]) =>
    check.id !== 'contamination' || !own.has(/contains "([^"]+)"/.exec(f.evidence)?.[1] ?? '');
  if (own.size > 0) ctx.warnings.push(`${stageId}: exemplar string(s) ${[...own].join(', ')} are the customer's own (in its design or copy), not counted as contamination`);
  // A disabled stage is not built: only its schema has to hold (as kfb ready judges compiled stages).
  const blocking = report.checks.flatMap((check) => check.findings.filter((f) => f.severity === 'blocker' && copied(check, f) && (enabled || check.id === 'schema' || check.id === 'runnable')).map((f) => `[${check.id}] ${f.requirement}: ${f.evidence}`));
  if (result.exitCode === 2) blocking.push(`check-build-resources could not run: ${report.summary}`);
  for (const error of errors) blocking.push(`[schema/ajv] ${error}`);
  for (const line of blocking) failures.push(`${stageId}: ${line}`);

  const advisory: CompiledStage['advisory'] = {};
  const contentModel = path.join(stageDir, 'build_resources', 'content_model');
  const literals = await runPocScript('check-spec-literals.mjs', ['--docs', contentModel, '--spec', path.join(stageDir, 'stage-spec.json'), '--out', path.join(stageDir, 'CHECKS.literals.json')], { logDir, logName: `literals-${stageId}`, allowExitCodes: [0, 1, 2] });
  advisory.literals = String(literals.summary?.summary ?? `exit ${literals.exitCode}`);
  const document = path.join(contentModel, 'presentation-and-governance.md');
  const acceptance = await runPocScript('check-acceptance.mjs', ['--spec', path.join(stageDir, 'stage-spec.json'), ...(isFile(document) ? ['--document', document] : []), '--out', path.join(stageDir, 'CHECKS.acceptance.json')], { logDir, logName: `acceptance-${stageId}`, allowExitCodes: [0, 1, 2] });
  advisory.acceptance = String(acceptance.summary?.summary ?? `exit ${acceptance.exitCode}`);
  if (enabled && literals.exitCode !== 0) ctx.warnings.push(`${stageId}: check-spec-literals (advisory): ${advisory.literals}`);
  if (enabled && acceptance.exitCode !== 0) ctx.warnings.push(`${stageId}: check-acceptance (advisory): ${advisory.acceptance}`);

  const set = await documentSetSize(stageDir);
  return {
    stageId, schemaVersion: version, enabled, ...(spec.disabledReason ? { disabledReason: spec.disabledReason } : {}),
    routes: (spec.routes ?? []).length, designFiles: (spec.designFiles ?? []).length, acceptance: (spec.acceptance ?? []).length,
    documents: set.documents.length, documentLines: set.lines,
    checks: { passed: blocking.length === 0, blockers: report.counts.blockers, minors: report.counts.minors, summary: report.summary, gating: true },
    advisory,
  };
}

/**
 * Compiles a decomposed brief. Writes compiled/stages, compiled/agent-resources and compiled/COMPILED.json (unless
 * preview) and returns the record; throws CompileFailed when a phase fails, after writing what it has when the checks
 * are what failed.
 */
export async function compileDecomposed(brief: LoadedBrief, briefHash: string, options: DecomposedCompileOptions = {}): Promise<CompiledRecord> {
  const log = options.log ?? (() => {});
  const compiledDir = briefPath(brief.dir, BRIEF_PATHS.compiled);
  const mode: ResponseMode = options.dryRun || options.responsesDir ? 'samples' : 'session';
  const scratch = options.preview ? await mkdtemp(path.join(tmpdir(), 'kfb-compile-preview-')) : undefined;
  const runDir = scratch ? path.join(scratch, 'shim-run') : path.join(compiledDir, 'shim-run');
  const settings = options.settings ?? SESSION_DEFAULTS;
  const sessionDir = path.join(tmpdir(), 'kfb-compile-sessions', `${brief.manifest.project.slug || 'brief'}-${sha256(path.resolve(brief.dir)).slice(0, 8)}`);
  try {
    log(`Compiling ${brief.dir} (${mode === 'samples' ? 'dry run: sample responses' : 'sessions'})`);
    log('  shim');
    const shim = await writeShim(brief, runDir);
    const ctx: Context = {
      brief, shim, compiledDir, cacheDir: path.join(compiledDir, 'cache'), mode,
      sampleDirs: [...(options.responsesDir ? [path.resolve(options.responsesDir)] : []), POC_SAMPLES],
      options, settings, phases: [], warnings: [...shim.warnings], sessionDir, log,
    };
    log('  fragments');
    const fragments = await renderFragments(shim);
    if (fragments.addedContainers.length > 0) ctx.warnings.push(`container route(s) added for a parent the brief does not list: ${fragments.addedContainers.join(', ')}`);

    await conventionsPhase(ctx);

    log('  spec');
    const p4Prompt = await renderPrompt(ctx, 'P4');
    const p4 = await respond(ctx, { phase: 'P4', label: 'P4', prompt: p4Prompt, kind: 'json', sampleName: 'P4-spec-writer', destination: path.join(runDir, 'spec', 'responses', 'P4-spec-writer.json') });
    ctx.phases.push(p4.record);

    const sections = await sectionHashes(brief.dir);
    if (options.preview) {
      return finish(ctx, { briefHash, sections, stages: [], designSeverities: [], failures: [], ok: true, write: false });
    }

    log('  assemble-02');
    await assemble(ctx, '02', p4.response);
    await giveHomeItsOwnType(ctx);
    let previous = '02';
    for (const stage of ['03', '04', '05', '06']) {
      await deltaPhase(ctx, stage, previous);
      previous = stage;
    }
    await formsPhase(ctx, previous);
    await migrationPhase(ctx);

    log('  design severities');
    const designStages = await designGateStages();
    const generated = generatedArchetypes(brief.archetypes);
    const designSeverities: DesignSeverityChange[] = [];
    for (const stageId of [...Object.values(POC_STAGE_IDS), MIGRATION_STAGE_ID]) {
      const file = path.join(runDir, 'stages', stageId, 'stage-spec.json');
      if (!isFile(file)) continue;
      const spec = await readJson<StageSpec>(file);
      let changed = false;
      // A brief with no source URL (Figma, a codebase) compiles to stage-spec v2, where sourceUrl is optional; so does
      // one whose routes use an archetype outside v1's enum (an ingested site's template names, an agent's own ids).
      const ownArchetypes = (spec.routes ?? []).some((r: { archetype?: string }) => typeof r.archetype === 'string' && !(CORE_ARCHETYPES as readonly string[]).includes(r.archetype));
      if ((!shim.hasSourceUrl || ownArchetypes) && spec.schemaVersion === 1) {
        spec.schemaVersion = 2;
        changed = true;
      }
      if (repairDesignFiles(spec, path.join(runDir, 'stages', stageId, 'build_resources', 'html_design'), brief, stageId, ctx.warnings)) changed = true;
      if (spec.enabled !== false && stageId === POC_STAGE_IDS['02']) {
        const added = injectAdminAcceptance(spec);
        if (added.length > 0) changed = true;
      }
      if (spec.enabled !== false && designStages.has(stageId)) {
        designSeverities.push(...injectDesignAcceptance(spec, generated, ctx.warnings));
        changed = true;
      }
      if (changed) await writeJson(file, sortKeys(spec));
    }

    log('  check');
    const failures: string[] = [];
    const stages: CompiledStage[] = [];
    for (const stageId of [...Object.values(POC_STAGE_IDS), MIGRATION_STAGE_ID]) {
      if (!isFile(path.join(runDir, 'stages', stageId, 'stage-spec.json'))) continue;
      const stage = await checkStage(ctx, stageId, failures);
      stages.push(stage);
      log(`    ${stageId}: ${stage.checks.summary}${stage.enabled ? '' : ' (disabled)'}`);
    }
    return finish(ctx, { briefHash, sections, stages, designSeverities, failures, ok: failures.length === 0, write: true });
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
    // A dry run's sessions ran on the stub, whose working-directory log is not evidence anyone needs (its record and
    // stream are in shim-run/sessions); a real session's folder is kept, as the POC kept xbyk-ingest-sessions.
    if (mode === 'samples') await rm(sessionDir, { recursive: true, force: true });
  }
}

/**
 * A delta answer's documents must all be Markdown text. A model sometimes adds a stray entry (seen:
 * "_placeholder_ignore": null), which the pinned assemble script cannot read; such entries are dropped with a
 * warning before it runs.
 */
async function dropNonTextDocuments(ctx: Context, label: string, response: string | undefined): Promise<void> {
  if (!response || !isFile(response) || !response.endsWith('.json')) return;
  const answer = await readJson<{ documents?: Record<string, unknown> }>(response).catch(() => null);
  if (!answer?.documents || typeof answer.documents !== 'object') return;
  const dropped = Object.entries(answer.documents).filter(([, value]) => typeof value !== 'string').map(([name]) => name);
  if (dropped.length === 0) return;
  for (const name of dropped) delete answer.documents[name];
  await writeJson(response, answer);
  ctx.warnings.push(`${label}: the answer's document(s) ${dropped.join(', ')} held no text and were left out`);
}

/**
 * The spec writer names the stage's design representatives (designFiles) in its answer, and can get a path wrong (a
 * doubled html_design/ prefix) or name a page that does not exist. Each entry must be a file under the stage's
 * build_resources/html_design/: a wrong path is replaced by the brief's own reference for that archetype
 * (design/archetypes.json), and an entry with none is dropped. Returns whether the spec changed.
 */
export function repairDesignFiles(spec: StageSpec, htmlDesignDir: string, brief: LoadedBrief, stageId: string, warnings: string[]): boolean {
  const entries = spec.designFiles ?? [];
  if (entries.length === 0) return false;
  const exists = (file: string) => isFile(path.join(htmlDesignDir, ...file.split('/')));
  const references = new Map((brief.archetypes?.archetypes ?? []).filter((a) => a.reference).map((a) => [a.id, designFileOf(a.reference!)]));
  let changed = false;
  const kept: StageSpec['designFiles'] = [];
  for (const entry of entries) {
    if (exists(entry.file)) {
      kept.push(entry);
      continue;
    }
    changed = true;
    const replacement = references.get(entry.archetype);
    if (replacement && exists(replacement)) {
      warnings.push(`${stageId}: designFiles named ${entry.file} for archetype "${entry.archetype}", which does not exist; ${replacement} (the brief's reference) is used instead`);
      if (!kept.some((k) => k.archetype === entry.archetype && k.file === replacement)) kept.push({ ...entry, file: replacement });
    } else {
      warnings.push(`${stageId}: designFiles named ${entry.file} for archetype "${entry.archetype}", which does not exist and the brief has no reference for; the entry is dropped`);
    }
  }
  if (changed) spec.designFiles = kept;
  return changed;
}

async function finish(ctx: Context, input: {
  briefHash: string; sections: Record<string, string>; stages: CompiledStage[]; designSeverities: DesignSeverityChange[]; failures: string[]; ok: boolean; write: boolean;
}): Promise<CompiledRecord> {
  const record: CompiledRecord = {
    schemaVersion: 1,
    mode: 'compiled',
    ok: input.ok,
    briefHash: input.briefHash,
    compiledAt: new Date().toISOString(),
    dryRun: ctx.mode === 'samples',
    responses: ctx.mode,
    ...(ctx.options.responsesDir ? { responsesDir: path.resolve(ctx.options.responsesDir) } : {}),
    sessionSettings: ctx.settings,
    sectionHashes: input.sections,
    phases: ctx.phases,
    totalCostUsd: Math.round(ctx.phases.reduce((sum, p) => sum + p.costUsd, 0) * 10000) / 10000,
    stages: input.stages,
    forms: ctx.shim.forms,
    designSeverities: input.designSeverities,
    warnings: ctx.warnings,
    failures: input.failures,
    poc: { scripts: 'compile/poc', commit: POC_COMMIT },
  };
  if (!input.write) return record;
  const stagesOut = briefPath(ctx.brief.dir, BRIEF_PATHS.compiledStages);
  const resourcesOut = briefPath(ctx.brief.dir, `${BRIEF_PATHS.compiled}/agent-resources`);
  await rm(stagesOut, { recursive: true, force: true });
  await rm(resourcesOut, { recursive: true, force: true });
  for (const stage of input.stages) await cp(path.join(ctx.shim.runDir, 'stages', stage.stageId), path.join(stagesOut, stage.stageId), { recursive: true });
  const skill = path.join(ctx.shim.runDir, 'agent-resources', 'design-conventions');
  if (isDirectory(skill)) await cp(skill, path.join(resourcesOut, 'design-conventions'), { recursive: true });
  await writeJson(briefPath(ctx.brief.dir, BRIEF_PATHS.compiledRecord), record);
  if (!input.ok) throw new CompileFailed(`the compiled stages fail their checks (details in each stage's CHECKS.json):\n  ${input.failures.slice(0, 20).join('\n  ')}`);
  return record;
}
