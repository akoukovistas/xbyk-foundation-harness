#!/usr/bin/env node
// Phase H - the preflight gate over one stage's build_resources + stage-spec.json.
//
// This is the last thing that runs before a stage's inputs are handed to a paid builder session,
// and it exists because every failure it catches is silent at the next step and expensive:
//
//  - A DANGLING DESIGN REFERENCE. The mirror drops an asset over budget; a design page still points
//    at it; the builder authors an item around an image that does not exist.
//  - A DOC SET OVER BUDGET. The judge inlines every content_model document the spec names. Past
//    about 1,200 lines the judge's own reasoning budget goes on reading, and its verdicts get worse
//    in a way nothing reports.
//  - PROMPT/JUDGE ASYMMETRY. The benchmark's 05 stage shipped a prompt that never mentioned
//    `content_model` while the judge graded eight documents from it. The builder could not have
//    passed. The symmetry lint makes that shape impossible.
//  - EXEMPLAR CONTAMINATION. A spec that says `AMC.ModelPage` for a haulage company copied the
//    example. It is well-formed, internally consistent and completely wrong, and no other check
//    would notice.
//
// Exit codes: 0 pass, 1 at least one blocker, 2 the check could not run.

import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { EXIT, countLines, exitCodeFor, fail, findContamination, isExemplarItself, makeCheck, renderFindings, summarise, warn } from './lib/checks.mjs'
import { exists, listFiles, readJson, writeJson } from './lib/io.mjs'
import { unsupportedKeywords, validate } from './lib/schema.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_SCHEMA = resolve(HERE, '..', 'stage-spec.schema.json')

const OPTIONS = {
  stage: { describe: 'Stage directory holding stage-spec.json and build_resources/', placeholder: 'dir' },
  spec: { describe: 'stage-spec.json path (default <stage>/stage-spec.json)', placeholder: 'file' },
  resources: { describe: 'build_resources directory (default <stage>/build_resources)', placeholder: 'dir' },
  schema: { describe: 'JSON Schema to validate against', placeholder: 'file' },
  prompt: { type: 'list', describe: 'A rendered prompt to symmetry-lint (repeatable)', placeholder: 'file' },
  out: { describe: 'CHECKS.json output path', placeholder: 'file' },
  'max-doc-lines': { type: 'number', describe: 'Line cap across every document the spec names', default: 1200 },
  'min-acceptance': { type: 'number', describe: 'Minimum acceptance checks', default: 10 },
  quiet: { type: 'boolean', describe: 'Print only the JSON summary' },
}

const META = {
  usage: 'node ingest/scripts/check-build-resources.mjs --stage <stageDir> [--prompt <file>]',
  description: 'Preflight one stage: schema, semantics the schema cannot express, doc-set budget, asset references, prompt symmetry and exemplar contamination.',
  examples: [
    'node ingest/scripts/check-build-resources.mjs --stage runs/r1/stages/02-brochure_site',
    'node ingest/scripts/check-build-resources.mjs --stage ingest/test/golden/amc-02 --spec ingest/test/golden/amc-02/stage-spec.json --resources ingest/test/golden/amc-02 --prompt ingest/test/golden/amc-02/prompt.md',
  ],
}

export async function checkBuildResources (options) {
  const stageDir = options.stage === undefined ? undefined : resolve(options.stage)
  const specPath = options.spec ?? (stageDir === undefined ? undefined : join(stageDir, 'stage-spec.json'))
  const resourcesDir = options.resources ?? (stageDir === undefined ? undefined : join(stageDir, 'build_resources'))
  if (specPath === undefined || resourcesDir === undefined) {
    throw new Error('--stage (or both --spec and --resources) is required')
  }

  const checks = []
  let spec
  try {
    spec = await readJson(specPath)
  } catch (error) {
    const check = makeCheck('spec-readable', 'stage-spec.json is readable JSON')
    fail(check, 'stage-spec.json parses', `${specPath}: ${error instanceof Error ? error.message : String(error)}`, `node -e "JSON.parse(require('fs').readFileSync('${specPath.replaceAll('\\', '/')}','utf8'))"`)
    return { report: summarise([check], { command: META.usage }), spec: undefined }
  }

  checks.push(await checkSchema(spec, options))
  checks.push(checkRouteSemantics(spec))
  checks.push(checkExpectedCounts(spec))
  checks.push(checkAcceptanceShape(spec, options))
  checks.push(await checkDocuments(spec, resourcesDir, options))
  checks.push(await checkDesignReferences(spec, resourcesDir))
  checks.push(await checkContentSource(spec, resourcesDir))
  checks.push(await checkPromptSymmetry(spec, resourcesDir, options))
  checks.push(await checkContamination(spec, resourcesDir, options))

  return { report: summarise(checks, { stageId: spec.stageId, command: META.usage }), spec }
}

// ---------------------------------------------------------------------------------------------

async function checkSchema (spec, options) {
  const check = makeCheck('schema', 'stage-spec.json validates against ingest/stage-spec.schema.json')
  const schemaPath = options.schema ?? DEFAULT_SCHEMA
  let schema
  try {
    schema = await readJson(schemaPath)
  } catch (error) {
    fail(check, 'the schema is readable', `${schemaPath}: ${error instanceof Error ? error.message : String(error)}`)
    return check
  }
  // A schema that grew a keyword the validator does not implement would pass everything silently.
  const unsupported = unsupportedKeywords(schema)
  if (unsupported.length > 0) {
    fail(check, 'every schema keyword is implemented by the validator',
      `lib/schema.mjs does not implement: ${unsupported.slice(0, 8).join(', ')}. Unimplemented keywords are not checked, so this spec is only partly validated.`,
      'node --test ingest/test/checks.test.mjs')
  }
  const result = validate(spec, schema)
  for (const error of result.errors.slice(0, 40)) {
    fail(check, 'stage-spec.json matches the schema', `${error.path}: ${error.message}`,
      `node ingest/scripts/check-build-resources.mjs --spec <spec> --resources <dir>`)
  }
  if (result.errors.length > 40) check.notes.push(`${result.errors.length - 40} further schema error(s) not listed`)
  return check
}

/** The semantics BUILD-RESOURCES-CONTRACT.md section 2 states and the schema cannot express. */
export function checkRouteSemantics (spec) {
  const check = makeCheck('routes', 'route identity, tree and variants are coherent')
  const routes = spec.routes ?? []
  // Uniqueness is per (channel, routeKey). The contract says both "unique per stage" and
  // "identical across channels that serve the same page", which cannot both hold literally: a
  // route entry carries one channel, so a page on two channels is two entries with one key. See
  // claude-local-artifacts/research/contract-issues-ingest.md item 1.
  const keys = new Map()
  const byKey = new Map()
  for (const route of routes) {
    const pair = `${route.channel}\u0000${route.routeKey}`
    if (keys.has(pair)) {
      fail(check, 'routeKey is unique per channel',
        `"${route.routeKey}" appears twice on channel ${route.channel} (${keys.get(pair)} and ${route.pageType}). SEORouteKey is the join every later stage uses; two pages sharing one make stage 03's hreflang and stage 04's reuse map ambiguous.`)
    }
    keys.set(pair, route.pageType)
    const twin = byKey.get(route.routeKey)
    if (twin !== undefined && (twin.archetype !== route.archetype || twin.pageType !== route.pageType)) {
      fail(check, 'a route key means the same page on every channel',
        `"${route.routeKey}" is ${twin.pageType}/${twin.archetype} on ${twin.channel} and ${route.pageType}/${route.archetype} on ${route.channel}. A shared route key is the claim that these are the same page; if they are not, they need different keys.`)
    }
    if (twin === undefined) byKey.set(route.routeKey, route)
  }

  const channelCodes = new Set((spec.channels ?? []).map((channel) => channel.codeName))
  const languageSet = new Set((spec.languages ?? []).map((language) => language.culture))
  for (const route of routes) {
    if (!channelCodes.has(route.channel)) {
      fail(check, 'every route names a declared channel', `route "${route.routeKey}" is on channel "${route.channel}", which is not in channels[] (${[...channelCodes].join(', ') || 'none'})`)
    }
    if (route.parentRouteKey !== null && route.parentRouteKey !== undefined && !keys.has(`${route.channel}\u0000${route.parentRouteKey}`)) {
      fail(check, 'parentRouteKey resolves to a route in this stage',
        `route "${route.routeKey}" on ${route.channel} claims parent "${route.parentRouteKey}", which does not exist on that channel. A page cannot be created under a parent that is not in its own channel's tree.`)
    }
    for (const culture of Object.keys(route.variants ?? {})) {
      if (!languageSet.has(culture)) {
        fail(check, 'variant cultures are declared in languages[]', `route "${route.routeKey}" has a "${culture}" variant but languages[] holds ${[...languageSet].join(', ')}`)
      }
    }
    const primaryVariant = route.variants?.[spec.primaryLanguage]
    if (primaryVariant === undefined) {
      fail(check, 'every route has a variant in the primary language', `route "${route.routeKey}" has no ${spec.primaryLanguage} variant`)
    } else if (primaryVariant.path !== '/' && spec.primaryLanguage !== undefined) {
      const prefix = `/${spec.primaryLanguage.split('-')[0]}/`
      if (primaryVariant.path.startsWith(prefix)) {
        fail(check, 'the primary language carries no URL path prefix',
          `route "${route.routeKey}" serves the primary language at "${primaryVariant.path}". The primary culture is served at the root; a prefix there breaks every canonical and hreflang assertion the smoke gate makes.`)
      }
    }
    if (route.container === true && route.inSitemap === true) {
      warn(check, 'a container is excluded from the sitemap',
        `route "${route.routeKey}" is a container but inSitemap is true. A node nothing links to, advertised in the sitemap, is a page the smoke gate will then demand a unique title for.`)
    }
  }

  // Paths must be unique per channel and language, or two pages resolve to one URL.
  const seenPaths = new Map()
  for (const route of routes) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      const key = `${route.channel}\u0000${culture}\u0000${variant.path}`
      if (seenPaths.has(key)) {
        fail(check, 'one URL per channel and language', `"${variant.path}" is claimed by both "${seenPaths.get(key)}" and "${route.routeKey}" on ${route.channel}/${culture}`)
      }
      seenPaths.set(key, route.routeKey)
    }
  }

  const primaryLanguages = (spec.languages ?? []).filter((language) => language.isPrimary === true)
  if (primaryLanguages.length !== 1) {
    fail(check, 'exactly one language is primary', `languages[] marks ${primaryLanguages.length} as primary`)
  } else if (primaryLanguages[0].culture !== spec.primaryLanguage) {
    fail(check, 'primaryLanguage matches the language marked primary', `primaryLanguage is "${spec.primaryLanguage}" but languages[] marks "${primaryLanguages[0].culture}"`)
  }
  return check
}

/** `expected` is what the ci-xml gate asserts, so it must agree with `routes` before a run starts. */
export function checkExpectedCounts (spec) {
  const check = makeCheck('expected', 'expected counts agree with routes and content types')
  const routes = spec.routes ?? []
  for (const [channel, expected] of Object.entries(spec.expected?.pageItemsPerChannel ?? {})) {
    const actual = routes.filter((route) => route.channel === channel).length
    if (actual !== expected) {
      fail(check, 'expected.pageItemsPerChannel equals the route count',
        `channel ${channel}: expected ${expected} page items, routes[] holds ${actual}. The ci-xml gate asserts the expected number, so a run would fail on a spec that contradicts itself.`)
    }
  }
  for (const [key, expected] of Object.entries(spec.expected?.routesPerChannelLanguage ?? {})) {
    const [channel, culture] = key.split(':')
    const actual = routes.filter((route) => route.channel === channel && route.variants?.[culture] !== undefined).length
    if (actual !== expected) {
      fail(check, 'expected.routesPerChannelLanguage equals the variant count',
        `${key}: expected ${expected}, routes[] holds ${actual}`)
    }
  }
  const declared = new Set((spec.contentTypes ?? []).map((type) => type.codeName))
  for (const codeName of spec.expected?.contentTypeCodeNames ?? []) {
    if (!declared.has(codeName)) {
      fail(check, 'every expected content type is declared', `expected.contentTypeCodeNames names "${codeName}", which is not in contentTypes[]`)
    }
  }
  for (const codeName of spec.expected?.taxonomyCodeNames ?? []) {
    if (!(spec.taxonomies ?? []).some((taxonomy) => taxonomy.codeName === codeName)) {
      fail(check, 'every expected taxonomy is declared', `expected.taxonomyCodeNames names "${codeName}", which is not in taxonomies[]`)
    }
  }
  const pageTypes = new Set((spec.contentTypes ?? []).filter((type) => type.kind === 'page').map((type) => type.codeName))
  if (pageTypes.size > 0) {
    for (const route of routes) {
      if (!pageTypes.has(route.pageType)) {
        fail(check, 'every route uses a declared page type', `route "${route.routeKey}" uses "${route.pageType}", which is not a contentTypes[] entry with kind "page"`)
      }
    }
  }
  return check
}

const NUMBER_WORDS = /\b(no|none|every|each|all|only|exactly|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|both|neither|unique|identical|per)\b/i

/**
 * Whether an acceptance check can actually be checked.
 *
 * A deterministic gate needs something countable or addressable: a number, a quantifier ("no
 * reusable type has a slug field" is `count == 0`), a code name, a backticked identifier or a
 * route. A judge-graded item is the exception by design - the qualitative brand call is the one
 * thing no gate can make - but it still has to name what is being judged, or "the site looks good"
 * would pass.
 */
export function isVerifiable (item) {
  const text = item.text ?? ''
  if (item.gate === 'judge' || item.gate === 'runtime-judge') return text.length >= 40
  return /\d/.test(text)
    || NUMBER_WORDS.test(text)
    || /`[^`]+`/.test(text)
    || /\b[A-Z][A-Za-z0-9]*\.[A-Z][A-Za-z0-9]*\b/.test(text)
    || /\b[a-z]+[A-Z][A-Za-z0-9]*\b/.test(text)
    || /\/[a-z0-9-]+/.test(text)
}

export function checkAcceptanceShape (spec, options = {}) {
  const check = makeCheck('acceptance', 'acceptance checks are verifiable and uniquely identified')
  const acceptance = spec.acceptance ?? []
  const minimum = options.minAcceptance ?? 10
  if (acceptance.length < minimum) {
    fail(check, `at least ${minimum} acceptance checks`, `the spec declares ${acceptance.length}. Fewer than ${minimum} means the stage is graded on impressions rather than on checks.`)
  }
  const ids = new Set()
  const pattern = new RegExp(`^A-${spec.stageNumber}-\\d{2}$`)
  for (const item of acceptance) {
    if (ids.has(item.id)) fail(check, 'acceptance ids are unique', `"${item.id}" appears twice; the judge must report each id exactly once`)
    ids.add(item.id)
    if (!pattern.test(item.id ?? '')) {
      fail(check, 'acceptance ids carry their stage number', `"${item.id}" does not match A-${spec.stageNumber}-NN`)
    }
    if (!isVerifiable(item)) {
      fail(check, 'every acceptance check names a number, a quantity, a code name or a route',
        `${item.id}: "${item.text}" cannot be checked - nothing in it can be counted or looked up.`, undefined, 'minor')
    }
  }
  const judged = acceptance.filter((item) => item.gate === 'judge' || item.gate === 'runtime-judge')
  if (judged.length === 0) {
    warn(check, 'at least one acceptance check is judge-graded', 'no acceptance item has gate "judge" or "runtime-judge"; the qualitative brand call has nobody to make it')
  }
  if (judged.length > acceptance.length / 2) {
    warn(check, 'most acceptance checks are deterministic', `${judged.length} of ${acceptance.length} items are judge-graded; a deterministic gate is cheaper and more reliable wherever one applies`)
  }
  return check
}

async function checkDocuments (spec, resourcesDir, options) {
  const check = makeCheck('documents', 'the content-model document set exists and fits the judge budget')
  const docs = spec.contentModelDocs ?? []
  const cap = options.maxDocLines ?? 1200
  let total = 0
  for (const doc of docs) {
    const path = join(resourcesDir, 'content_model', doc)
    if (!(await exists(path))) {
      fail(check, 'every document the spec names exists', `contentModelDocs names "${doc}" but ${path} is missing. The builder is pointed at it and the judge is given it.`)
      continue
    }
    total += countLines(await readFile(path, 'utf8'))
  }
  if (docs.length === 0) {
    warn(check, 'the stage names at least one content-model document', 'contentModelDocs is empty; the builder has no structural brief')
  }
  if (total > cap) {
    fail(check, `the named document set is at most ${cap} lines`,
      `${docs.length} document(s) total ${total} lines. The judge inlines all of them, so past this budget its reasoning goes on reading and its verdicts get quietly worse.`,
      `wc -l ${docs.map((doc) => `build_resources/content_model/${doc}`).join(' ')}`)
  }
  check.notes.push(`${docs.length} document(s), ${total} line(s) of ${cap}`)

  // Documents on disk that the spec does not name are not graded and not read - a silent orphan.
  const present = await listFiles(join(resourcesDir, 'content_model'), { extension: '.md' })
  const orphans = present.filter((file) => !docs.includes(file))
  if (orphans.length > 0) {
    warn(check, 'every document on disk is named by the spec',
      `${orphans.join(', ')} sit in content_model/ but contentModelDocs does not name them, so nobody reads them and nobody grades them`)
  }
  return check
}

async function checkDesignReferences (spec, resourcesDir) {
  const check = makeCheck('design', 'every design reference resolves')
  const designDir = join(resourcesDir, 'html_design')
  const manifest = await readJson(join(designDir, 'ASSET-MANIFEST.json'), undefined).catch(() => undefined)

  if ((spec.designFiles ?? []).length > 8) {
    fail(check, 'at most eight archetype representatives', `designFiles names ${spec.designFiles.length}; the prompt names only these and a longer list spends the builder's attention before it starts`)
  }
  for (const entry of spec.designFiles ?? []) {
    if (!(await exists(join(designDir, entry.file)))) {
      fail(check, 'every designFiles entry exists', `designFiles names "${entry.file}" (archetype ${entry.archetype}) but ${join(designDir, entry.file)} is missing`)
    }
  }
  for (const route of spec.routes ?? []) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (variant.designFile === undefined) continue
      if (!(await exists(join(designDir, variant.designFile)))) {
        fail(check, 'every route variant design file exists', `route "${route.routeKey}" (${culture}) points at "${variant.designFile}", which is missing`)
      }
    }
  }

  // The design gate reads the token bar out of build_resources, not out of the run directory, so a
  // stage shipping a mirror without tokens would silently be graded on structure alone.
  if (!(await exists(join(designDir, 'DESIGN-TOKENS.json')))) {
    warn(check, 'DESIGN-TOKENS.json travels with the design',
      `${join(designDir, 'DESIGN-TOKENS.json')} is missing; the design gate's token bar (font stacks, top colours, container width) has nothing to compare against and will skip`)
  }

  if (manifest === undefined) {
    warn(check, 'ASSET-MANIFEST.json is present', `${join(designDir, 'ASSET-MANIFEST.json')} is missing, so a dropped asset cannot be detected`)
    return check
  }

  // The expensive failure: a design page still pointing at an asset the mirror dropped.
  const dropped = new Set((manifest.dropped ?? []).map((entry) => entry.sourceUrl))
  const kept = new Set((manifest.assets ?? []).map((asset) => asset.file))
  const pages = await listFiles(join(designDir, 'design'), { extension: '.html' })
  for (const page of pages) {
    const html = await readFile(join(designDir, 'design', page), 'utf8')
    for (const match of html.matchAll(/(?:src|href|poster|srcset)="([^"]*assets\/[^"]*)"/g)) {
      for (const candidate of match[1].split(',').map((part) => part.trim().split(/\s+/)[0])) {
        const relative = candidate.split('?')[0].replace(/^(\.\.\/)+/, '').replace(/^assets\//, '')
        if (relative === '' || relative.startsWith('placeholders/')) continue
        if (kept.has(relative)) continue
        if (await exists(join(designDir, 'assets', relative))) continue
        fail(check, 'no design page references an asset that is not in the mirror',
          `design/${page} references assets/${relative}, which is neither in ASSET-MANIFEST.json nor on disk${dropped.size > 0 ? ` (${dropped.size} asset(s) were dropped)` : ''}`,
          `grep -n "${relative}" build_resources/html_design/design/${page}`)
      }
    }
  }
  for (const match of ((await readFile(join(designDir, 'design', 'css', 'site.css'), 'utf8').catch(() => '')) + (await readFile(join(designDir, 'design', 'css', 'amc.css'), 'utf8').catch(() => ''))).matchAll(/url\(["']?([^"')]*assets\/[^"')]+)["']?\)/g)) {
    const relative = match[1].split('?')[0].replace(/^(\.\.\/)+/, '').replace(/^assets\//, '')
    if (kept.has(relative) || await exists(join(designDir, 'assets', relative))) continue
    warn(check, 'no stylesheet references a missing asset', `the bundled CSS references assets/${relative}, which is not in the mirror`)
  }
  return check
}

async function checkContentSource (spec, resourcesDir) {
  const check = makeCheck('content-source', 'the copy sidecar matches what the spec claims')
  const dir = join(resourcesDir, spec.contentSource?.dir ?? 'content_source')
  const files = await listFiles(dir, { extension: '.md' })
  const declared = spec.contentSource?.pageCount
  if (declared !== undefined && declared !== files.length) {
    fail(check, 'contentSource.pageCount matches the files on disk', `the spec claims ${declared} file(s); ${dir} holds ${files.length}`)
  }
  for (const route of spec.routes ?? []) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (variant.contentSource === undefined) continue
      if (!(await exists(join(dir, variant.contentSource)))) {
        fail(check, 'every contentSource reference resolves', `route "${route.routeKey}" (${culture}) binds copy to "${variant.contentSource}", which is missing from ${dir}`)
      }
    }
  }
  return check
}

/**
 * The symmetry lint. A rendered prompt must mention the resources the spec says exist, because the
 * judge is given them either way - and a builder that was never told about a document it is graded
 * on cannot pass.
 */
export async function checkPromptSymmetry (spec, resourcesDir, options) {
  const check = makeCheck('symmetry', 'every rendered prompt names the resources the spec ships')
  const prompts = options.prompt ?? []
  if (prompts.length === 0) {
    check.notes.push('no --prompt given; symmetry is unchecked until the harness renders one')
    return check
  }
  const required = []
  if ((spec.contentModelDocs ?? []).length > 0) required.push('build_resources/content_model')
  if ((spec.designFiles ?? []).length > 0) required.push('build_resources/html_design')
  if ((spec.contentSource?.pageCount ?? 0) > 0) required.push('build_resources/content_source')

  for (const path of prompts) {
    let text
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      fail(check, 'the prompt is readable', `${path}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    for (const needle of required) {
      if (text.includes(needle)) continue
      fail(check, 'the prompt names every resource the spec ships',
        `${path} never mentions "${needle}", but the spec ships it and the judge is given it. This is the benchmark's 05 defect: a prompt that omits content_model while the judge grades eight documents from it.`,
        `grep -n "${needle}" ${path}`)
    }
    const unsubstituted = [...text.matchAll(/\{\{[^}]*\}\}/g)].map((match) => match[0])
    if (unsubstituted.length > 0) {
      fail(check, 'no placeholder survives rendering', `${path} still contains ${[...new Set(unsubstituted)].slice(0, 6).join(', ')}`)
    }
    for (const item of (spec.acceptance ?? []).filter((entry) => entry.gate === 'judge' || entry.gate === 'runtime-judge')) {
      if (!text.includes(item.id)) {
        check.notes.push(`${path} does not name judge-graded ${item.id}; the harness renders acceptance separately, so this is informational`)
        break
      }
    }
  }
  return check
}

async function checkContamination (spec, resourcesDir, options = {}) {
  const check = makeCheck('contamination', 'no exemplar strings leaked into the specification')
  const context = { brand: spec.brand, prefix: spec.prefix }
  if (isExemplarItself(context)) {
    check.notes.push(`this specification IS the exemplar (prefix ${spec.prefix}, brand "${spec.brand}"), so its own strings are not contamination and the check is inert here`)
    return check
  }
  const targets = [
    { label: 'stage-spec.json', text: JSON.stringify(spec, undefined, 1) },
  ]
  for (const doc of spec.contentModelDocs ?? []) {
    const path = join(resourcesDir, 'content_model', doc)
    const text = await readFile(path, 'utf8').catch(() => undefined)
    if (text !== undefined) targets.push({ label: `content_model/${doc}`, text })
  }
  for (const path of options.prompt ?? []) {
    const text = await readFile(path, 'utf8').catch(() => undefined)
    if (text !== undefined) targets.push({ label: path, text })
  }
  for (const target of targets) {
    for (const hit of findContamination(target.text, context)) {
      fail(check, 'the specification describes the customer, not the example',
        `${target.label} contains "${hit.needle}" ${hit.count} time(s): ${hit.context}. The prompt ships the benchmark as a shape, never as content; a spec carrying its strings copied it.`,
        `grep -n "${hit.needle}" ${target.label}`)
    }
  }
  return check
}

// ---------------------------------------------------------------------------------------------

async function main () {
  const options = parseArgs(OPTIONS, META)
  let result
  try {
    result = await checkBuildResources(options)
  } catch (error) {
    const report = summarise([fail(makeCheck('runnable', 'the preflight check can run'), 'check-build-resources is executable',
      error instanceof Error ? error.message : String(error))], { command: META.usage })
    if (options.out !== undefined) await writeJson(options.out, report)
    process.stderr.write(`${renderFindings(report)}\n`)
    return EXIT.unrunnable
  }
  const { report } = result
  const outPath = options.out ?? (options.stage === undefined ? undefined : join(resolve(options.stage), 'CHECKS.json'))
  if (outPath !== undefined) await writeJson(outPath, report)
  if (options.quiet !== true && report.counts.blockers + report.counts.minors > 0) {
    process.stderr.write(`${renderFindings(report)}\n`)
  }
  process.stdout.write(`${JSON.stringify({
    ok: report.passed,
    kind: 'preflight-summary',
    stageId: report.stageId,
    checks: report.counts.checks,
    blockers: report.counts.blockers,
    minors: report.counts.minors,
    summary: report.summary,
    out: outPath,
  })}\n`)
  return exitCodeFor(report)
}

if (isMain(import.meta.url)) await runMain(main)
