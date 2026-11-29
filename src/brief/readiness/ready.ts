// kfb ready: the quality gate between prepare and build (plan section 3). Writes readiness/READINESS.json and a
// human READINESS.md grouped as "You must decide / You should fix / FYI", with the verdict bound to the brief hash:
// any later edit to the brief makes the verdict stale, and compile and build refuse a stale or not-ready brief.
//
// A precompiled brief (a POC run imported with prepare --mode passthrough) is judged on its compiled stage specs,
// with the POC preflight's own rules (stage-checks.ts); any other brief is judged on its sections.
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { StageSpec } from '../../spec/validate.ts';
import {
  BRIEF_PATHS, briefPath, computeBriefHash, hashFile, isFile, listFilesRecursive, loadBrief, readJson, writeJson, type LoadedBrief,
} from '../load.ts';
import { CORE_ARCHETYPES } from '../types.ts';
import type { ReadinessCheck, ReadinessReport, ReadinessVerdict, Scope, TokensFile } from '../types.ts';
import { CHECKS, DEFERRED, Findings, type CheckId } from './findings.ts';
import { findPlaceholders, identicalBodies } from './placeholders.ts';
import { validateModelRules } from './model-rules.ts';
import { checkStageFolder, danglingAssetReferences, findContamination, type PocCheck } from './stage-checks.ts';

export const MAX_ARCHETYPES = 8;
export const MAX_DOC_LINES = 1200;
export const MAX_ASSET_BYTES = 300 * 1024 * 1024;
export const MIN_COLOURS = 8;
/** Written by kfb model (src/brief/model/run.ts MODEL_FILES.gate). */
export const MODEL_GATE_PATH = 'content-model/MODEL-GATE.json';

const confirmCommand = (dir: string) => `kfb confirm --brief "${dir}"`;

// ---------------------------------------------------------------------------------------------------- shared ---

function checkSchemaProblems(f: Findings, brief: LoadedBrief): void {
  const perFile = new Map<string, number>();
  for (const problem of brief.problems) {
    const seen = (perFile.get(problem.file) ?? 0) + 1;
    perFile.set(problem.file, seen);
    if (seen <= 20) f.blocker('R-01', problem.message, problem.file);
    else if (seen === 21) f.info('R-01', 'further schema problems in this file are not listed', problem.file);
  }
  // A model that matches its schema must also pass the POC validator's structural rules (model-rules.ts).
  if (brief.model !== undefined && !brief.problems.some((p) => p.file === BRIEF_PATHS.model)) {
    const findings = validateModelRules(brief.model);
    for (const finding of findings.slice(0, 20)) {
      f.blocker('R-01', `content model rule ${finding.ruleId} at ${finding.path}: ${finding.message}`, BRIEF_PATHS.model,
        finding.ruleId.startsWith('selector') ? 'state minimum/maximum selected items on every selector field (the P2 selector-limit repair, kfb model, does this)' : undefined);
    }
    if (findings.length > 20) f.info('R-01', `${findings.length - 20} further content model rule finding(s) are not listed`, BRIEF_PATHS.model);
  }
}

/**
 * Work a prepare adapter could not do deterministically (sources/SOURCES.json followUps): the model step for a model
 * that came as a document or in an unknown shape, the notes step for Markdown that names no page, ... A done
 * follow-up, or a model follow-up the brief no longer needs (a valid model.json arrived from another source), is FYI.
 */
function checkFollowUps(f: Findings, brief: LoadedBrief): void {
  const hasModel = brief.model !== undefined && !brief.problems.some((p) => p.file === BRIEF_PATHS.model);
  for (const source of brief.sources?.sources ?? []) {
    for (const followUp of source.followUps ?? []) {
      const refs = followUp.refs?.length ? ` (${followUp.refs.slice(0, 3).join(', ')}${followUp.refs.length > 3 ? ', ...' : ''})` : '';
      if (followUp.done || (followUp.step === 'model' && hasModel)) {
        f.info(followUp.step === 'model' ? 'R-04' : 'R-06', `source ${source.id}: the ${followUp.step} step it asked for is no longer needed${followUp.done ? ' (done)' : ' (content-model/model.json is present)'}`);
        continue;
      }
      if (followUp.step === 'model') {
        f.blocker('R-04', `source ${source.id}: ${followUp.reason}${refs}`, BRIEF_PATHS.model, 'run the content-model step (kfb model / the foundation-content-model skill) with the listed files as evidence');
      } else if (followUp.step === 'notes') {
        f.warning('R-06', `source ${source.id}: ${followUp.reason}`, `sources/${source.id}/`, 'run the notes step (foundation-notes-input) on these files, or give each front matter with pageKey/routeKey/path and prepare again');
      } else if (followUp.step === 'references') {
        f.warning('R-05', `source ${source.id}: ${followUp.reason}${refs}`, BRIEF_PATHS.archetypes, 'kfb generate-references (M7)');
      } else {
        f.info('R-10', `source ${source.id}: ${followUp.reason}${refs}`);
      }
    }
  }
}

/**
 * content-model/MODEL-GATE.json, as kfb model writes it: trusted only for the model it judged (its modelSha256). A
 * failed gate blocks on what R-01 does not already report: no content type, or repeating page families no type covers.
 */
async function checkModelGate(f: Findings, brief: LoadedBrief, dir: string): Promise<void> {
  const gateFile = briefPath(dir, MODEL_GATE_PATH);
  const modelFile = briefPath(dir, BRIEF_PATHS.model);
  if (brief.model === undefined || !isFile(gateFile) || !isFile(modelFile)) return;
  const gate = await readJson<{ passed?: boolean; converged?: boolean; contentTypes?: number; unmappedFamilies?: string[]; modelSha256?: string; passes?: number }>(gateFile).catch(() => undefined);
  if (!gate) return;
  const verify = `kfb model --brief "${dir}" --verify-only`;
  if (gate.modelSha256 !== await hashFile(modelFile)) {
    f.info('R-04', `${MODEL_GATE_PATH} judged an earlier model; ${verify} checks the current one`, MODEL_GATE_PATH);
    return;
  }
  const unmapped = gate.unmappedFamilies ?? [];
  if (unmapped.length > 0) {
    f.blocker('R-04', `no content type mentions these repeating page families: ${unmapped.join(', ')} (MODEL-GATE)`, BRIEF_PATHS.model,
      `map each family to a content type or list it in exclusions[], then ${verify}; or run kfb model again`);
  }
  if ((gate.contentTypes ?? 0) < 1) f.blocker('R-04', 'the content model has no content type (MODEL-GATE)', BRIEF_PATHS.model);
  if (gate.passed && gate.converged === false) {
    f.warning('R-04', `the model gate passed, but the verifier still asked for revision when kfb model froze the model after ${gate.passes ?? '?'} pass(es)`, MODEL_GATE_PATH,
      'review content-model/OVERVIEW.html and the verifier findings in compiled/model-run/content-model/responses/verifier-latest.json');
  } else if (gate.passed) {
    f.info('R-04', `the content model passed its MODEL-GATE (${gate.contentTypes} content type(s))`, MODEL_GATE_PATH);
  }
}

function checkScope(f: Findings, scope: Scope | undefined, dir: string): void {
  if (!scope) return; // R-01 already reports a missing or unreadable scope
  const command = confirmCommand(dir);
  if (scope.languages?.decision === 'unconfirmed') {
    const detected = scope.languages.detected ?? [];
    f.decide('R-08', `Languages: ${detected.length > 0 ? `the source also serves ${detected.join(', ')}` : 'no decision was recorded'}. Which extra languages should be built (stage 03)? Ask the owner; never pick for them.`,
      `${command} --languages <culture,culture>   (or --languages none)`);
  }
  if (scope.secondChannel?.decision === 'unconfirmed') {
    const candidates = scope.secondChannel.candidates ?? [];
    f.decide('R-08', `Second channel (stage 04): ${candidates.length > 0 ? `detected ${candidates.join(', ')}` : 'no decision was recorded'}. What should stage 04 build? Ask the owner; never pick for them.`,
      `${command} --second-channel none|regional|<url>|brief --second-channel-brief <file>`);
  }
  // Only kfb confirm writes confirmations; a decision claiming the owner without the record was edited by hand.
  const recorded = (topic: string) => (scope.confirmations ?? []).some((c) => c.topic === topic);
  const unbacked: string[] = [];
  if (scope.placeholderPolicy === 'accept' && !recorded('placeholders')) unbacked.push('placeholderPolicy is accept');
  if (scope.languages?.decidedBy === 'kfb-confirm' && !recorded('languages')) unbacked.push('languages were decided by kfb confirm');
  if (scope.secondChannel?.decidedBy === 'kfb-confirm' && !recorded('secondChannel')) unbacked.push('the second channel was decided by kfb confirm');
  for (const claim of unbacked) {
    f.blocker('R-08', `scope.json says ${claim}, but confirmations[] has no record of it. Only kfb confirm records an owner's answer.`, BRIEF_PATHS.scope, `${command} ...`);
  }
  for (const confirmation of scope.confirmations ?? []) {
    f.info('R-08', `${confirmation.topic} confirmed as '${confirmation.value}' on ${confirmation.at}${confirmation.note ? ` (${confirmation.note})` : ''}`);
  }
}

function checkConflicts(f: Findings, brief: LoadedBrief): void {
  for (const conflict of brief.conflicts?.conflicts ?? []) {
    if (conflict.resolved) f.info('R-11', `conflict ${conflict.id} (${conflict.topic}) resolved: ${conflict.resolution ?? 'no note'}`);
    else f.decide('R-11', `Conflict ${conflict.id}: ${conflict.topic}${conflict.where ? ` (${conflict.where})` : ''}${conflict.options?.length ? `. Options: ${conflict.options.join(' | ')}` : ''}`,
      `ask which option is right, then kfb resolve --brief <dir> --conflict ${conflict.id} --keep <option number|source id> [--note ...] (a value other than option 1 that kfb resolve cannot apply: edit the brief first and add --edited)`);
  }
}

function placeholderSeverity(scope: Scope | undefined): 'blocker' | 'warning' {
  return scope?.placeholderPolicy === 'accept' ? 'warning' : 'blocker';
}

function reportPlaceholders(f: Findings, brief: LoadedBrief, texts: { where: string; group: string; text: string }[]): void {
  const severity = placeholderSeverity(brief.scope);
  const answer = `replace it with the customer's real copy, or - only if the owner accepts building with placeholder copy - ${confirmCommand(brief.dir)} --placeholders accept`;
  for (const { where, text } of texts) {
    for (const hit of findPlaceholders(text)) f.add('R-07', 'fix', severity, `placeholder copy (${hit.kind}): "${hit.match}"`, { where, answer });
  }
  for (const group of identicalBodies(texts.map(({ where, group: key, text }) => ({ where, group: key, body: text })))) {
    f.add('R-07', 'fix', severity, `${group.length} pages have identical copy, the mark of a template filled with one text: ${group.join(', ')}`, { answer });
  }
  if (severity === 'warning' && f.list.some((x) => x.check === 'R-07')) f.info('R-07', 'the owner accepted placeholder copy (kfb confirm --placeholders accept), so these do not block the build');
}

function tokenMinimums(f: Findings, tokens: TokensFile | Record<string, any> | undefined, where: string, severity: 'blocker' | 'warning'): void {
  const add = (message: string) => f.add('R-05', 'fix', severity, message, { where });
  if (!tokens) {
    add('no design tokens: the design gate\'s token bar (fonts, colours, container width) has nothing to hold the build to');
    return;
  }
  if (!Array.isArray(tokens.fontFamilies) || tokens.fontFamilies.length === 0) add('tokens name no font family');
  const colours = Array.isArray(tokens.palette) ? tokens.palette.length : 0;
  if (colours < MIN_COLOURS) add(`tokens hold ${colours} colour(s); at least ${MIN_COLOURS} are needed to hold a build to a palette`);
  if (typeof tokens.layout?.container?.px !== 'number') add('tokens have no container width (layout.container.px)');
}

// ----------------------------------------------------------------------------------------------- precompiled ---

const POC_CHECK_TO_R: Record<string, CheckId> = {
  schema: 'R-01', expected: 'R-01', acceptance: 'R-01', routes: 'R-03', contamination: 'R-03', documents: 'R-09', design: 'R-02', 'content-source': 'R-06',
};

function pocCheckId(check: PocCheck, requirement: string): CheckId {
  if (requirement.startsWith('DESIGN-TOKENS.json')) return 'R-05';
  if (requirement.startsWith('at most eight archetype')) return 'R-09';
  return POC_CHECK_TO_R[check.id] ?? 'R-01';
}

async function checkPrecompiled(f: Findings, brief: LoadedBrief, notes: Partial<Record<CheckId, string>>): Promise<void> {
  const stagesDir = briefPath(brief.dir, BRIEF_PATHS.compiledStages);
  const folders = (await readdir(stagesDir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const stages: { stageId: string; dir: string; spec: StageSpec; enabled: boolean }[] = [];
  for (const stageId of folders) {
    const file = path.join(stagesDir, stageId, 'stage-spec.json');
    if (!isFile(file)) continue;
    try {
      const spec = await readJson<StageSpec>(file);
      stages.push({ stageId, dir: path.join(stagesDir, stageId), spec, enabled: spec.enabled !== false });
    } catch (error) {
      f.blocker('R-01', `stage-spec.json is not readable JSON: ${(error as Error).message}`, `compiled/stages/${stageId}`);
    }
  }
  if (stages.length === 0) {
    f.blocker('R-01', 'compiled/stages holds no stage-spec.json', BRIEF_PATHS.compiledStages);
    return;
  }

  const project = brief.manifest.project;
  const recorded = new Map((brief.manifest.precompiled?.stages ?? []).map((s) => [s.stageId, s.sha256]));
  const primaryLanguages = new Set<string>();
  const copy = new Map<string, { where: string; group: string; text: string }>();
  for (const stage of stages) {
    const where = `compiled/stages/${stage.stageId}`;
    for (const check of await checkStageFolder(stage.dir, stage.spec)) {
      for (const finding of check.findings) {
        const id = pocCheckId(check, finding.requirement);
        const blocking = finding.severity === 'blocker' && (stage.enabled || check.id === 'schema');
        const message = `${finding.requirement}: ${finding.evidence}${stage.enabled ? '' : ' (stage disabled)'}`;
        if (blocking) f.blocker(id, message, where);
        else f.warning(id, message, where);
      }
      if (check.id === 'documents' && check.notes.length > 0) notes['R-09'] = `${stage.stageId}: ${check.notes[0]}`;
    }
    if (stage.spec.prefix !== project.prefix) f.blocker('R-03', `the stage spec's prefix is '${stage.spec.prefix}' but the brief's project prefix is '${project.prefix}'`, where);
    if (stage.spec.brand !== project.brand) f.blocker('R-03', `the stage spec's brand is '${stage.spec.brand}' but the brief's project brand is '${project.brand}'`, where);
    if (stage.spec.primaryLanguage) primaryLanguages.add(stage.spec.primaryLanguage);
    const sha = recorded.get(stage.stageId);
    if (sha !== undefined) {
      if ((await hashFile(path.join(stage.dir, 'stage-spec.json'))) !== sha) f.info('R-01', 'stage-spec.json was edited after it was imported', where);
    } else {
      f.info('R-01', 'this stage was not part of the import', where);
    }
    if (!stage.enabled) {
      f.info('R-03', `stage disabled: ${stage.spec.disabledReason ?? 'no reason given'}`, where);
      continue;
    }

    // R-05: design coverage + token minimums (the POC only warned on missing tokens; a precompiled brief keeps that)
    if ((stage.spec.designFiles ?? []).length === 0) f.warning('R-05', 'designFiles is empty: the builder is shown no archetype representative', where);
    const tokensFile = path.join(stage.dir, 'build_resources', 'html_design', 'DESIGN-TOKENS.json');
    if (isFile(tokensFile)) tokenMinimums(f, await readJson<Record<string, any>>(tokensFile), `${where}/build_resources/html_design/DESIGN-TOKENS.json`, 'warning');

    // R-06: copy bound to every page
    for (const route of stage.spec.routes ?? []) {
      if (route.container) continue;
      const variant = route.variants?.[stage.spec.primaryLanguage];
      if (variant && !variant.contentSource) f.warning('R-06', `route "${route.routeKey}" binds no copy (contentSource) in ${stage.spec.primaryLanguage}; the builder has only the design to go on`, where);
    }

    // R-07 input: page copy once per file (stages share their content_source), and every title
    const dirName = stage.spec.contentSource?.dir ?? 'content_source';
    const contentDir = path.join(stage.dir, 'build_resources', dirName);
    for (const relative of (await listFilesRecursive(contentDir)).filter((file) => file.endsWith('.md'))) {
      if (copy.has(relative)) continue;
      copy.set(relative, { where: `${where}/build_resources/${dirName}/${relative}`, group: relative, text: await readFile(path.join(contentDir, ...relative.split('/')), 'utf8') });
    }
    for (const route of stage.spec.routes ?? []) {
      for (const [culture, variant] of Object.entries(route.variants ?? {})) {
        const key = `title:${route.channel}:${route.routeKey}:${culture}`;
        if (!copy.has(key)) copy.set(key, { where: `${where} route ${route.routeKey} (${culture}) title`, group: key, text: variant.title ?? '' });
      }
    }
  }
  if (primaryLanguages.size > 1) f.blocker('R-03', `the stage specs disagree on the primary language: ${[...primaryLanguages].join(', ')}`);
  reportPlaceholders(f, brief, [...copy.values()]);
  notes['R-04'] = 'precompiled: the stage specs carry their content-model documents (checked under R-09)';
}

// ----------------------------------------------------------------------------------------------- brief mode ---

async function checkSections(f: Findings, brief: LoadedBrief, notes: Partial<Record<CheckId, string>>): Promise<void> {
  const { dir, manifest, scope } = brief;
  const routes = brief.routes?.routes ?? [];
  const primary = manifest.project.primaryLanguage ?? 'en-US';
  const referenceDir = briefPath(dir, BRIEF_PATHS.reference);
  const pagesDir = briefPath(dir, BRIEF_PATHS.pages);

  // ---- R-03 identity
  if (routes.length === 0) f.blocker('R-03', 'the brief has no routes: nothing to build', BRIEF_PATHS.routes);
  const keys = new Map<string, number>();
  const paths = new Map<string, string>();
  const archetypeIds = new Set((brief.archetypes?.archetypes ?? []).map((a) => a.id));
  const cultures = new Set([primary, ...(scope?.languages?.decision === 'confirmed' ? scope.languages.requested : [])]);
  for (const route of routes) {
    const channel = route.channel ?? '';
    const key = `${channel}\u0000${route.routeKey}`;
    keys.set(key, (keys.get(key) ?? 0) + 1);
    if (keys.get(key) === 2) f.blocker('R-03', `routeKey "${route.routeKey}" appears more than once${channel ? ` on channel ${channel}` : ''}`, BRIEF_PATHS.routes);
    if (!route.container && !archetypeIds.has(route.archetype)) f.blocker('R-03', `route "${route.routeKey}" has archetype "${route.archetype}", which design/archetypes.json does not describe`, BRIEF_PATHS.routes);
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      const pathKey = `${channel}\u0000${culture}\u0000${variant.path}`;
      if (paths.has(pathKey)) f.blocker('R-03', `"${variant.path}" is claimed by both "${paths.get(pathKey)}" and "${route.routeKey}" (${culture})`, BRIEF_PATHS.routes);
      paths.set(pathKey, route.routeKey);
      if (!cultures.has(culture)) f.warning('R-03', `route "${route.routeKey}" has a ${culture} variant, but ${culture} is neither the primary language nor one the owner confirmed`, BRIEF_PATHS.routes);
    }
  }
  // Page types outside the core set compile (stage-spec v2), but compile models them as one-off pages: a set of
  // routes that share a non-core archetype (13 posts as "post") then gets no shared page type.
  const coreArchetypes = new Set<string>(CORE_ARCHETYPES);
  const routesByArchetype = new Map<string, number>();
  for (const route of routes) if (!route.container) routesByArchetype.set(route.archetype, (routesByArchetype.get(route.archetype) ?? 0) + 1);
  for (const [id, count] of routesByArchetype) {
    if (coreArchetypes.has(id) || count < 3) continue;
    f.warning('R-03', `archetype "${id}" is not a core archetype (${CORE_ARCHETYPES.join(', ')}), so compile models its ${count} routes as one-off pages, not as a family sharing one page type; use article, detail, person, event or listing if they are one`, BRIEF_PATHS.routes);
  }
  const contaminationText = JSON.stringify(brief.routes ?? {}) + JSON.stringify(brief.navigation ?? {});
  for (const hit of findContamination(contaminationText, { brand: manifest.project.brand, prefix: manifest.project.prefix })) {
    f.blocker('R-03', `the routes carry the benchmark exemplar's "${hit.needle}" ${hit.count} time(s): the brief describes the example, not the customer`, BRIEF_PATHS.routes);
  }

  // ---- R-02 dangling references
  for (const route of routes) {
    if (route.parentRouteKey !== null && !keys.has(`${route.channel ?? ''}\u0000${route.parentRouteKey}`)) {
      f.blocker('R-02', `route "${route.routeKey}" claims parent "${route.parentRouteKey}", which is not a route${route.channel ? ` on ${route.channel}` : ''}`, BRIEF_PATHS.routes);
    }
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (variant.content && !isFile(path.join(pagesDir, ...variant.content.split('/')))) f.blocker('R-02', `route "${route.routeKey}" (${culture}) binds copy to content/pages/${variant.content}, which is missing`, BRIEF_PATHS.routes);
      if (variant.design && !isFile(path.join(referenceDir, ...variant.design.split('/')))) f.blocker('R-02', `route "${route.routeKey}" (${culture}) points at design/reference/${variant.design}, which is missing`, BRIEF_PATHS.routes);
    }
  }
  const walk = (items: { routeKey?: string; children?: unknown[] }[], menu: string) => {
    for (const item of items) {
      if (item.routeKey && !routes.some((r) => r.routeKey === item.routeKey)) f.blocker('R-02', `menu "${menu}" links route "${item.routeKey}", which is not a route`, BRIEF_PATHS.navigation);
      walk((item.children ?? []) as typeof items, menu);
    }
  };
  for (const menu of brief.navigation?.menus ?? []) walk(menu.items, menu.id);
  const assetsDir = briefPath(dir, BRIEF_PATHS.assets);
  for (const asset of brief.assetManifest?.assets ?? []) {
    if (!isFile(path.join(assetsDir, ...asset.file.split('/')))) f.blocker('R-02', `ASSET-MANIFEST.json lists ${asset.file}, which is not in design/assets/`, BRIEF_PATHS.assetManifest);
  }
  const kept = new Set((brief.assetManifest?.assets ?? []).map((a) => a.file));
  for (const { page, asset } of await danglingAssetReferences(referenceDir, assetsDir, kept)) {
    f.blocker('R-02', `design/reference/${page} references assets/${asset}, which is neither in ASSET-MANIFEST.json nor on disk`, `design/reference/${page}`);
  }

  // ---- R-04 content model presence, and the MODEL-GATE kfb model recorded for exactly this model
  const modelFollowUp = (brief.sources?.sources ?? []).some((s) => (s.followUps ?? []).some((x) => x.step === 'model' && !x.done));
  if (brief.model === undefined && !brief.problems.some((p) => p.file === BRIEF_PATHS.model) && !modelFollowUp) {
    f.blocker('R-04', 'no content model (content-model/model.json); kfb model proposes one', BRIEF_PATHS.model, `kfb model --brief "${dir}"`);
  }
  const docs = (await listFilesRecursive(briefPath(dir, BRIEF_PATHS.modelDocs))).filter((d) => d.endsWith('.md'));
  if (docs.length === 0) f.warning('R-04', 'no content-model documents (content-model/docs/*.md): the builder and the judge get no written model', BRIEF_PATHS.modelDocs);
  await checkModelGate(f, brief, dir);
  notes['R-04'] = 'presence, and the MODEL-GATE of kfb model when it judged the current model; family coverage of a supplied model is checked by kfb model --verify-only';

  // ---- R-05 design coverage
  const usedArchetypes = [...new Set(routes.filter((r) => !r.container).map((r) => r.archetype))];
  for (const id of usedArchetypes) {
    const archetype = brief.archetypes?.archetypes.find((a) => a.id === id);
    if (!archetype) continue; // R-03 reports it
    if (archetype.status === 'missing' || !archetype.reference) {
      f.blocker('R-05', `archetype "${id}" has no design reference (status ${archetype.status}); kfb generate-references (M7) or a captured page must supply one`, BRIEF_PATHS.archetypes);
    } else if (!isFile(path.join(referenceDir, ...archetype.reference.split('/')))) {
      f.blocker('R-05', `archetype "${id}" names design/reference/${archetype.reference}, which is missing`, BRIEF_PATHS.archetypes);
    } else if (archetype.status === 'generated') {
      f.info('R-05', `archetype "${id}" uses a generated reference: the design compare is graded minor, the token bar stays strict`);
    } else if (archetype.status === 'captured-unverified') {
      f.info('R-05', `archetype "${id}" uses a captured page (design/reference/${archetype.reference}) that has not been checked to render offline like the original`);
    }
  }
  tokenMinimums(f, brief.tokens, BRIEF_PATHS.tokens, 'blocker');

  // ---- R-06 content coverage
  const extraCultures = scope?.languages?.decision === 'confirmed' ? scope.languages.requested : [];
  const bound = new Set<string>();
  for (const route of routes) {
    if (route.container) continue;
    const variant = route.variants?.[primary];
    if (!variant) f.blocker('R-06', `route "${route.routeKey}" has no ${primary} variant`, BRIEF_PATHS.routes);
    else if (!variant.content) f.blocker('R-06', `route "${route.routeKey}" has no copy in ${primary} (variants.${primary}.content)`, BRIEF_PATHS.routes);
    for (const culture of extraCultures) {
      if (!route.variants?.[culture]?.content) f.info('R-06', `route "${route.routeKey}" has no ${culture} copy; stage 03 will translate it`);
    }
    for (const v of Object.values(route.variants ?? {})) if (v.content) bound.add(v.content);
  }
  for (const page of brief.pages) {
    if (!bound.has(page.relative)) f.info('R-06', `content/pages/${page.relative} is not bound to any route`);
  }

  // ---- R-07 placeholders over every page and every title
  const texts = brief.pages.map((page) => ({ where: `content/pages/${page.relative}`, group: page.pageKey, text: page.body }));
  for (const route of routes) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) texts.push({ where: `route ${route.routeKey} (${culture}) title`, group: `title:${route.routeKey}:${culture}`, text: variant.title });
  }
  reportPlaceholders(f, brief, texts);

  // ---- R-09 budgets
  if (usedArchetypes.length > MAX_ARCHETYPES) f.warning('R-09', `${usedArchetypes.length} archetypes; a stage names at most ${MAX_ARCHETYPES} design representatives, so compile will pick ${MAX_ARCHETYPES}`, BRIEF_PATHS.archetypes);
  let lines = 0;
  for (const doc of docs) lines += (await readFile(path.join(briefPath(dir, BRIEF_PATHS.modelDocs), ...doc.split('/')), 'utf8')).split(/\r?\n/).length;
  if (lines > MAX_DOC_LINES) f.warning('R-09', `the content-model documents total ${lines} lines; the judge inlines them and its verdicts degrade past ${MAX_DOC_LINES}`, BRIEF_PATHS.modelDocs);
  let bytes = 0;
  for (const file of await listFilesRecursive(assetsDir)) bytes += (await stat(path.join(assetsDir, ...file.split('/')))).size;
  if (bytes > MAX_ASSET_BYTES) f.warning('R-09', `design assets total ${Math.round(bytes / 1048576)} MB, above the ${MAX_ASSET_BYTES / 1048576} MB budget`, BRIEF_PATHS.assets);
  notes['R-09'] = `${usedArchetypes.length} archetype(s), ${lines} document line(s), ${Math.round(bytes / 1048576)} MB of assets`;
}

// ------------------------------------------------------------------------------------------------- report ---

function summarise(f: Findings, notes: Partial<Record<CheckId, string>>): ReadinessCheck[] {
  return CHECKS.map(({ id, name }) => {
    const deferred = DEFERRED[id];
    if (deferred) return { id, name, status: 'skipped', note: deferred };
    const own = f.list.filter((x) => x.check === id);
    const status = own.some((x) => x.severity === 'blocker') ? 'failed' : own.some((x) => x.severity === 'warning') ? 'warnings' : 'passed';
    return { id, name, status, ...(notes[id] ? { note: notes[id] } : {}) };
  });
}

export function renderReadinessMarkdown(report: ReadinessReport, brief: LoadedBrief, perCheckLimit = 25): string {
  const { project } = brief.manifest;
  const lines = [
    `# Readiness: ${project.brand} (${project.prefix})`,
    '',
    `Verdict: **${report.verdict}** - ${report.counts.blockers} blocker(s), ${report.counts.warnings} warning(s). Brief hash \`${report.briefHash.slice(0, 12)}\`, checked ${report.checkedAt}, ${report.mode === 'precompiled' ? 'precompiled stage specs' : 'brief sections'}.`,
    '',
    'The verdict holds only for this exact brief: any edit makes it stale, and `kfb compile` / `kfb build` refuse a stale or not-ready brief. Run `kfb ready` again after every change.',
  ];
  const section = (title: string, group: string, empty: string) => {
    lines.push('', `## ${title}`, '');
    const list = report.findings.filter((x) => x.group === group);
    if (list.length === 0) {
      lines.push(empty);
      return;
    }
    const shown = new Map<string, number>();
    for (const finding of list) {
      const count = (shown.get(finding.check) ?? 0) + 1;
      shown.set(finding.check, count);
      if (count > perCheckLimit) continue;
      const tag = finding.group === 'fix' ? `**${finding.severity}** ` : '';
      lines.push(`- ${tag}[${finding.check}] ${finding.message}${finding.where ? ` (\`${finding.where}\`)` : ''}`);
      if (finding.answer) lines.push(`  - Answer: \`${finding.answer}\``);
    }
    for (const [check, count] of shown) if (count > perCheckLimit) lines.push(`- [${check}] ${count - perCheckLimit} more in READINESS.json`);
  };
  section('You must decide', 'decide', 'Nothing: every decision the owner has to make is recorded.');
  section('You should fix', 'fix', 'Nothing.');
  section('FYI', 'fyi', 'Nothing.');
  lines.push('', '## Checks', '', '| Check | Status | What | Note |', '| --- | --- | --- | --- |');
  for (const check of report.checks) lines.push(`| ${check.id} | ${check.status} | ${check.name} | ${check.note ?? ''} |`);
  lines.push('');
  return lines.join('\n');
}

export interface ReadyResult {
  report: ReadinessReport;
  jsonPath: string;
  mdPath: string;
}

export async function runReadiness(dir: string): Promise<ReadyResult> {
  const brief = await loadBrief(dir);
  const f = new Findings();
  const notes: Partial<Record<CheckId, string>> = {};
  const precompiled = Boolean(brief.manifest.precompiled);

  checkSchemaProblems(f, brief);
  if (precompiled) await checkPrecompiled(f, brief, notes);
  else await checkSections(f, brief, notes);
  checkScope(f, brief.scope, brief.dir);
  checkConflicts(f, brief);
  checkFollowUps(f, brief);

  const blockers = f.list.filter((x) => x.severity === 'blocker').length;
  const warnings = f.list.filter((x) => x.severity === 'warning').length;
  const verdict: ReadinessVerdict = blockers > 0 ? 'not-ready' : warnings > 0 ? 'ready-with-warnings' : 'ready';
  const order = { decide: 0, fix: 1, fyi: 2 } as const;
  const severityOrder = { blocker: 0, warning: 1, info: 2 } as const;
  const findings = f.list
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => order[a.finding.group] - order[b.finding.group] || severityOrder[a.finding.severity] - severityOrder[b.finding.severity] || a.finding.check.localeCompare(b.finding.check) || a.index - b.index)
    .map(({ finding }) => finding);
  const report: ReadinessReport = {
    schemaVersion: 1,
    kind: 'readiness',
    verdict,
    briefHash: await computeBriefHash(brief.dir),
    checkedAt: new Date().toISOString(),
    mode: precompiled ? 'precompiled' : 'brief',
    counts: { blockers, warnings, info: f.list.length - blockers - warnings },
    checks: summarise(f, notes),
    findings,
  };
  const jsonPath = briefPath(brief.dir, BRIEF_PATHS.readinessJson);
  const mdPath = briefPath(brief.dir, BRIEF_PATHS.readinessMd);
  await writeJson(jsonPath, report);
  await writeFile(mdPath, renderReadinessMarkdown(report, brief), 'utf8');
  // brief.json's readiness block is outside the hash, so writing it keeps the verdict current.
  await writeJson(briefPath(brief.dir, BRIEF_PATHS.manifest), { ...brief.manifest, readiness: { verdict, briefHash: report.briefHash, checkedAt: report.checkedAt } });
  return { report, jsonPath, mdPath };
}

export interface ReadinessState {
  ok: boolean;
  verdict?: ReadinessVerdict;
  reason?: string;
}

/** Whether the brief has a ready (or ready-with-warnings) verdict for exactly its current content. */
export async function currentReadiness(dir: string): Promise<ReadinessState> {
  const file = briefPath(path.resolve(dir), BRIEF_PATHS.readinessJson);
  if (!isFile(file)) return { ok: false, reason: 'the brief has no readiness verdict yet: run kfb ready' };
  let report: ReadinessReport;
  try {
    report = await readJson<ReadinessReport>(file);
  } catch (error) {
    return { ok: false, reason: `${BRIEF_PATHS.readinessJson} is not readable: ${(error as Error).message}` };
  }
  const hash = await computeBriefHash(path.resolve(dir));
  if (report.briefHash !== hash) return { ok: false, verdict: report.verdict, reason: 'the readiness verdict is stale: the brief changed after kfb ready ran; run it again' };
  if (report.verdict !== 'ready' && report.verdict !== 'ready-with-warnings') {
    return { ok: false, verdict: report.verdict, reason: `the brief is ${report.verdict}: resolve readiness/READINESS.md (You must decide / You should fix) and run kfb ready again` };
  }
  return { ok: true, verdict: report.verdict };
}
