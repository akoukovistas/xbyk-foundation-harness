#!/usr/bin/env node
// Render one agentic phase's prompt with its evidence INJECTED AS CONTENT.
//
// Not as pointers. A headless session started with `--allowedTools ""` cannot read a file, and one
// that can read files will still read the wrong ones, out of order, and stop early. Both failure
// modes are recorded in the experiment's friction log (F-09/F-16). So every slot is filled with the real text, the
// result is written to disk, and its size is asserted before anything is spent on it.
//
// Rendering is also what makes the whole pipeline runnable offline: `-DryRun` renders exactly these
// files and then reads a checked-in sample response instead of calling a model.

import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { exists, listFiles, readJson, writeText } from './lib/io.mjs'
import { countLines } from './lib/checks.mjs'
import { readScopeDecisions, readSecondChannelRoutes, secondChannelDecisionText } from './lib/scope.mjs'
import { renderAssetTable } from './render-asset-table.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROMPTS = resolve(HERE, '..', 'prompts')
const OWNER_DEFAULTS = resolve(HERE, '..', 'OWNER-DEFAULTS.md')

const OPTIONS = {
  run: { describe: 'Run directory', required: true, placeholder: 'dir' },
  phase: { describe: 'P1 | P2-modeler | P2-verifier | P3 | P4 | P5', required: true, placeholder: 'phase' },
  stage: { describe: 'Stage number, for P5', placeholder: '03' },
  out: { describe: 'Rendered prompt path', placeholder: 'file' },
  'max-kb': { type: 'number', describe: 'Size ceiling for the rendered prompt', default: 400 },
  'min-kb': { type: 'number', describe: 'Size floor - a tiny prompt means a slot silently rendered empty', default: 2 },
  brief: { describe: 'Extra brief text for a stage delta', placeholder: 'file' },
}

const META = {
  usage: 'node ingest/scripts/render-prompt.mjs --run <runDir> --phase P4 [--stage 03]',
  description: 'Fill an ingest prompt template with injected evidence, assert it has no unsubstituted placeholder and is within its size budget, and write it to disk.',
  examples: [
    'node ingest/scripts/render-prompt.mjs --run runs/r1 --phase P3',
    'node ingest/scripts/render-prompt.mjs --run runs/r1 --phase P5 --stage 04',
  ],
}

const TEMPLATES = {
  P1: 'P1-page-select.md',
  'P2-modeler': 'P2-content-model-modeler.md',
  'P2-verifier': 'P2-content-model-verifier.md',
  P3: 'P3-design-conventions.md',
  P4: 'P4-spec-writer.md',
  P5: 'P5-stage-delta.md',
}

export async function renderPrompt (options) {
  const run = resolve(options.run)
  const template = TEMPLATES[options.phase]
  if (template === undefined) throw new Error(`--phase must be one of ${Object.keys(TEMPLATES).join(', ')}, got "${options.phase}"`)
  const text = await readFile(join(PROMPTS, template), 'utf8')
  const slots = await gatherSlots(run, options)

  const rendered = text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (whole, name) => {
    if (!Object.hasOwn(slots, name)) return whole
    const value = slots[name]
    return value === undefined || value === null || value === '' ? '_(nothing was collected for this)_' : String(value)
  })

  // The two failure modes worth failing loudly on: a slot the gatherer forgot, and a prompt that
  // rendered to almost nothing because the run directory is missing the phase before this one.
  const unsubstituted = [...new Set([...rendered.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map((match) => match[1]))]
  const bytes = Buffer.byteLength(rendered, 'utf8')
  const problems = []
  if (unsubstituted.length > 0) problems.push(`unsubstituted placeholder(s): ${unsubstituted.join(', ')}`)
  if (bytes > (options.maxKb ?? 400) * 1024) problems.push(`${Math.round(bytes / 1024)} KB exceeds the ${options.maxKb ?? 400} KB budget`)
  if (bytes < (options.minKb ?? 2) * 1024) problems.push(`${Math.round(bytes / 1024)} KB is below the ${options.minKb ?? 2} KB floor, which means the evidence slots rendered empty`)

  return { rendered, bytes, unsubstituted, problems, slots: Object.keys(slots).sort((left, right) => left.localeCompare(right, 'en')) }
}

// ---------------------------------------------------------------------------------------------

async function gatherSlots (run, options) {
  const profile = await readJson(join(run, 'site-profile.json'), {}).catch(() => ({}))
  const siteMap = await readJson(join(run, 'discovery', 'SITE-MAP.json'), undefined).catch(() => undefined)
  const copyIndex = await readJson(join(run, 'discovery', 'COPY-INDEX.json'), undefined).catch(() => undefined)
  const literals = await readJson(join(run, 'discovery', 'LITERALS.json'), undefined).catch(() => undefined)
  const tokens = await readJson(join(run, 'design', 'DESIGN-TOKENS.json'), undefined).catch(() => undefined)
  const inventory = await readJson(join(run, 'design', 'COMPONENT-INVENTORY.json'), undefined).catch(() => undefined)
  const a11y = await readJson(join(run, 'design', 'A11Y-BASELINE.json'), undefined).catch(() => undefined)
  const manifest = await readJson(join(run, 'out', 'html_design', 'ASSET-MANIFEST.json'), undefined).catch(() => undefined)
  const routeSkeleton = await readJson(join(run, 'spec', 'fragments', 'routes.json'), undefined).catch(() => undefined)
  const contentModel = await readJson(join(run, 'content-model', 'artifacts', 'CONTENT-MODEL.json'), undefined).catch(() => undefined)
  const locations = await readJson(join(run, 'out', 'locations.json'), undefined).catch(() => undefined)
  const runNotes = await readFile(join(run, 'inputs', 'OWNER-NOTES.md'), 'utf8').catch(() => undefined)
  // The owner's standing decisions apply to every run; a run's own notes follow them and win where they differ.
  // epsilonsite and zetasite, 2026-10-15: with no notes the modeler held back published people and normalised live
  // wording "until the owner answers", and nobody asked the owner.
  const standingNotes = await readFile(OWNER_DEFAULTS, 'utf8').catch(() => undefined)
  const ownerNotes = [standingNotes, runNotes].map((notes) => notes?.trim()).filter(Boolean).join('\n\n### This run\n\n') || undefined

  const slots = {
    BRAND: profile.brand,
    PREFIX: profile.prefix,
    SOURCE_URL: profile.sourceUrl ?? siteMap?.target?.url,
    TARGET_URL: profile.sourceUrl ?? siteMap?.target?.url,
    PRIMARY_LANGUAGE: profile.primaryLanguage,
    LANGUAGES: (profile.languages ?? []).map((language) => language.culture).join(', '),
    MAX_PAGES: siteMap?.bounds?.maxPages,
    MAX_PER_FAMILY: siteMap?.bounds?.maxPerFamily,
    MAX_CONTENT_TYPES: options.maxContentTypes ?? 18,
    MAX_LINES: 80,
    MAX_DOC_LINES: 1200,
    MIN_ACCEPTANCE: 10,
    PAGE_COUNT: siteMap?.counts?.selected,
    CHANNEL_CODE: routeSkeleton?.channel?.codeName,
    CHANNEL_NAME: routeSkeleton?.channel?.displayName,
    STAGE_NUMBER: options.stage === undefined ? undefined : String(options.stage).padStart(2, '0'),
    OWNER_NOTES: ownerNotes === undefined || ownerNotes.trim() === ''
      ? 'None recorded. Questions you cannot settle from the evidence stay open questions.'
      : ownerNotes.trim(),
    WARNINGS: bullets([...(siteMap?.warnings ?? []), ...(tokens?.warnings ?? []), ...(copyIndex?.warnings ?? [])]),
  }

  if (options.stage !== undefined) {
    const { STAGE_IDS } = await import('./assemble-stage.mjs')
    slots.STAGE_ID = STAGE_IDS[slots.STAGE_NUMBER]
  }

  slots.FAMILY_TABLE = siteMap === undefined ? undefined : table(
    ['Family', 'Kind', 'Total', 'Captured', 'Exemplars'],
    Object.entries(siteMap.families).map(([name, family]) => [`\`${name}\``, family.kind, family.total, family.captured, (family.exemplars ?? []).map((path) => `\`${path}\``).join(' ')]),
  )
  slots.PAGE_TABLE = siteMap === undefined ? undefined : table(
    ['Page id', 'Path', 'Locale', 'Family', 'Title', 'Route key'],
    siteMap.pages.filter((page) => page.selected).map((page) => [`\`${page.pageId}\``, `\`${page.path}\``, page.locale, page.family, page.titleHint ?? '', `\`${page.routeKeyCandidate}\``]),
  )
  slots.CANDIDATE_TABLE = siteMap === undefined ? undefined : table(
    ['Page id', 'URL', 'Family', 'Depth', 'In nav', 'Priority', 'Title'],
    siteMap.pages.slice(0, 200).map((page) => [`\`${page.pageId ?? '-'}\``, page.url, page.family, page.depth, page.inNav ? 'yes' : 'no', page.priority, page.titleHint ?? '']),
  )
  slots.EXCLUSION_TABLE = siteMap === undefined ? undefined : table(
    ['URL', 'Reason'],
    siteMap.excluded.slice(0, 120).map((entry) => [entry.url, `\`${entry.reason}\``]),
  )
  slots.LOCALE_EVIDENCE = siteMap === undefined ? undefined : fence(JSON.stringify(siteMap.locales, undefined, 2), 'json')
  slots.SECOND_CHANNEL_CANDIDATES = bullets(profile.secondChannelCandidates ?? [])
  slots.SECOND_CHANNEL_DECISION = secondChannelDecisionText(await readScopeDecisions(run), await readSecondChannelRoutes(run))

  slots.COPY_INDEX = copyIndex === undefined ? undefined : table(
    ['Class', 'Pages', 'Regions', 'Chars', 'Text'],
    copyIndex.blocks.slice(0, 160).map((block) => [block.classification, block.pages.length, block.regions.join('+'), block.chars, block.text.replace(/\|/g, '\\|').slice(0, 160)]),
  )
  slots.LITERALS = literals === undefined ? undefined : table(
    ['Kind', 'Value', 'Pages'],
    literals.literals.slice(0, 120).map((literal) => [literal.kind, `\`${literal.value}\``, literal.pages.join(', ')]),
  )
  slots.LOCALE_COPY = copyIndex === undefined ? undefined : table(
    ['Locale', 'Pages with copy', 'Characters'],
    Object.entries(groupBy(copyIndex.pages, (page) => page.locale)).map(([locale, pages]) => [locale, pages.length, pages.reduce((sum, page) => sum + page.counts.characters, 0)]),
  )

  slots.DESIGN_TOKENS = tokens === undefined ? undefined : fence(JSON.stringify({
    roles: tokens.roles,
    palette: tokens.palette,
    fontFamilies: tokens.fontFamilies,
    typeScale: tokens.typeScale,
    fontWeights: tokens.fontWeights,
    radii: tokens.radii,
    layout: tokens.layout,
    cssVariables: tokens.cssVariables,
    contrast: tokens.contrast,
  }, undefined, 2), 'json')
  slots.COMPONENT_INVENTORY = inventory === undefined ? undefined : table(
    ['Component', 'Chrome', 'Pages', 'Instances', 'Behaviour observed'],
    inventory.components.map((component) => [`\`${component.component}\``, component.chrome ? 'yes' : 'no', component.pageCount, component.instances, component.behaviour]),
  )
  slots.A11Y_BASELINE = a11y === undefined ? '_(no axe baseline was run)_' : fence(a11y.stdout?.slice(0, 6000) ?? a11y.status, '')
  slots.ASSET_SUMMARY = manifest === undefined ? undefined : renderAssetTable(manifest, { maxRows: 40 })
  slots.ASSET_TABLE_FRAGMENT = await readIfPresent(join(run, 'spec', 'fragments', 'assets.table.md'))
  slots.TREE_FRAGMENT = await readIfPresent(join(run, 'spec', 'fragments', 'webpage-items.tree.md'))
  slots.PAGE_TABLE_FRAGMENT = await readIfPresent(join(run, 'spec', 'fragments', 'webpage-items.table.md'))
  slots.ROUTE_SKELETON = routeSkeleton === undefined ? undefined : fence(JSON.stringify(routeSkeleton.routes, undefined, 2), 'json')
  slots.CONTENT_MODEL = contentModel === undefined ? '_(no content model has been agreed yet)_' : fence(JSON.stringify(contentModel, undefined, 2), 'json')
  slots.LOCATIONS = locations === undefined ? undefined : fence(JSON.stringify(locations.locations, undefined, 2), 'json')
  slots.SEARCH_SCOPE = profile.searchScope ?? 'all-pages'

  slots.PAGE_EXEMPLARS = await readExemplars(run, siteMap)
  slots.XPERIENCE_RULES = await readIfPresent(resolve(HERE, '..', 'references', 'content-model', 'xperience-rules.md'))
  // Injected, not named: a session with no tools once wrote a tool call as text to go and find this file.
  slots.CONTENT_MODEL_SCHEMA = await readJsonFence(resolve(HERE, '..', 'references', 'content-model.schema.json'), '_(the schema file is missing from ingest/references)_')
  slots.MIGRATION_RULES = await readIfPresent(resolve(HERE, '..', 'references', 'content-model', 'migration-and-population.md'))
  slots.GUARDRAILS = await readIfPresent(resolve(HERE, '..', 'references', 'guardrails.md'))
  slots.EVALUATION_RUBRIC = await readIfPresent(resolve(HERE, '..', 'references', 'content-model', 'evaluation-rubric.md'))
  slots.SKELETON = SKILL_SKELETON
  slots.SOURCE_MODEL = await readJsonFence(join(run, 'ingest', 'SOURCE-MODEL.json'), '_(no adapter model; this is a reconstruction from a live site, not a migration)_')
  slots.MODEL_DRAFT = await readJsonFence(join(run, 'content-model', 'responses', 'modeler-latest.json'), '_(no draft yet)_')
  slots.VERIFIER_REPORT = await readJsonFence(join(run, 'content-model', 'responses', 'verifier-latest.json'), '_(first pass: there is no previous review)_')
  slots.STRUCTURE_REPORT = await readJsonFence(join(run, 'content-model', 'responses', 'structure-latest.json'), '_(first pass: the structural validator has not run yet)_')
  slots.REVIEW_HISTORY = await readReviewHistory(join(run, 'content-model', 'responses'))

  if (options.stage !== undefined) {
    const { STAGE_IDS } = await import('./assemble-stage.mjs')
    const stage02 = join(run, 'stages', STAGE_IDS['02'])
    slots.STAGE_02_SPEC = await readJsonFence(join(stage02, 'stage-spec.json'), '_(stage 02 has not been assembled)_')
    slots.STAGE_02_DOCUMENTS = await readDocuments(join(stage02, 'build_resources', 'content_model'))
    slots.STAGE_BRIEF = options.brief === undefined ? '' : await readIfPresent(resolve(options.brief))
    slots.DOC_LINE_BUDGET = await docLineBudget(join(run, 'stages'), slots.STAGE_NUMBER, STAGE_IDS, slots.MAX_DOC_LINES)
  }
  return slots
}

const SKILL_SKELETON = `\`\`\`
---
name: "design-conventions"
description: "Provides guidance on how to handle design related questions and tasks. Use when the user wants to work with UI or other design related tasks."
---

## Design direction

One paragraph naming the visual character, the density, and how secondary actions behave.

## Brand

- Primary/accent: \`#RRGGBB\` - where it is used. [source]
- Neutrals: ink, surface, alt surface, border. [source]

## Typography

- Family and role, weights. [source]
- Scale, heading treatment, body size and line height. [source]

## Layout

- Container width, outer margin, gutter, section rhythm with responsive steps. [source]
- Breakpoints, radii, elevation. [source]

## Components

- **Name** - variants observed, behaviour recorded by the prober.

## Imagery

- Aspect ratios, loading attributes, video treatment, alt-text rule.

## Accessibility

- Patterns present, contrast ratios with numbers, known gaps stated as gaps.
\`\`\``

async function readExemplars (run, siteMap) {
  if (siteMap === undefined) return undefined
  const families = new Map()
  for (const page of siteMap.pages.filter((entry) => entry.selected)) {
    if (!families.has(page.family)) families.set(page.family, page)
  }
  const parts = []
  for (const page of [...families.values()].slice(0, 10)) {
    const content = await readIfPresent(join(run, 'discovery', 'pages', page.pageId, 'content.md'))
    if (content === undefined) continue
    parts.push(`#### \`${page.pageId}\` - ${page.path} (family \`${page.family}\`)\n\n${content.slice(0, 6000)}`)
  }
  return parts.length === 0 ? undefined : parts.join('\n\n---\n\n')
}

/**
 * What is left of the whole-set line cap once the documents this stage inherits are counted. The set a delta
 * inherits is the latest assembled stage before it (06 carries 05's), and stage 02 alone can use most of the cap
 * (deltasite: 1025 of 1200, so 05's 194-line integrations.md failed preflight).
 */
export async function docLineBudget (stagesDir, stageNumber, stageIds, cap) {
  const earlier = Object.keys(stageIds).filter((number) => number < stageNumber).sort().reverse()
  for (const number of earlier) {
    const dir = join(stagesDir, stageIds[number])
    const spec = await readJson(join(dir, 'stage-spec.json'), undefined).catch(() => undefined)
    if (spec === undefined) continue
    let lines = 0
    for (const doc of spec.contentModelDocs ?? []) {
      const text = await readFile(join(dir, 'build_resources', 'content_model', doc), 'utf8').catch(() => '')
      // Counted as the preflight counts them (lib/checks.mjs): a trailing newline ends one more line.
      lines += text === '' ? 0 : countLines(text)
    }
    const left = Math.max(0, cap - lines)
    return `The documents you inherit from stage ${number} total ${lines} lines; the cap for the whole set is ${cap}. ` +
      `Documents you add or overwrite may grow the set by at most ${left} lines. If you need more room, overwrite a ` +
      'carried document with a shorter version; a set over the cap fails preflight and the stage is not built.'
  }
  return `The cap for the whole document set is ${cap} lines.`
}

async function readDocuments (dir) {
  const files = await listFiles(dir, { extension: '.md' })
  const parts = []
  for (const file of files) {
    parts.push(`#### \`${file}\`\n\n${await readFile(join(dir, file), 'utf8')}`)
  }
  return parts.length === 0 ? '_(no documents)_' : parts.join('\n\n')
}

async function readReviewHistory (dir) {
  const files = (await listFiles(dir, { extension: '.json' })).filter((file) => file.startsWith('verifier-') && !file.includes('latest'))
  if (files.length === 0) return '_(no earlier rounds)_'
  const parts = []
  for (const file of files) parts.push(`#### ${file}\n\n${fence(await readFile(join(dir, file), 'utf8'), 'json')}`)
  return parts.join('\n\n')
}

async function readIfPresent (path) {
  return (await exists(path)) ? readFile(path, 'utf8') : undefined
}

async function readJsonFence (path, fallback) {
  const text = await readIfPresent(path)
  return text === undefined ? fallback : fence(text.trim(), 'json')
}

function table (headers, rows) {
  if (rows.length === 0) return '_(none)_'
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map((cell) => String(cell ?? '').replace(/\n/g, ' ')).join(' | ')} |`),
  ].join('\n')
}

function bullets (values) {
  return values.length === 0 ? '_(none)_' : values.map((value) => `- ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n')
}

function fence (text, language) {
  return `\`\`\`${language}\n${text}\n\`\`\``
}

function groupBy (items, key) {
  const grouped = {}
  for (const item of items) {
    const value = key(item)
    grouped[value] = grouped[value] ?? []
    grouped[value].push(item)
  }
  return grouped
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  const run = resolve(options.run)
  const result = await renderPrompt(options)
  const outPath = options.out ?? join(run, 'prompts', `${options.phase}${options.stage === undefined ? '' : `-${String(options.stage).padStart(2, '0')}`}.prompt.md`)
  await writeText(outPath, result.rendered)
  process.stdout.write(`${JSON.stringify({
    ok: result.problems.length === 0,
    kind: 'prompt-render-summary',
    phase: options.phase,
    stage: options.stage,
    out: outPath,
    bytes: result.bytes,
    kb: Math.round(result.bytes / 102.4) / 10,
    unsubstituted: result.unsubstituted,
    problems: result.problems,
  })}\n`)
  if (result.problems.length > 0) {
    process.stderr.write(`${result.problems.map((problem) => `PROMPT ${options.phase}: ${problem}`).join('\n')}\n`)
    return 1
  }
  return 0
}

if (isMain(import.meta.url)) await runMain(main)
