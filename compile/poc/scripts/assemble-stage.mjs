#!/usr/bin/env node
// Phase G - assemble one stage's directory under runs/<runId>/stages/<stageId>/.
//
// Three jobs, and the second is the one that is easy to get wrong:
//
//  1. COPY the design mirror, the copy sidecar and the location table into build_resources/.
//  2. CARRY DOCUMENTS FORWARD. Stages 03-06 are deltas: stage 04 adds a second channel and changes
//     nothing about content types, so its builder and its judge must still see the SAME
//     content-types.md stage 02 had. The benchmark's stage folders worked this way by being copies
//     of the finished previous stage; here the previous stage's documents are copied forward and
//     only the delta's own documents overwrite them.
//  3. WRITE stage-spec.json by merging what the model decided with what the crawl already knows.
//     The merge is deliberately lopsided: prefix, brand, source URL, channels, languages and the
//     whole route skeleton come from the deterministic side and CANNOT be overridden, because a
//     renamed route key breaks every lookup stages 03, 04 and 05 make. The model owns naming,
//     content types, taxonomies, Page Builder inventory and acceptance.

import { readFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { copyDir, ensureDir, exists, listFiles, readJson, writeJson, writeText } from './lib/io.mjs'
import { applySecondChannelDecision, readScopeDecisions, readSecondChannelRoutes, SECOND_CHANNEL_DIR } from './lib/scope.mjs'

/**
 * Canonical stage ids, from the merged stage manifest. These are both the `stageId` in
 * stage-spec.json and the folder name under `runs/<runId>/stages/`, and the harness, the gates and
 * this assembler must agree on them exactly - a stage the harness looks for under one name and
 * ingest wrote under another is an empty stage directory and a run that stops at 02.
 *
 * They are close to, but not the same as, the benchmark's folder names (`03-live_site_localization`,
 * `05-third_party_integrations`, `06-admin_site_localization`); the benchmark names are recorded
 * here only so a reader can line the two corpora up.
 */
export const STAGE_IDS = {
  '02': '02-brochure_site',
  '03': '03-localization',
  '04': '04-multi_channel',
  '05': '05-integrations',
  '06': '06-admin_localization',
  '07': '07-forms',
}

/** What the same stage is called in the devex benchmark, for cross-reference only. */
export const BENCHMARK_STAGE_FOLDERS = {
  '02': '02-brochure_site',
  '03': '03-live_site_localization',
  '04': '04-multi_channel',
  '05': '05-third_party_integrations',
  '06': '06-admin_site_localization',
}

const OPTIONS = {
  run: { describe: 'Run directory', required: true, placeholder: 'dir' },
  stage: { describe: 'Stage number: 02 to 07', required: true, placeholder: '02' },
  'out-root': { describe: 'Stage root (default <run>/stages)', placeholder: 'dir' },
  response: { describe: 'Spec-writer or stage-delta response JSON', placeholder: 'file' },
  previous: { describe: 'Stage number whose documents are carried forward', placeholder: '02' },
  profile: { describe: 'site-profile.json (default <run>/site-profile.json)', placeholder: 'file' },
  tokens: { describe: 'DESIGN-TOKENS.json copied into build_resources/html_design/ (default <run>/design/DESIGN-TOKENS.json)', placeholder: 'file' },
  skill: { describe: 'design-conventions SKILL.md to place at run level', placeholder: 'file' },
  'write-profile': { type: 'boolean', describe: 'Also (re)write site-profile.json and the run-level agent resources' },
}

const META = {
  usage: 'node ingest/scripts/assemble-stage.mjs --run <runDir> --stage 02 [--response <file>] [--previous 02]',
  description: 'Assemble one stage directory: build_resources, documents carried forward from the previous stage, and a merged stage-spec.json.',
  examples: [
    'node ingest/scripts/assemble-stage.mjs --run runs/r1 --stage 02 --response runs/r1/spec/responses/P4-spec-writer.json --write-profile',
    'node ingest/scripts/assemble-stage.mjs --run runs/r1 --stage 04 --previous 02 --response runs/r1/spec/responses/P5-04.json',
  ],
}

export async function assembleStage (options) {
  const run = resolve(options.run)
  const stageNumber = String(options.stage).padStart(2, '0')
  const stageId = STAGE_IDS[stageNumber]
  if (stageId === undefined) throw new Error(`--stage must be one of ${Object.keys(STAGE_IDS).join(', ')}, got "${options.stage}"`)
  const outRoot = options.outRoot ?? join(run, 'stages')
  const stageDir = join(outRoot, stageId)
  const resources = join(stageDir, 'build_resources')
  const warnings = []

  const profile = await readJson(options.profile ?? join(run, 'site-profile.json'))
  const response = options.response === undefined ? {} : await readResponse(resolve(options.response))
  const routeSkeleton = await readJson(join(run, 'spec', 'fragments', 'routes.json'))

  // ---- 1. carry the previous stage forward ------------------------------------------------------
  let carriedDocs = []
  if (options.previous !== undefined) {
    const previousId = STAGE_IDS[String(options.previous).padStart(2, '0')]
    const previousResources = join(outRoot, previousId, 'build_resources')
    if (!(await exists(previousResources))) {
      throw new Error(`--previous ${options.previous} names ${previousId}, but ${previousResources} does not exist; assemble it first`)
    }
    await copyDir(previousResources, resources)
    carriedDocs = await listFiles(join(resources, 'content_model'), { extension: '.md' })
  } else {
    // ---- 2. or build it from the mirror ---------------------------------------------------------
    await copyDir(join(run, 'out', 'html_design'), join(resources, 'html_design'))
    await copyDir(join(run, 'out', 'build_resources', 'content_source'), join(resources, 'content_source'))
    const locations = join(run, 'out', 'locations.json')
    if (await exists(locations)) {
      await writeJson(join(resources, 'locations.json'), await readJson(locations))
    }
  }

  // The design gate's token bar reads DESIGN-TOKENS.json from inside build_resources, so every
  // stage carries its own copy - including the stages assembled by carrying the previous one
  // forward, where a stale copy would silently grade a later stage against earlier tokens.
  const tokensPath = options.tokens ?? join(run, 'design', 'DESIGN-TOKENS.json')
  if (await exists(tokensPath)) {
    await writeJson(join(resources, 'html_design', 'DESIGN-TOKENS.json'), await readJson(tokensPath))
  } else {
    warnings.push(`no DESIGN-TOKENS.json at ${tokensPath}; the design gate's token bar (font stacks, top colours, container width) has nothing to compare against and will skip`)
  }

  // ---- 3. the stage's own documents --------------------------------------------------------------
  const written = []
  for (const [name, markdown] of Object.entries(response.documents ?? {})) {
    const file = basename(name).endsWith('.md') ? basename(name) : `${basename(name)}.md`
    await writeText(join(resources, 'content_model', file), await expandIncludes(markdown, join(run, 'spec', 'fragments'), warnings))
    written.push(file)
  }

  // ---- 4. stage-spec.json -------------------------------------------------------------------------
  const contentSourceFiles = await listFiles(join(resources, 'content_source'), { extension: '.md' })
  const spec = mergeStageSpec({
    stageId,
    stageNumber,
    profile,
    routeSkeleton,
    proposed: response.stageSpec ?? {},
    carriedDocs,
    writtenDocs: written,
    contentSourcePageCount: contentSourceFiles.length,
    previousStageNumber: options.previous === undefined ? undefined : String(options.previous).padStart(2, '0'),
    warnings,
  })
  // A theme toggle is built only when the source has one (eventsite got one it never had). A mirror made before
  // behaviours were recorded leaves the field out, and the builder then decides from the design files.
  const themeToggle = themeToggleOf(await readJson(join(resources, 'html_design', 'DESIGN-PAGE-MAP.json'), undefined).catch(() => undefined))
  if (themeToggle !== undefined) spec.themeToggle = themeToggle
  if (stageNumber === '04') {
    const decisions = await readScopeDecisions(run)
    const added = applySecondChannelDecision(spec, decisions, await readSecondChannelRoutes(run), warnings)
    if (added.length > 0) {
      // The crawled property's mirror and copy travel with the stage, under their own folder so the mirror's
      // relative asset links still resolve; later stages carry them forward with everything else.
      await copyDir(join(run, SECOND_CHANNEL_DIR, 'out', 'html_design'), join(resources, 'html_design', SECOND_CHANNEL_DIR))
      await copyDir(join(run, SECOND_CHANNEL_DIR, 'out', 'build_resources', 'content_source'), join(resources, 'content_source', SECOND_CHANNEL_DIR))
      spec.contentSource = { ...spec.contentSource, pageCount: (await listFiles(join(resources, 'content_source'), { extension: '.md' })).length }
      const representatives = deriveDesignFiles(added).filter((entry) => !spec.designFiles.some((existing) => existing.file === entry.file))
      spec.designFiles = [...spec.designFiles.slice(0, Math.max(4, 8 - representatives.length)), ...representatives].slice(0, 8)
      spec.expected = buildExpected(spec.routes, spec.channels, spec.languages, response.stageSpec ?? {})
      spec.notes = [...spec.notes, `The second channel's ${added.length} page(s) come from the owner-confirmed crawl of ${decisions.secondChannel.url}; its design is html_design/${SECOND_CHANNEL_DIR}/ (assets in its own ASSET-MANIFEST.json) and its copy content_source/${SECOND_CHANNEL_DIR}/.`]
    }
  }
  await writeJson(join(stageDir, 'stage-spec.json'), spec)

  // ---- 5. run-level resources ----------------------------------------------------------------------
  if (options.writeProfile === true) {
    await ensureDir(join(run, 'agent-resources', 'design-conventions'))
    if (options.skill !== undefined && await exists(options.skill)) {
      await writeText(join(run, 'agent-resources', 'design-conventions', 'SKILL.md'), await readFile(resolve(options.skill), 'utf8'))
    } else {
      warnings.push('no design-conventions SKILL.md was placed at run level; step 01 will have nothing to copy into the workspace')
    }
  }

  return { stageId, stageDir, spec, written, carriedDocs, warnings }
}

/**
 * Expand `<!-- include: <fragment> -->` against `spec/fragments/`.
 *
 * A real session receives the fragments inside its prompt and pastes them into its answer, so its
 * documents contain no includes. A CHECKED-IN sample cannot: the tree and the page table are
 * generated per run, and a sample that hard-coded them would be describing a crawl that did not
 * happen. The include keeps the offline path honest - the sample ships the prose, the run supplies
 * the generated tables - and an unresolvable include is reported rather than left in the document.
 */
export async function expandIncludes (markdown, fragmentDir, warnings = []) {
  const includes = [...markdown.matchAll(/^[ \t]*<!--[ \t]*include:[ \t]*([A-Za-z0-9._-]+)[ \t]*-->[ \t]*$/gm)]
  let result = markdown
  for (const match of includes) {
    const path = join(fragmentDir, match[1])
    if (!(await exists(path))) {
      warnings.push(`a document includes the fragment "${match[1]}", which is not in ${fragmentDir}; the include was left in place rather than silently dropped`)
      continue
    }
    result = result.replace(match[0], (await readFile(path, 'utf8')).trimEnd())
  }
  return result
}

/**
 * A spec-writer response, as either a single JSON file or a directory.
 *
 * The directory form - `documents/*.md` beside `stageSpec.json` - exists because the JSON form puts
 * six markdown documents inside JSON string literals, where nobody can read or review them. A real
 * session's answer is unpacked into this shape for the same reason.
 */
export async function readResponse (path) {
  const asDirectory = join(path, 'stageSpec.json')
  if (await exists(asDirectory)) {
    const documents = {}
    for (const file of await listFiles(join(path, 'documents'), { extension: '.md' })) {
      documents[file] = await readFile(join(path, 'documents', file), 'utf8')
    }
    return { documents, stageSpec: await readJson(asDirectory) }
  }
  return readJson(path)
}

/**
 * Merge the model's proposal with the crawl's facts.
 *
 * Lopsided on purpose. Everything the crawl established - identity, structure, routing, paths,
 * design files, copy bindings - is authoritative and silently overrides the proposal. Everything
 * that is a modelling judgement - type names, taxonomies, Page Builder inventory, acceptance
 * wording, counts - comes from the proposal. The asymmetry is the point: a model that renames one
 * route key produces a spec that is internally consistent and breaks stage 03.
 */
export function mergeStageSpec ({
  stageId, stageNumber, profile, routeSkeleton, proposed, carriedDocs, writtenDocs,
  contentSourcePageCount, previousStageNumber, warnings,
}) {
  const languages = profile.languages ?? [{ culture: profile.primaryLanguage, isPrimary: true, source: 'primary' }]
  const stageLanguages = stageNumber === '02'
    ? languages.filter((language) => language.isPrimary === true)
    : languages

  const authoritativeRoutes = (routeSkeleton.routes ?? []).map((route) => {
    const proposal = (proposed.routes ?? []).find((entry) => entry.routeKey === route.routeKey)
    // A stage DELTA restates no routes at all, by design - that is what makes it a delta. Warning
    // per route there would print thirteen lines of noise on every stage from 03 on and train the
    // reader to skip the warnings that matter. Warn only when the model listed SOME routes and
    // missed one, which is a real omission.
    if (proposal === undefined && (proposed.routes ?? []).length > 0) {
      warnings.push(`the model's proposal has no entry for route "${route.routeKey}"; its page type and template stay as derived`)
    }
    const variants = {}
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (!stageLanguages.some((language) => language.culture === culture)) continue
      const proposedVariant = proposal?.variants?.[culture] ?? {}
      variants[culture] = {
        // Paths, slugs and design files are observations; a title is a naming decision.
        path: variant.path,
        slug: variant.slug,
        designFile: variant.designFile,
        sourceUrl: variant.sourceUrl,
        contentSource: variant.contentSource,
        title: proposedVariant.title ?? variant.title,
        ...(culture === profile.primaryLanguage ? {} : { mode: 'port' }),
      }
      for (const key of Object.keys(variants[culture])) {
        if (variants[culture][key] === undefined) delete variants[culture][key]
      }
    }
    // A language in scope that this route has no crawled variant for still needs a page: stage 03's
    // rule is that EVERY route gets a variant in every channel language. Ingest cannot invent the
    // copy, so the variant is emitted with `mode: "translate"` - which is what tells the builder to
    // machine-translate it and flag it for review, rather than quietly building twelve pages when
    // the spec called for thirteen.
    for (const language of stageLanguages) {
      if (variants[language.culture] !== undefined) continue
      const primary = variants[profile.primaryLanguage] ?? route.variants?.[profile.primaryLanguage]
      if (primary === undefined) continue
      // The site's own prefix when the crawl saw one (write-site-profile records it), else the language code.
      const prefix = language.pathPrefix ?? `/${language.culture.split('-')[0].toLowerCase()}`
      variants[language.culture] = {
        path: primary.path === '/' ? `${prefix}/` : `${prefix}${primary.path}`,
        slug: primary.slug,
        title: proposal?.variants?.[language.culture]?.title ?? primary.title,
        mode: 'translate',
      }
      for (const key of Object.keys(variants[language.culture])) {
        if (variants[language.culture][key] === undefined) delete variants[language.culture][key]
      }
    }
    return {
      routeKey: route.routeKey,
      archetype: route.archetype,
      channel: route.channel,
      pageType: proposal?.pageType ?? route.pageType,
      template: proposal?.template ?? route.template,
      parentRouteKey: route.parentRouteKey,
      navOrder: route.navOrder,
      inSitemap: route.container === true ? false : (proposal?.inSitemap ?? route.inSitemap),
      container: route.container,
      variants,
    }
  })

  const channels = [{
    codeName: routeSkeleton.channel.codeName,
    displayName: routeSkeleton.channel.displayName,
    portRole: 'primary',
    primaryLanguage: profile.primaryLanguage,
    languages: stageLanguages.map((language) => language.culture),
    ...(profile.domainHint === undefined ? {} : { domainHint: profile.domainHint }),
  }]
  if (stageNumber === '04' && proposed.secondChannel !== undefined) {
    channels.push({
      codeName: proposed.secondChannel.codeName,
      displayName: proposed.secondChannel.displayName ?? proposed.secondChannel.codeName,
      portRole: 'secondary',
      primaryLanguage: proposed.secondChannel.primaryLanguage ?? profile.primaryLanguage,
      languages: proposed.secondChannel.languages ?? [profile.primaryLanguage],
    })
  }

  // Stage 04's second channel serves its own page items. They are the SAME pages - same route key,
  // same archetype, same page type - on a different channel, which is exactly what makes the reuse
  // ratio measurable. Without them `expected.pageItemsPerChannel` reports zero for a channel the
  // acceptance checks say has nine pages.
  if (stageNumber === '04' && proposed.secondChannel !== undefined) {
    const second = channels[1]
    const byRouteKey = new Map(authoritativeRoutes.map((route) => [route.routeKey, route]))
    for (const page of proposed.secondChannel.reuse?.pages ?? []) {
      const primary = byRouteKey.get(page.routeKey)
      if (primary === undefined) {
        warnings.push(`the second channel's reuse plan names route "${page.routeKey}", which is not in the primary channel's tree; it was skipped`)
        continue
      }
      authoritativeRoutes.push({
        ...primary,
        channel: second.codeName,
        navOrder: primary.navOrder,
        variants: Object.fromEntries(Object.entries(primary.variants)
          .filter(([culture]) => second.languages.includes(culture))
          .map(([culture, variant]) => [culture, { ...variant, source: page.source }])),
      })
    }
  }

  const documents = uniqueOrdered([...(proposed.contentModelDocs ?? []), ...writtenDocs, ...carriedDocs])
  const designFiles = (proposed.designFiles ?? deriveDesignFiles(authoritativeRoutes)).slice(0, 8)

  const spec = {
    schemaVersion: 1,
    stageId,
    stageNumber,
    enabled: proposed.enabled ?? true,
    ...(proposed.disabledReason === undefined ? {} : { disabledReason: proposed.disabledReason }),
    prefix: profile.prefix,
    brand: profile.brand,
    sourceUrl: profile.sourceUrl,
    primaryLanguage: profile.primaryLanguage,
    languages: stageLanguages,
    channels,
    reusableSchemas: proposed.reusableSchemas ?? [`${profile.prefix}.SEOFields`, `${profile.prefix}.TeaserFields`],
    contentTypes: proposed.contentTypes ?? [],
    taxonomies: proposed.taxonomies ?? [],
    routes: authoritativeRoutes,
    ...(proposed.pageBuilder === undefined ? {} : { pageBuilder: normalisePageBuilder(proposed.pageBuilder) }),
    designFiles,
    contentModelDocs: documents,
    contentSource: { dir: 'content_source', pageCount: contentSourcePageCount },
    acceptance: renumberAcceptance(proposed.acceptance ?? [], stageNumber),
    expected: buildExpected(authoritativeRoutes, channels, stageLanguages, proposed),
    invariantsFromPreviousStages: (proposed.invariantsFromPreviousStages ?? []).slice(0, 10),
    notes: proposed.notes ?? [],
  }

  if (previousStageNumber !== undefined && spec.invariantsFromPreviousStages.length === 0) {
    warnings.push(`stage ${stageNumber} carries no invariants from stage ${previousStageNumber}; nothing stops it regressing what the earlier stage proved`)
  }

  // Stage-specific blocks, only where the schema expects them.
  if (stageNumber === '03' || stageNumber === '06') {
    const derived = {
      enabled: stageLanguages.length > 1,
      mode: stageLanguages.length > 1 ? (profile.localizationMode ?? 'translate') : 'none',
      slugPolicy: profile.slugPolicy ?? 'containers-only',
      languages: stageLanguages.filter((language) => language.isPrimary !== true).map((language) => language.culture),
    }
    // The model's block over the derived one: councilsite's stage 03 answer left out the required `mode` and failed the check.
    spec.localization = { ...derived, ...(proposed.localization ?? {}) }
    if (!['port', 'translate', 'none'].includes(spec.localization.mode)) {
      if (proposed.localization?.mode !== undefined) warnings.push(`localization.mode "${proposed.localization.mode}" is not in the schema's vocabulary; read as "${derived.mode}"`)
      spec.localization.mode = derived.mode
    }
    if (typeof spec.localization.enabled !== 'boolean') spec.localization.enabled = derived.enabled
    spec.localization.slugPolicy = normaliseSlugPolicy(spec.localization.slugPolicy, profile.slugPolicy, warnings)
    if (spec.localization.enabled === false && spec.disabledReason === undefined) {
      spec.enabled = false
      spec.disabledReason = 'no additional language was requested or detected, so there is nothing to localize'
    }
  }
  if (stageNumber === '04' && proposed.secondChannel !== undefined) spec.secondChannel = proposed.secondChannel
  if (stageNumber === '05' || stageNumber === '06') {
    spec.search = proposed.search ?? {
      enabled: true,
      scope: profile.searchScope ?? 'all-pages',
      ...(profile.listingFamily === undefined ? {} : { listingFamily: profile.listingFamily }),
      seedTerms: profile.seedTerms ?? deriveSeedTerms(authoritativeRoutes, profile),
    }
    spec.locations = normaliseLocations(proposed.locations ?? profile.locations ?? [], spec, warnings)
  }
  if (stageNumber === '06') {
    spec.adminLocalization = proposed.adminLocalization ?? {
      tierA: true,
      tierB: { enabled: stageLanguages.length > 1, languages: stageLanguages.filter((language) => language.isPrimary !== true).map((language) => language.culture) },
    }
    // Tier A is always in scope, so stage 06 never disables itself the way stage 03 does.
    spec.enabled = proposed.enabled ?? true
    delete spec.disabledReason
  }
  if (stageNumber === '07') {
    spec.forms = proposed.forms ?? { items: [], notifications: 'placeholder', followUps: [], external: [] }
    if (spec.forms.items.length === 0 && spec.enabled) {
      spec.enabled = false
      spec.disabledReason = 'no data-entry form was found on the captured pages'
    }
  }
  return spec
}

function buildExpected (routes, channels, languages, proposed) {
  const pageItemsPerChannel = {}
  const routesPerChannelLanguage = {}
  for (const channel of channels) {
    pageItemsPerChannel[channel.codeName] = routes.filter((route) => route.channel === channel.codeName).length
    for (const culture of channel.languages) {
      routesPerChannelLanguage[`${channel.codeName}:${culture}`] =
        routes.filter((route) => route.channel === channel.codeName && route.variants?.[culture] !== undefined).length
    }
  }
  return {
    pageItemsPerChannel,
    routesPerChannelLanguage,
    ...(proposed.expected?.reusableItemsMin === undefined ? {} : { reusableItemsMin: proposed.expected.reusableItemsMin }),
    contentTypeCodeNames: (proposed.contentTypes ?? []).filter((type) => type.kind !== 'schema').map((type) => type.codeName),
    taxonomyCodeNames: (proposed.taxonomies ?? []).map((taxonomy) => taxonomy.codeName),
  }
}

/**
 * The schema's two severities from whatever word the model chose. councilsite's stage 04 answer used "major", which
 * failed the preflight; anything that is not plainly minor stays a blocker.
 */
export function acceptanceSeverity (value) {
  const word = String(value ?? '').trim().toLowerCase()
  return ['minor', 'low', 'info', 'informational', 'nice-to-have', 'optional', 'trivial'].includes(word) ? 'minor' : 'blocker'
}

/** Renumber acceptance ids into A-<stage>-NN, in the order the model gave them. */
function renumberAcceptance (items, stageNumber) {
  return items.map((item, index) => {
    const entry = {
      ...item,
      id: `A-${stageNumber}-${String(index + 1).padStart(2, '0')}`,
      severity: acceptanceSeverity(item.severity),
    }
    // The schema types `check` as a string; a model writes `null` for the gates that have none.
    if (typeof entry.check !== 'string' || entry.check.trim() === '') delete entry.check
    return entry
  })
}

/**
 * Page Builder registrations as the schema wants them: objects with a `codeName`. A model that was shown
 * empty arrays answers with bare identifier strings, and the preflight then fails every entry.
 */
/**
 * The schema's slug policy vocabulary. A model answers in prose (portalsite: "per-language" for a site that translates
 * every slug); a synonym folds into the schema value, anything else falls back to the profile's policy, and either
 * case is recorded so the reader knows the value was not the model's word.
 */
export function normaliseSlugPolicy (value, fallback = 'containers-only', warnings = []) {
  const allowed = ['containers-only', 'all', 'none']
  const text = String(value ?? '').trim().toLowerCase()
  if (allowed.includes(text)) return text
  const synonyms = {
    'per-language': 'all', 'per-locale': 'all', translated: 'all', translate: 'all', 'translate-all': 'all', 'all-segments': 'all',
    localized: 'all', localised: 'all', containers: 'containers-only', container: 'containers-only', 'containers-and-leaves': 'all',
    keep: 'none', source: 'none', unchanged: 'none', same: 'none', shared: 'none',
  }
  const folded = synonyms[text]
  const result = folded ?? (allowed.includes(fallback) ? fallback : 'containers-only')
  warnings.push(`localization.slugPolicy "${value}" is not in the schema's vocabulary (${allowed.join(', ')}); ${folded === undefined ? 'replaced by the profile\'s' : 'read as'} "${result}"`)
  return result
}

export function normalisePageBuilder (pageBuilder) {
  if (pageBuilder === null || typeof pageBuilder !== 'object' || Array.isArray(pageBuilder)) return pageBuilder
  const asObject = (entry) => {
    if (typeof entry === 'string') return { codeName: entry }
    if (entry !== null && typeof entry === 'object' && entry.codeName === undefined) {
      const codeName = entry.identifier ?? entry.name ?? entry.id
      return codeName === undefined ? entry : { codeName, ...entry }
    }
    return entry
  }
  const normalised = { ...pageBuilder }
  for (const key of ['templates', 'sections', 'widgets']) {
    if (Array.isArray(pageBuilder[key])) normalised[key] = pageBuilder[key].map(asObject)
  }
  return normalised
}

/**
 * `locations` is an array of records. A stage delta with nothing to map tends to answer with an object
 * carrying a `disabledReason`; that reason is worth keeping, in `notes`, and the array becomes empty.
 */
export function normaliseLocations (value, spec, warnings) {
  if (Array.isArray(value)) return value.map(withoutUnknowns)
  if (value === null || typeof value !== 'object') return []
  const nested = ['items', 'locations', 'records'].map((key) => value[key]).find((candidate) => Array.isArray(candidate))
  if (nested !== undefined) return nested.map(withoutUnknowns)
  const reason = value.disabledReason ?? value.reason ?? value.note
  if (typeof reason === 'string' && reason.trim() !== '') {
    spec.notes = [...(spec.notes ?? []), `locations: ${reason.trim()}`]
  }
  warnings.push('the model gave `locations` as an object; it was replaced by an empty array and its reason kept in notes')
  return []
}

/**
 * An unknown address, confidence or channel list is an absent key, not null: the schema types them as strings and
 * arrays (eventsite: a JSON-LD Place with a name and no address failed preflight). Coordinates may be null.
 */
function withoutUnknowns (location) {
  if (location === null || typeof location !== 'object') return location
  return Object.fromEntries(Object.entries(location).filter(([key, entry]) => entry !== null || key === 'lat' || key === 'lng'))
}

/** Whether the source has a theme toggle, from DESIGN-PAGE-MAP.json `behaviours`; undefined for a map without them. */
export function themeToggleOf (pageMap) {
  return Array.isArray(pageMap?.behaviours) ? pageMap.behaviours.includes('theme-toggle') : undefined
}

/** One representative per archetype, capped at eight. */
export function deriveDesignFiles (routes) {
  const byArchetype = new Map()
  for (const route of routes) {
    const file = Object.values(route.variants ?? {})[0]?.designFile
    if (file === undefined || byArchetype.has(route.archetype)) continue
    byArchetype.set(route.archetype, { archetype: route.archetype, file })
  }
  return [...byArchetype.values()].slice(0, 8)
}

/**
 * Seed terms for the smoke gate's `/search?q=...` assertion. They have to be words the site
 * actually contains, or the gate fails on a correct search implementation.
 */
function deriveSeedTerms (routes, profile) {
  const words = new Set()
  const brandWord = String(profile.brand ?? '').split(/\s+/)[0]
  if (brandWord.length > 2) words.add(brandWord.toLowerCase())
  for (const route of routes) {
    for (const variant of Object.values(route.variants ?? {})) {
      for (const word of String(variant.title ?? '').toLowerCase().split(/[^a-z0-9]+/)) {
        if (word.length >= 5) words.add(word)
        if (words.size >= 5) break
      }
    }
  }
  return [...words].slice(0, 5)
}

function uniqueOrdered (values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value !== ''))]
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  const result = await assembleStage(options)
  process.stdout.write(`${JSON.stringify({
    ok: true,
    kind: 'assemble-summary',
    stageId: result.stageId,
    stageDir: result.stageDir,
    routes: result.spec.routes.length,
    documents: result.spec.contentModelDocs,
    written: result.written,
    carried: result.carriedDocs.filter((doc) => !result.written.includes(doc)),
    acceptance: result.spec.acceptance.length,
    enabled: result.spec.enabled,
    warnings: result.warnings,
  })}\n`)
  return 0
}

if (isMain(import.meta.url)) await runMain(main)
