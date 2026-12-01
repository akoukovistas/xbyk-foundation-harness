// kfb model: the P2 content-model step, moved from the POC's ingest into prepare (plan section 2). Port of
// ingest/Invoke-ContentModel.ps1 (Kentico/xbyk-foundation-poc @ 2e335ae), driving the POC's own prompts, references,
// selector-limit script and vendored validator/renderer, carried verbatim into compile/poc/ (provenance.json):
//
//   shim         the brief as the POC run folder its scripts read (src/compile/shim.ts, as kfb compile writes it), in
//                compiled/model-run/, plus what P2 reads that compile does not: one discovery/pages/<id>/content.md
//                per page (PAGE_EXEMPLARS) and ingest/SOURCE-MODEL.json (SOURCE_MODEL: the model drafts and documents
//                the sources brought, e.g. a Markdown model's content-model.draft.json and content-model/docs/*.md)
//   loop         per pass: P2-modeler (render-prompt.mjs, a tool-less session), then P2-verifier; it stops when the
//                verifier asks for no revision, or at --max-verifier-pass (default 2), as the POC did
//   repair       a model that fails the validator on selector limits alone gets one more turn in the last modeler
//                session (the POC's Invoke-SelectorLimitRepair, same prompt), applied by apply-selector-limits.mjs
//   gate         VALIDATION.json (the vendored validator), MODEL-GATE.json (structure, at least one type, every
//                repeating family mentioned), CONTENT-MODEL-OVERVIEW.html (the vendored renderer)
//
// Fixed against the POC (parity/KNOWN-POC-DIFFERENCES.md D-22, POC issue #3): every modeler answer is normalised
// (codeName copied into a missing name; an item with neither is rejected) and checked against the schema and the
// validator rules (structure.ts) right away; the findings go to the next modeler pass beside the verifier's review,
// and the loop only converges when the verifier is satisfied and nothing beyond selector limits remains.
//
// Sessions use the POC's settings (src/compile/session.ts: opus, effort high, 100 USD cap per session, no tools, no
// MCP). Real answers are cached in compiled/cache/ by the sha256 of the rendered prompt, so a rerun on an unchanged
// brief pays nothing. A dry run reads the POC's checked-in sample answers (which describe the POC's fixture site, not
// this brief) after a stub session, and writes nothing into the brief: only compiled/model-run/.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ClaudeCommandOptions } from '../../claude/runner.ts';
import { findSample } from '../../compile/compile.ts';
import { POC_SAMPLES, runPocScript } from '../../compile/poc.ts';
import { invokeIngestSession, SESSION_DEFAULTS, type IngestSessionOptions, type SessionRecord, type SessionSettings } from '../../compile/session.ts';
import { writeShim, type ShimResult } from '../../compile/shim.ts';
import {
  BRIEF_PATHS, BriefError, briefPath, hashFile, isFile, listFilesRecursive, loadBrief, readJson, writeJson, type LoadedBrief,
} from '../load.ts';
import type { BriefManifest, Prov, SourcesFile } from '../types.ts';
import type { ModelRuleFinding } from '../readiness/model-rules.ts';
import {
  checkModelStructure, normaliseModel, SELECTOR_RULES, unmappedFamilies,
  type SiteMapFamily, type StructureReport,
} from './structure.ts';

/** The brief does not accept the step as asked (exit code 1). */
export class ModelRefused extends Error {}

/** A session or a POC script failed; nothing usable was produced (exit code 2). */
export class ModelFailed extends Error {}

export const MODEL_RUN_DIR = 'compiled/model-run';
export const MODEL_FILES = {
  validation: 'content-model/VALIDATION.json',
  gate: 'content-model/MODEL-GATE.json',
  overview: 'content-model/OVERVIEW.html',
} as const;
/** The `_prov.source` of a model kfb model wrote. */
export const MODEL_PROV_SOURCE = 'kfb-model';

export interface ModelOptions {
  /** Run the verifier (and the deterministic checks) on the model the brief already has; no modeler. */
  verifyOnly?: boolean;
  /** Sample answers after a stub session; writes nothing into the brief. */
  dryRun?: boolean;
  /** Propose a new model even though the brief has one that kfb model did not write. */
  replace?: boolean;
  /** Ignore cached answers (a rerun on an unchanged brief otherwise reuses them). */
  fresh?: boolean;
  /** 1-5, default 2 (Invoke-ContentModel.ps1 -MaxVerifierPass). */
  maxVerifierPass?: number;
  /** Advisory ceiling on content types, default 18 (-MaxContentType). */
  maxContentTypes?: number;
  claude?: ClaudeCommandOptions;
  settings?: SessionSettings;
  /** Replaces invokeIngestSession (tests). */
  runSession?: (options: IngestSessionOptions) => Promise<SessionRecord>;
  log?: (line: string) => void;
}

export type ModelRole = 'modeler' | 'verifier' | 'limits';

export interface ModelPhase {
  label: string;
  role: ModelRole;
  pass: number;
  status: 'session' | 'cached' | 'sample';
  promptSha256: string;
  promptKb: number;
  /** Relative to the run folder (compiled/model-run), or the sample's absolute path. */
  response: string;
  sessionId: string | null;
  costUsd: number;
  stub: boolean;
  retried?: boolean;
  continued?: boolean;
}

export interface VerifierSummary {
  pass: number;
  needsRevision: boolean;
  findings: number;
  /** Findings of severity blocker or major. */
  blocking: number;
  verdict: string | null;
}

export interface SelectorRepair {
  fields: number;
  applied: number;
  remaining: number;
  unmatched: number;
}

export interface ModelGate {
  schemaVersion: 1;
  kind: 'content-model-gate';
  checkedAt: string;
  passes: number;
  converged: boolean;
  structurallyValid: boolean;
  contentTypes: number;
  maxContentType: number;
  unmappedFamilies: string[];
  passed: boolean;
  // Beyond the POC's fields:
  mode: 'model' | 'verify-only';
  dryRun: boolean;
  /** sha256 (CRLF as LF) of the model the gate judged; readiness R-04 only trusts a gate for this exact model. */
  modelSha256: string;
  findings: ModelRuleFinding[];
}

/** What kfb model returns, and (with exitCode and error) what `kfb model --json` prints. */
export interface ModelResult {
  schemaVersion: 1;
  kind: 'kfb-model';
  brief: string;
  mode: 'model' | 'verify-only';
  dryRun: boolean;
  /** Whether the brief was changed (never in a dry run). */
  written: boolean;
  passed: boolean;
  converged: boolean;
  passes: number;
  maxVerifierPass: number;
  structurallyValid: boolean;
  contentTypes: number;
  maxContentTypes: number;
  unmappedFamilies: string[];
  /** Paths normalised from codeName to name in the model that was kept. */
  normalised: string[];
  /** The kept model's remaining structural findings (schema, rejected items, validator rules). */
  findings: ModelRuleFinding[];
  verifier: VerifierSummary | null;
  selectorRepair: SelectorRepair | null;
  phases: ModelPhase[];
  totalCostUsd: number;
  /** Brief-relative paths written (null in a dry run or when not written). */
  files: { model: string | null; validation: string | null; gate: string | null; overview: string | null };
  runDir: string;
  warnings: string[];
}

interface Context {
  brief: LoadedBrief;
  shim: ShimResult;
  runDir: string;
  responsesDir: string;
  artifactsDir: string;
  cacheDir: string;
  sessionDir: string;
  options: ModelOptions;
  settings: SessionSettings;
  phases: ModelPhase[];
  warnings: string[];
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
}

const sha256 = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const two = (n: number) => String(n).padStart(2, '0');
const rel = (from: string, to: string) => path.relative(from, to).split(path.sep).join('/');

// --------------------------------------------------------------------------------------------- evidence ---

/** An import's notes go into the modeler's prompt whole up to this many characters; the rest stays in the file. */
const NOTES_LIMIT = 40_000;

/**
 * How the pinned renderer picks PAGE_EXEMPLARS (compile/poc/scripts/render-prompt.mjs readExemplars): the first selected
 * page of each family, at most ten, each cut at 6000 characters. Mirrored here so what it leaves out can be passed on.
 */
export const EXEMPLAR_PAGES = 10;
export const EXEMPLAR_CHARS = 6000;
/** The copy the exemplars leave out goes into the model evidence whole, up to this many characters in all. */
export const PAGE_COPY_LIMIT = 150_000;

interface SiteMapPage { pageId: string; locale: string; routeKeyCandidate: string; path?: string; family?: string; selected?: boolean }
/** One page's copy; ile is its name in the compiled content_source. */
export interface PageCopy { pageId: string; path: string; file: string; characters: number; text: string }

/** The pages readExemplars shows, in its order. */
export function exemplarPages<T extends { family?: string; selected?: boolean }>(pages: T[]): T[] {
  const families = new Map<string | undefined, T>();
  for (const page of pages.filter((entry) => entry.selected)) if (!families.has(page.family)) families.set(page.family, page);
  return [...families.values()].slice(0, EXEMPLAR_PAGES);
}

/**
 * discovery/pages/<pageId>/content.md for every page of the shim's SITE-MAP that has copy (PAGE_EXEMPLARS). The
 * renderer shows one page per family, cut at 6000 characters, so a modeler and a verifier that saw only that once
 * concluded an FAQ and the end of the articles were never captured. Now an exemplar longer than the cut says so in its
 * first line, the first exemplar lists the pages whose copy is in the brief but not shown, and `omitted` returns that
 * copy for the model evidence (writeSourceModelEvidence).
 */
async function writePageEvidence(ctx: Context): Promise<{ written: number; omitted: PageCopy[] }> {
  const siteMap = await readJson<{ pages: SiteMapPage[] }>(path.join(ctx.runDir, 'discovery', 'SITE-MAP.json'));
  const contentDir = path.join(ctx.runDir, 'out', 'build_resources', 'content_source');
  const copies = new Map<string, PageCopy>();
  for (const page of siteMap.pages) {
    const name = ctx.shim.contentFiles.get(`${page.routeKeyCandidate}\u0000${page.locale}`);
    if (!name) continue;
    const file = path.join(contentDir, ...name.split('/'));
    if (!isFile(file)) continue;
    const text = await readFile(file, 'utf8');
    copies.set(page.pageId, { pageId: page.pageId, path: page.path ?? page.routeKeyCandidate, file: name, characters: text.length, text });
  }
  const shown = exemplarPages(siteMap.pages).filter((page) => copies.has(page.pageId));
  const omitted = [...copies.values()].filter((copy) => {
    const exemplar = shown.some((page) => page.pageId === copy.pageId);
    return !exemplar || copy.characters > EXEMPLAR_CHARS;
  });
  for (const copy of copies.values()) {
    const notes: string[] = [];
    if (copy.characters > EXEMPLAR_CHARS) notes.push(`> Copy note: this page's copy is ${copy.characters} characters and complete in the brief; only its first ${EXEMPLAR_CHARS} are shown here.`);
    if (copy.pageId === shown[0]?.pageId && omitted.length > 0) {
      notes.push(`> Copy note: one page per family is shown here. Every captured page has its full copy in the brief; not shown in full here: ${omitted.map((o) => `${o.path} (${o.characters} characters)`).join(', ')}. Do not treat their copy as missing.`);
    }
    const target = path.join(ctx.runDir, 'discovery', 'pages', copy.pageId, 'content.md');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, notes.length > 0 ? `${notes.join('\n>\n')}\n\n${copy.text}` : copy.text, 'utf8');
  }
  return { written: copies.size, omitted };
}

/**
 * ingest/SOURCE-MODEL.json (SOURCE_MODEL, "adapter evidence, authoritative when present"): the model drafts the
 * sources left for this step (followUps refs ending .json, e.g. sources/ingest/content-model.draft.json) and the
 * model documents (content-model/docs/*.md and .md refs), the notes a staged import kept (sources/<id>/PROVENANCE.md)
 * and the menus. Not written when the brief carries none of these.
 */
async function writeSourceModelEvidence(ctx: Context, omitted: PageCopy[] = []): Promise<string[]> {
  const dir = ctx.brief.dir;
  const drafts: { file: string; source: string; reason: string; data: unknown }[] = [];
  const documents = new Map<string, string>();
  for (const source of ctx.brief.sources?.sources ?? []) {
    for (const followUp of source.followUps ?? []) {
      if (followUp.step !== 'model') continue;
      for (const ref of followUp.refs ?? []) {
        const file = briefPath(dir, ref);
        if (!isFile(file)) continue;
        if (ref.endsWith('.json')) {
          try {
            drafts.push({ file: ref, source: source.id, reason: followUp.reason, data: await readJson(file) });
          } catch {
            ctx.warnings.push(`model evidence ${ref} is not readable JSON and was left out`);
          }
        } else if (/\.(md|markdown|txt)$/i.test(ref)) {
          documents.set(ref, await readFile(file, 'utf8'));
        }
      }
    }
  }
  for (const relative of await listFilesRecursive(briefPath(dir, BRIEF_PATHS.modelDocs))) {
    if (!relative.endsWith('.md')) continue;
    const ref = `${BRIEF_PATHS.modelDocs}/${relative}`;
    if (!documents.has(ref)) documents.set(ref, await readFile(briefPath(dir, ref), 'utf8'));
  }
  const notes = new Map<string, string>();
  for (const source of ctx.brief.sources?.sources ?? []) {
    if (source.kind !== 'staged') continue;
    const ref = `sources/${source.id}/PROVENANCE.md`;
    if (!isFile(briefPath(dir, ref))) continue;
    const text = await readFile(briefPath(dir, ref), 'utf8');
    notes.set(ref, text.length > NOTES_LIMIT ? `${text.slice(0, NOTES_LIMIT)}\n\n[... cut at ${NOTES_LIMIT} characters; the rest is in ${ref}]` : text);
  }
  const menus = (ctx.brief.navigation?.menus ?? []).map(({ _prov, ...menu }) => menu);
  const pageCopy = pageCopyEvidence(omitted);
  if (drafts.length === 0 && documents.size === 0 && notes.size === 0 && menus.length === 0 && pageCopy.length === 0) return [];
  await writeJson(path.join(ctx.runDir, 'ingest', 'SOURCE-MODEL.json'), {
    schemaVersion: 1,
    kind: 'foundation-brief-model-evidence',
    note: 'The content model the owner already has, as the foundation brief\'s sources brought it. A draft is a deterministic mapping that failed the checks listed in its reason: keep what it gets right, fix what the reason names. A document is the owner\'s written model. An import note is what the agent that read the source recorded about it: what editors manage there (types, fields, front matter, taxonomies, items shown inside other pages); evidence, not a model. The menus are the site\'s navigation.',
    drafts,
    documents: [...documents].map(([file, text]) => ({ file, text })),
    ...(notes.size > 0 ? { importNotes: [...notes].map(([file, text]) => ({ file, text })) } : {}),
    ...(menus.length > 0 ? { menus } : {}),
    ...(pageCopy.length > 0 ? {
      pageCopyNote: 'The full copy of the captured pages the representative page content above leaves out or cuts short. It is complete: model what it holds.',
      pageCopy,
    } : {}),
  });
  return [...drafts.map((d) => d.file), ...documents.keys(), ...notes.keys(), ...(menus.length > 0 ? [BRIEF_PATHS.navigation] : []), ...(pageCopy.length > 0 ? [`${pageCopy.length} page(s) of copy the exemplars leave out`] : [])];
}

/** The omitted pages' copy, whole, up to PAGE_COPY_LIMIT characters in all; a page beyond it is listed without text. */
export function pageCopyEvidence(omitted: PageCopy[], limit = PAGE_COPY_LIMIT): { path: string; characters: number; text?: string; note?: string }[] {
  let left = limit;
  return omitted.map((copy) => {
    if (copy.characters > left) return { path: copy.path, characters: copy.characters, note: `left out: the page copy budget of ${limit} characters is spent` };
    left -= copy.characters;
    return { path: copy.path, characters: copy.characters, text: copy.text };
  });
}

// -------------------------------------------------------------------------------------------- sessions ---

async function renderPrompt(ctx: Context, phase: 'P2-modeler' | 'P2-verifier', out: string): Promise<{ file: string; text: string; kb: number }> {
  await runPocScript('render-prompt.mjs', ['--run', ctx.runDir, '--phase', phase, '--out', out], { logDir: path.join(ctx.runDir, 'logs'), logName: `render-prompt-${path.basename(out, '.prompt.md')}` });
  const text = await readFile(out, 'utf8');
  return { file: out, text, kb: Math.round(Buffer.byteLength(text, 'utf8') / 102.4) / 10 };
}

/** The answer to one rendered prompt: a sample (dry run), the cache, or a session. Writes it to `destination`. */
async function respond(ctx: Context, input: {
  label: string; role: ModelRole; pass: number; prompt: { file: string; text: string; kb: number }; destination: string;
  sampleName?: string; resumeSessionId?: string;
}): Promise<ModelPhase> {
  const promptSha256 = sha256(input.prompt.text);
  const base = { label: input.label, role: input.role, pass: input.pass, promptSha256, promptKb: input.prompt.kb };
  const runSession = ctx.options.runSession ?? invokeIngestSession;
  await mkdir(path.dirname(input.destination), { recursive: true });

  if (ctx.options.dryRun) {
    const sample = input.sampleName ? findSample(input.sampleName, [POC_SAMPLES]) : undefined;
    if (!sample) throw new ModelFailed(`no sample answer for ${input.label} in ${POC_SAMPLES}`);
    // The POC read the sample without a session; the stub stands in for the CLI so the arguments, the evidence and the
    // record of a real session are exercised for $0.
    const stub = await runSession({
      runDir: ctx.runDir, promptFile: input.prompt.file, destination: input.destination, kind: 'json', label: input.label,
      settings: ctx.settings, claude: { ...ctx.options.claude, dryRun: true }, recordOnly: true, workingDirectory: ctx.sessionDir,
    });
    await cp(sample, input.destination);
    ctx.log(`    ${input.label}: sample ${path.basename(sample)}`);
    return { ...base, status: 'sample', response: sample, sessionId: stub.sessionId, costUsd: 0, stub: true };
  }

  const cacheFile = path.join(ctx.cacheDir, `${input.label}.json`);
  const cached = !ctx.options.fresh && isFile(cacheFile) ? await readJson<CacheEntry>(cacheFile).catch(() => undefined) : undefined;
  const cachedResponse = cached ? path.join(ctx.cacheDir, ...cached.response.split('/')) : undefined;
  if (cached && cachedResponse && cached.promptSha256 === promptSha256 && cached.model === ctx.settings.model && cached.effort === ctx.settings.effort && isFile(cachedResponse)) {
    await cp(cachedResponse, input.destination);
    ctx.log(`    ${input.label}: unchanged input, answer reused from compiled/cache`);
    return { ...base, status: 'cached', response: rel(ctx.runDir, input.destination), sessionId: cached.sessionId, costUsd: 0, stub: false };
  }

  ctx.log(`    ${input.label}: session (${ctx.settings.model}/${ctx.settings.effort}, cap ${ctx.settings.maxBudgetUsd} USD)`);
  const session = await runSession({
    runDir: ctx.runDir, promptFile: input.prompt.file, destination: input.destination, kind: 'json', label: input.label,
    settings: ctx.settings, claude: ctx.options.claude, workingDirectory: ctx.sessionDir,
    ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
  });
  if (!session.stub) {
    const responseName = `responses/${input.label}.json`;
    await mkdir(path.join(ctx.cacheDir, 'responses'), { recursive: true });
    await cp(input.destination, path.join(ctx.cacheDir, 'responses', `${input.label}.json`));
    const entry: CacheEntry = {
      label: input.label, promptSha256, model: ctx.settings.model, effort: ctx.settings.effort, response: responseName,
      sessionId: session.sessionId, costUsd: session.totalCostUsd, cachedAt: new Date().toISOString(),
    };
    await writeJson(cacheFile, entry);
  }
  return {
    ...base, status: 'session', response: rel(ctx.runDir, input.destination), sessionId: session.sessionId,
    costUsd: session.stub ? 0 : session.totalCostUsd, stub: session.stub,
    ...(session.retried ? { retried: true } : {}), ...(session.continued ? { continued: true } : {}),
  };
}

// ----------------------------------------------------------------------------------------- deterministic ---

/** Reads a modeler answer, normalises it in place (the file is rewritten when anything changed), checks it. */
async function normaliseAndCheck(file: string): Promise<{ model: unknown; report: StructureReport }> {
  let model: unknown;
  try {
    model = await readJson<unknown>(file);
  } catch (error) {
    throw new ModelFailed(`${file} is not readable JSON: ${(error as Error).message}`);
  }
  const normalised = normaliseModel(model);
  if (normalised.renamed.length > 0) await writeJson(file, model);
  return { model, report: checkModelStructure(model, normalised) };
}

interface Validation {
  valid: boolean;
  findings: ModelRuleFinding[];
}

/** Test-ModelStructure: the vendored validator writes VALIDATION.json; the ported rules and the schema are added. */
async function validateArtifact(ctx: Context, artifact: string, renamed: string[]): Promise<Validation> {
  const result = await runPocScript('vendor/content-model/validate-content-model.mjs', [artifact], {
    logDir: path.join(ctx.runDir, 'logs'), logName: 'validate-content-model', allowExitCodes: [0, 1],
  });
  await writeFile(path.join(ctx.artifactsDir, 'VALIDATION.json'), `${result.stdout.trim()}\n`, 'utf8');
  let vendored: ModelRuleFinding[] = [];
  try {
    vendored = (JSON.parse(result.stdout) as { findings?: ModelRuleFinding[] }).findings ?? [];
  } catch {
    vendored = [{ ruleId: 'validator', severity: 'error', path: '/', message: `the vendored validator printed no JSON (exit ${result.exitCode})` }];
  }
  const model = await readJson<unknown>(artifact);
  // The schema, rejected items and the ported rules (a superset of the vendored ones: allowedTypes targets too).
  const rejected = normaliseModel(structuredClone(model)).rejected;
  const own = checkModelStructure(model, { renamed, rejected }).findings;
  const seen = new Set<string>();
  const findings = [...vendored, ...own].filter((f) => {
    const key = `${f.ruleId}\u0000${f.path}\u0000${f.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { valid: result.exitCode === 0 && findings.length === 0, findings };
}

/** Invoke-SelectorLimitRepair: asks the last modeler session for the limits its model lacks and applies them. */
async function repairSelectorLimits(ctx: Context, artifact: string, pass: number, resumeSessionId: string | null): Promise<SelectorRepair | null> {
  const logDir = path.join(ctx.runDir, 'logs');
  const listing = await runPocScript('apply-selector-limits.mjs', ['--model', artifact, '--list'], { logDir, logName: 'selector-limits-list' });
  const count = Number(listing.summary?.count ?? 0);
  if (count === 0) return null;
  ctx.log(`  ${count} selector field(s) lack limits; asking the modeler for them`);
  const promptPath = path.join(ctx.runDir, 'sessions', `P2-limits-${two(pass)}.prompt.md`);
  await mkdir(path.dirname(promptPath), { recursive: true });
  // The POC's prompt, line for line (PowerShell's ConvertTo-Json indentation aside).
  await writeFile(promptPath, [
    '# Selector limits for the content model you proposed',
    '',
    'The structural validator for this pipeline requires every `contentitemreference`, `webpages` and `taxonomy` field to carry',
    '`formComponentConfiguration.minimumNumberOfSelectedItems` (an integer, 0 or more) and `maximumNumberOfSelectedItems` (an',
    'integer, 1 or more, never below the minimum); `required` is true exactly when the minimum is above 0. The fields below,',
    'from your model, lack them. Decide each from its purpose: a single reference is 0..1 or 1..1; an ordered list gets a',
    'concrete upper bound (20 for an open-ended list); a taxonomy that allows several terms gets its realistic maximum.',
    '',
    '```json',
    JSON.stringify(listing.summary?.fields ?? [], null, 2),
    '```',
    '',
    '## Output',
    '',
    'One JSON object, no prose around it, covering every field listed and no other:',
    '',
    '```json',
    '{ "kind": "selector-limits", "fields": [ { "name": "<content type or schema name>", "field": "<field name>", "minimumNumberOfSelectedItems": 0, "maximumNumberOfSelectedItems": 1 } ] }',
    '```',
  ].join('\n') + '\n', 'utf8');
  const text = await readFile(promptPath, 'utf8');
  const destination = path.join(ctx.responsesDir, `limits-${two(pass)}.json`);
  const phase = await respond(ctx, {
    label: `P2-limits-${two(pass)}`, role: 'limits', pass, prompt: { file: promptPath, text, kb: Math.round(Buffer.byteLength(text) / 102.4) / 10 },
    destination, ...(resumeSessionId ? { resumeSessionId } : {}),
  });
  ctx.phases.push(phase);
  const applied = await runPocScript('apply-selector-limits.mjs', ['--model', artifact, '--fix', destination], { logDir, logName: 'selector-limits-fix', allowExitCodes: [0, 1] });
  const summary = applied.summary ?? {};
  ctx.log(`  applied ${summary.applied ?? 0} limit(s); ${summary.remaining ?? '?'} field(s) still lack them`);
  return {
    fields: count, applied: Number(summary.applied ?? 0), remaining: Number(summary.remaining ?? count),
    unmatched: Array.isArray(summary.unmatched) ? summary.unmatched.length : 0,
  };
}

function readVerifier(review: unknown, pass: number): VerifierSummary {
  const r = (review ?? {}) as { needsRevision?: unknown; findings?: { severity?: string }[]; verdict?: unknown };
  const findings = Array.isArray(r.findings) ? r.findings : [];
  return {
    pass,
    // The POC read `-not $review.needsRevision`: a review that does not say is a converged one.
    needsRevision: Boolean(r.needsRevision),
    findings: findings.length,
    blocking: findings.filter((f) => f?.severity === 'blocker' || f?.severity === 'major').length,
    verdict: typeof r.verdict === 'string' ? r.verdict : null,
  };
}

// --------------------------------------------------------------------------------------------- the step ---

function provOf(manifest: BriefManifest): Prov | undefined {
  return manifest.sections.contentModel?._prov;
}

/** Runs the P2 step on a brief. Throws ModelRefused (exit 1) or ModelFailed (exit 2); a failed gate is a result. */
export async function runModel(dir: string, options: ModelOptions = {}): Promise<ModelResult> {
  const root = path.resolve(dir);
  const brief = await loadBrief(root);
  const log = options.log ?? (() => {});
  const verifyOnly = options.verifyOnly ?? false;
  const dryRun = options.dryRun ?? false;
  const maxVerifierPass = options.maxVerifierPass ?? 2;
  const maxContentTypes = options.maxContentTypes ?? 18;
  if (!Number.isInteger(maxVerifierPass) || maxVerifierPass < 1 || maxVerifierPass > 5) throw new BriefError('--max-verifier-pass must be an integer from 1 to 5');
  if (!Number.isInteger(maxContentTypes) || maxContentTypes < 1 || maxContentTypes > 60) throw new BriefError('--max-content-types must be an integer from 1 to 60');

  if (brief.manifest.precompiled) throw new ModelRefused('the brief is precompiled (a POC run passthrough): its stage specs already carry their content model, so there is no model step to run');
  if (!brief.scope) throw new ModelRefused(`${BRIEF_PATHS.scope} is missing or unreadable: kfb ready lists why`);
  const modelFile = briefPath(root, BRIEF_PATHS.model);
  const hasModel = isFile(modelFile);
  if (verifyOnly && !hasModel) throw new ModelRefused(`--verify-only needs a model to verify, and ${BRIEF_PATHS.model} is missing: run kfb model without it`);
  if (!verifyOnly && hasModel && !options.replace && provOf(brief.manifest)?.method !== 'agentic') {
    throw new ModelRefused(`the brief already has a supplied ${BRIEF_PATHS.model} (${provOf(brief.manifest)?.source ?? 'no provenance'}): check it with --verify-only, or pass --replace to propose a new one`);
  }

  const runDir = briefPath(root, MODEL_RUN_DIR);
  const settings = options.settings ?? SESSION_DEFAULTS;
  const sessionDir = path.join(tmpdir(), 'kfb-model-sessions', `${brief.manifest.project.slug || 'brief'}-${sha256(root).slice(0, 8)}`);
  log(`Content model for ${root} (${verifyOnly ? 'verify only' : 'modeler and verifier'}${dryRun ? ', dry run: sample answers' : ''})`);
  try {
    log('  shim');
    // P2 reads no design token. write-site-profile.mjs reads tokens.roles unguarded, and tokens derived from CSS (the
    // crawl reader) have none, so such tokens stay out of this shim rather than stop the model step.
    const tokensUsable = brief.tokens === undefined || (typeof brief.tokens.roles === 'object' && brief.tokens.roles !== null);
    const shim = await writeShim(tokensUsable ? brief : { ...brief, tokens: undefined }, runDir);
    if (!tokensUsable) shim.warnings.push(`${BRIEF_PATHS.tokens} has no "roles" (an optional map of token names to uses such as body text or headings); nothing to fix: the model step does not read tokens, and kfb compile fills in an empty map`);
    const ctx: Context = {
      brief, shim, runDir, responsesDir: path.join(runDir, 'content-model', 'responses'), artifactsDir: path.join(runDir, 'content-model', 'artifacts'),
      cacheDir: briefPath(root, 'compiled/cache'), sessionDir, options, settings, phases: [], log,
      // The shim is compile's; that it found no model yet is what this step is for, not a warning.
      warnings: shim.warnings.filter((w) => !w.startsWith('the brief has no content-model/model.json')),
    };
    await rm(ctx.artifactsDir, { recursive: true, force: true });
    await mkdir(ctx.responsesDir, { recursive: true });
    await mkdir(ctx.artifactsDir, { recursive: true });
    const exemplars = await writePageEvidence(ctx);
    const evidence = await writeSourceModelEvidence(ctx, exemplars.omitted);
    log(`  evidence: ${exemplars.written} page(s) of copy${evidence.length > 0 ? `; model evidence ${evidence.join(', ')}` : ''}`);

    // ---- the loop ---------------------------------------------------------------------------------------------
    let pass = 0;
    let converged = false;
    let structure: StructureReport | undefined;
    let verifier: VerifierSummary | null = null;
    let lastModelerSession: string | null = null;
    const latest = path.join(ctx.responsesDir, 'modeler-latest.json');
    if (verifyOnly) {
      await cp(modelFile, path.join(ctx.responsesDir, 'modeler-01.json'));
      structure = (await normaliseAndCheck(path.join(ctx.responsesDir, 'modeler-01.json'))).report;
      await cp(path.join(ctx.responsesDir, 'modeler-01.json'), latest);
    }
    while (pass < (verifyOnly ? 1 : maxVerifierPass) && !converged) {
      pass++;
      log(`  pass ${pass}`);
      if (!verifyOnly) {
        const prompt = await renderPrompt(ctx, 'P2-modeler', path.join(runDir, 'prompts', `P2-modeler-${two(pass)}.prompt.md`));
        const destination = path.join(ctx.responsesDir, `modeler-${two(pass)}.json`);
        const phase = await respond(ctx, { label: `P2-modeler-${two(pass)}`, role: 'modeler', pass, prompt, destination, sampleName: 'P2-content-model-modeler.json' });
        ctx.phases.push(phase);
        lastModelerSession = phase.stub ? null : phase.sessionId;
        structure = (await normaliseAndCheck(destination)).report;
        await cp(destination, latest);
      }
      await writeJson(path.join(ctx.responsesDir, `structure-${two(pass)}.json`), structure);
      await writeJson(path.join(ctx.responsesDir, 'structure-latest.json'), structure);
      if (structure!.renamed.length > 0) log(`    normalised ${structure!.renamed.length} codeName-only item(s) to name`);
      if (structure!.findings.length > 0) log(`    structure: ${structure!.findings.length} finding(s), ${structure!.blocking} beyond selector limits`);

      const prompt = await renderPrompt(ctx, 'P2-verifier', path.join(runDir, 'prompts', `P2-verifier-${two(pass)}.prompt.md`));
      const reviewPath = path.join(ctx.responsesDir, `verifier-${two(pass)}.json`);
      ctx.phases.push(await respond(ctx, { label: `P2-verifier-${two(pass)}`, role: 'verifier', pass, prompt, destination: reviewPath, sampleName: 'P2-content-model-verifier.json' }));
      await cp(reviewPath, path.join(ctx.responsesDir, 'verifier-latest.json'));
      verifier = readVerifier(await readJson<unknown>(reviewPath).catch(() => ({})), pass);
      converged = !verifier.needsRevision && structure!.blocking === 0;
      log(`    verifier: ${verifier.findings} finding(s), ${verifier.blocking} blocking, needsRevision ${verifier.needsRevision}`);
    }

    // ---- validation, repair, gate -------------------------------------------------------------------------------
    const artifact = path.join(ctx.artifactsDir, 'CONTENT-MODEL.json');
    await cp(latest, artifact);
    let validation = await validateArtifact(ctx, artifact, structure!.renamed);
    let selectorRepair: SelectorRepair | null = null;
    const onlySelector = validation.findings.length > 0 && validation.findings.every((f) => SELECTOR_RULES.has(f.ruleId));
    if (!validation.valid && onlySelector && !dryRun && !verifyOnly) {
      // The validator's selector rules are not in the schema the modeler sees, so a model can fail on nothing but them.
      selectorRepair = await repairSelectorLimits(ctx, artifact, pass, lastModelerSession);
      if (selectorRepair) validation = await validateArtifact(ctx, artifact, structure!.renamed);
    } else if (!validation.valid && onlySelector) {
      ctx.warnings.push(verifyOnly
        ? 'the model fails on selector limits alone; kfb model (without --verify-only) repairs them in the modeler session'
        : 'the model fails on selector limits alone; a dry run does not ask for the repair');
    }

    const modelText = await readFile(artifact, 'utf8');
    const model = JSON.parse(modelText) as { contentTypes?: unknown[] };
    const siteMap = await readJson<{ families?: Record<string, SiteMapFamily> }>(path.join(runDir, 'discovery', 'SITE-MAP.json'));
    const unmapped = unmappedFamilies(siteMap.families ?? {}, modelText);
    const contentTypes = Array.isArray(model.contentTypes) ? model.contentTypes.length : 0;
    const gate: ModelGate = {
      schemaVersion: 1,
      kind: 'content-model-gate',
      checkedAt: new Date().toISOString(),
      passes: pass,
      converged,
      structurallyValid: validation.valid,
      contentTypes,
      maxContentType: maxContentTypes,
      unmappedFamilies: unmapped,
      passed: validation.valid && contentTypes >= 1 && unmapped.length === 0,
      mode: verifyOnly ? 'verify-only' : 'model',
      dryRun,
      modelSha256: await hashFile(artifact),
      findings: validation.findings,
    };
    await writeJson(path.join(ctx.artifactsDir, 'MODEL-GATE.json'), gate);
    try {
      await runPocScript('vendor/content-model/render-content-model.mjs', [artifact, path.join(ctx.artifactsDir, 'CONTENT-MODEL-OVERVIEW.html')], { logDir: path.join(runDir, 'logs'), logName: 'render-content-model' });
    } catch (error) {
      ctx.warnings.push(`the model overview could not be rendered: ${(error as Error).message}`);
    }
    log(`  ${contentTypes} content type(s); converged ${converged}; valid ${validation.valid}; gate ${gate.passed ? 'passed' : 'failed'}`);
    if (contentTypes > maxContentTypes) ctx.warnings.push(`${contentTypes} content types exceeds the advisory ceiling of ${maxContentTypes}`);
    if (unmapped.length > 0) ctx.warnings.push(`no content type mentions these page families: ${unmapped.join(', ')}`);
    if (!converged) ctx.warnings.push(`the model was frozen after ${pass} pass(es) with ${verifier?.needsRevision ? 'the verifier still asking for revision' : 'structural findings beyond selector limits'}`);
    if (dryRun) ctx.warnings.push('dry run: the answers are the POC\'s samples (its fixture site, not this brief); nothing was written into the brief');

    // ---- the brief ----------------------------------------------------------------------------------------------
    const files: ModelResult['files'] = { model: null, validation: null, gate: null, overview: null };
    const written = !dryRun;
    if (written) {
      const modelChanged = !verifyOnly || structure!.renamed.length > 0;
      if (modelChanged) {
        await writeJson(modelFile, model);
        files.model = BRIEF_PATHS.model;
      }
      await cp(path.join(ctx.artifactsDir, 'VALIDATION.json'), briefPath(root, MODEL_FILES.validation));
      files.validation = MODEL_FILES.validation;
      // The gate names the model as it now sits in the brief (writeJson may reformat what the session wrote).
      await writeJson(briefPath(root, MODEL_FILES.gate), { ...gate, modelSha256: await hashFile(modelFile) });
      files.gate = MODEL_FILES.gate;
      if (isFile(path.join(ctx.artifactsDir, 'CONTENT-MODEL-OVERVIEW.html'))) {
        await cp(path.join(ctx.artifactsDir, 'CONTENT-MODEL-OVERVIEW.html'), briefPath(root, MODEL_FILES.overview));
        files.overview = MODEL_FILES.overview;
      }
      await recordInBrief(root, brief.manifest, { verifyOnly, modelChanged, gate, converged, normalised: structure!.renamed.length });
    }

    const totalCostUsd = Math.round(ctx.phases.reduce((sum, p) => sum + p.costUsd, 0) * 10000) / 10000;
    return {
      schemaVersion: 1, kind: 'kfb-model', brief: root, mode: gate.mode, dryRun, written, passed: gate.passed, converged, passes: pass, maxVerifierPass,
      structurallyValid: validation.valid, contentTypes, maxContentTypes, unmappedFamilies: unmapped, normalised: structure!.renamed,
      findings: validation.findings, verifier, selectorRepair, phases: ctx.phases, totalCostUsd, files, runDir, warnings: ctx.warnings,
    };
  } finally {
    // A dry run's sessions ran on the stub; their working-directory log is not evidence anyone needs.
    if (dryRun) await rm(sessionDir, { recursive: true, force: true });
  }
}

/** The model section, the sources' model follow-ups, and a stale readiness verdict. */
async function recordInBrief(root: string, manifest: BriefManifest, input: { verifyOnly: boolean; modelChanged: boolean; gate: ModelGate; converged: boolean; normalised: number }): Promise<void> {
  const { gate } = input;
  const sha = await hashFile(briefPath(root, BRIEF_PATHS.model));
  const outcome = `${gate.passes} pass(es), ${gate.converged ? 'converged' : 'not converged'}, gate ${gate.passed ? 'passed' : 'failed'}`;
  if (!input.verifyOnly) {
    manifest.sections.contentModel = {
      status: 'present',
      sha256: sha,
      _prov: {
        source: MODEL_PROV_SOURCE,
        ref: 'compile/poc/prompts/P2-content-model-modeler.md + P2-content-model-verifier.md',
        method: 'agentic',
        confidence: gate.passed && input.converged ? 'medium' : 'low',
        verified: false,
        note: `kfb model: ${outcome}; review content-model/OVERVIEW.html before compiling`,
      },
    };
  } else {
    const previous = manifest.sections.contentModel;
    manifest.sections.contentModel = {
      ...previous,
      status: 'present',
      sha256: sha,
      ...(previous?._prov && input.normalised > 0 ? { _prov: { ...previous._prov, note: `${previous._prov.note ? `${previous._prov.note}; ` : ''}kfb model --verify-only copied codeName into name on ${input.normalised} item(s)` } } : {}),
    };
  }
  delete manifest.readiness;
  await writeJson(briefPath(root, BRIEF_PATHS.manifest), manifest);
  if (!gate.passed) return;
  const sourcesFile = briefPath(root, BRIEF_PATHS.sources);
  if (!isFile(sourcesFile)) return;
  const sources = await readJson<SourcesFile>(sourcesFile);
  let changed = false;
  for (const source of sources.sources) {
    for (const followUp of source.followUps ?? []) {
      if (followUp.step === 'model' && !followUp.done) {
        followUp.done = true;
        changed = true;
      }
    }
  }
  if (changed) await writeJson(sourcesFile, sources);
}

/** The usage text and the --json contract (agents parse it; keep it stable). */
export const MODEL_USAGE = `Usage:
  kfb model --brief <dir> [--verify-only] [--replace] [--dry-run] [--fresh] [--max-verifier-pass <1-5>]
            [--max-content-types <n>] [--json]

Proposes the brief's content model with the POC's P2 modeler and verifier (tool-less headless Claude sessions, opus,
100 USD cap each), checks it after every modeler pass, and writes content-model/model.json, VALIDATION.json,
MODEL-GATE.json and OVERVIEW.html. Review OVERVIEW.html before kfb ready / kfb compile.

  --verify-only          Run the verifier and the checks on the model the brief already has; no modeler. Copies
                         codeName into a missing name, never changes anything else.
  --replace              Propose a new model although the brief has one that kfb model did not write
  --dry-run              Read the POC's sample answers after a stub session; writes nothing into the brief
  --fresh                Ignore answers cached in compiled/cache (an unchanged brief otherwise pays nothing)
  --max-verifier-pass    Modeler/verifier rounds before the model is frozen (default 2)
  --max-content-types    Advisory ceiling on content types (default 18)
  --json                 Print one JSON object on stdout (progress goes to stderr):
                           { "schemaVersion": 1, "kind": "kfb-model", "exitCode", "error", "brief", "mode", "dryRun",
                             "written", "passed", "converged", "passes", "maxVerifierPass", "structurallyValid",
                             "contentTypes", "maxContentTypes", "unmappedFamilies", "normalised", "findings": [ {
                             "ruleId", "severity", "path", "message" } ], "verifier": { "pass", "needsRevision",
                             "findings", "blocking", "verdict" } | null, "selectorRepair": { "fields", "applied",
                             "remaining", "unmatched" } | null, "phases": [ { "label", "role", "pass", "status",
                             "promptSha256", "promptKb", "response", "sessionId", "costUsd", "stub" } ],
                             "totalCostUsd", "files": { "model", "validation", "gate", "overview" }, "runDir",
                             "warnings" }
                         On exit code 2 (and a refusal) only schemaVersion, kind, exitCode, error and brief are
                         guaranteed.

Exit codes: 0 the model gate passed, 1 the gate failed or the brief refuses the step, 2 usage or harness error
(a session that did not complete, a POC script that failed).`;
