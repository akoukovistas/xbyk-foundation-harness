#!/usr/bin/env node
// The run-level summary: `runs/<runId>/site-profile.json`.
//
// One file that answers "what is this site, and what did we decide about it" without anyone reading
// six JSON artifacts. It is also the input every later phase takes its identity from - brand,
// prefix, source URL, languages - so that no phase has to re-derive them and get a different answer.
//
// The locale block is the part that earns its place: `-Languages` is authoritative when given, and
// when it is not, the DETECTED set is printed with its evidence so a human can rerun deliberately
// rather than discovering a missing language after stage 03 has been built.

import { join, resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { readJson, writeJson } from './lib/io.mjs'
import { cultureUrlPrefix, toCulture } from './lib/locale.mjs'
import { slugify } from './lib/url.mjs'

const OPTIONS = {
  run: { describe: 'Run directory', required: true, placeholder: 'dir' },
  brand: { describe: 'Brand name; derived from the home page title when omitted' },
  prefix: { describe: 'Content type prefix; derived from the brand when omitted' },
  languages: { type: 'list', describe: 'Authoritative culture list from the caller (-Languages)' },
  'primary-language': { describe: 'Primary culture', default: 'en-US' },
  'localization-mode': { describe: 'port (real source copy exists) or translate', placeholder: 'mode' },
  out: { describe: 'site-profile.json path', placeholder: 'file' },
}

const META = {
  usage: 'node ingest/scripts/write-site-profile.mjs --run <runDir> [--brand "Acme Ltd"] [--languages cs-CZ]',
  description: 'Summarise a run into site-profile.json: identity, locales with evidence, families, second-channel candidates, locations, search scope, counts and warnings.',
  examples: ['node ingest/scripts/write-site-profile.mjs --run runs/r1 --brand "Lumen Works" --prefix Lumen'],
}

export async function buildSiteProfile (options) {
  const run = resolve(options.run)
  const siteMap = await readJson(join(run, 'discovery', 'SITE-MAP.json'))
  const copyIndex = await readJson(join(run, 'discovery', 'COPY-INDEX.json'), undefined).catch(() => undefined)
  const tokens = await readJson(join(run, 'design', 'DESIGN-TOKENS.json'), undefined).catch(() => undefined)
  const manifest = await readJson(join(run, 'out', 'html_design', 'ASSET-MANIFEST.json'), undefined).catch(() => undefined)
  const locationTable = await readJson(join(run, 'out', 'locations.json'), { locations: [] }).catch(() => ({ locations: [] }))
  const captureReport = await readJson(join(run, 'discovery', 'CAPTURE-REPORT.json'), undefined).catch(() => undefined)
  const pageMap = await readJson(join(run, 'out', 'html_design', 'DESIGN-PAGE-MAP.json'), undefined).catch(() => undefined)

  const brand = options.brand ?? deriveBrand(siteMap)
  const prefix = options.prefix ?? derivePrefix(brand)
  const primaryLanguage = toCulture(options.primaryLanguage ?? 'en-US')?.culture ?? 'en-US'
  const warnings = []

  const languages = resolveLanguageDecision({ siteMap, requested: options.languages ?? [], primaryLanguage, warnings })
  const localizationMode = options.localizationMode ?? inferLocalizationMode(siteMap, languages)

  const searchListing = Object.entries(siteMap.families).find(([, family]) => family.kind === 'listing')
  const profile = {
    schemaVersion: 1,
    kind: 'site-profile',
    generatedAt: new Date().toISOString(),
    brand,
    prefix,
    sourceUrl: siteMap.target.url,
    domainHint: new URL(siteMap.target.url).hostname,
    primaryLanguage,
    languages,
    localizationMode,
    slugPolicy: 'containers-only',
    families: Object.entries(siteMap.families).map(([name, family]) => ({
      name, kind: family.kind, total: family.total, captured: family.captured, exemplars: family.exemplars,
    })),
    secondChannelCandidates: findSecondChannelCandidates(siteMap),
    locations: locationTable.locations,
    searchScope: 'all-pages',
    ...(searchListing === undefined ? {} : { listingFamily: searchListing[0] }),
    seedTerms: deriveSeedTerms(siteMap, brand),
    counts: {
      candidates: siteMap.counts.candidates,
      captured: captureReport?.captured ?? siteMap.counts.selected,
      excluded: siteMap.counts.excluded,
      families: Object.keys(siteMap.families).length,
      designPages: pageMap?.pages?.length,
      assets: manifest?.totals?.files,
      assetBytes: manifest?.totals?.bytes,
      copyBlocks: copyIndex?.counts?.blocks,
      reusableCandidates: copyIndex?.counts?.reusableCandidate,
      locations: locationTable.locations.length,
    },
    design: tokens === undefined ? undefined : {
      roles: Object.fromEntries(Object.entries(tokens.roles).map(([name, role]) => [name, role.value])),
      fontFamilies: tokens.fontFamilies.filter((family) => family.verified && family.role !== 'fallback').map((family) => family.family),
      containerWidth: tokens.layout?.container?.px,
      breakpoints: (tokens.layout?.breakpoints ?? []).map((entry) => entry.px),
    },
    warnings: [
      ...warnings,
      ...(siteMap.warnings ?? []),
      ...(captureReport?.warnings ?? []),
      ...(tokens?.warnings ?? []),
      ...(copyIndex?.warnings ?? []),
    ],
  }
  return profile
}

/**
 * The languages decision, with its reason recorded.
 *
 * `-Languages` wins over detection, always: the user knows which markets are in scope and the crawl
 * only knows which ones have a page. Detection still runs either way, because a detected locale the
 * user did not ask for is exactly the thing they need told BEFORE stage 03 is built rather than
 * after.
 */
export function resolveLanguageDecision ({ siteMap, requested, primaryLanguage, warnings }) {
  const detected = (siteMap.locales?.detected ?? []).map((locale) => locale.culture)
  const languages = [{ culture: primaryLanguage, isPrimary: true, source: 'primary' }]

  if (requested.length > 0) {
    for (const value of requested) {
      const culture = toCulture(value)?.culture
      if (culture === undefined) {
        warnings.push(`-Languages value "${value}" is not a BCP-47 culture and was ignored`)
        continue
      }
      if (culture === primaryLanguage) continue
      const wasDetected = detected.includes(culture)
      languages.push({
        culture,
        isPrimary: false,
        source: 'user',
        mode: wasDetected ? 'port' : 'translate',
        pathPrefix: cultureUrlPrefix(culture, siteMap.locales?.detected),
      })
      if (!wasDetected) {
        warnings.push(`${culture} was requested but not detected on the source site, so its copy will be machine-translated from ${primaryLanguage} and must be flagged for human review`)
      }
    }
    const unrequested = detected.filter((culture) => culture !== primaryLanguage && !languages.some((language) => language.culture === culture))
    if (unrequested.length > 0) {
      warnings.push(`the source site also serves ${unrequested.join(', ')}, which -Languages did not request; rerun with them included if those markets are in scope`)
    }
    return languages
  }

  const extra = detected.filter((culture) => culture !== primaryLanguage)
  if (extra.length > 0) {
    warnings.push(`-Languages was not given, so stage 03 is disabled. The source site serves ${extra.join(', ')} - evidence is in SITE-MAP.json locales.detected - and a rerun with -Languages ${extra.join(',')} would build them.`)
  }
  return languages
}

function inferLocalizationMode (siteMap, languages) {
  const detected = new Set((siteMap.locales?.detected ?? []).map((locale) => locale.culture))
  const extra = languages.filter((language) => language.isPrimary !== true)
  if (extra.length === 0) return 'none'
  return extra.every((language) => detected.has(language.culture)) ? 'port' : 'translate'
}

/**
 * Candidates for stage 04's second channel, from evidence rather than from a template: an
 * off-origin hreflang target, a region-ish subdomain, or a distinct sub-brand host.
 */
export function findSecondChannelCandidates (siteMap) {
  const candidates = []
  const origin = new URL(siteMap.target.url).origin
  const siblingBase = new URL(siteMap.target.url).hostname.toLowerCase().replace(/^www\./, '')
  const seen = new Set()
  for (const page of siteMap.pages) {
    for (const [tag, href] of Object.entries(page.alternates ?? {})) {
      let host
      try {
        host = new URL(href).origin
      } catch {
        continue
      }
      if (host === origin || seen.has(host)) continue
      seen.add(host)
      candidates.push(`off-origin hreflang "${tag}" points at ${host} (from ${page.path}) - a separate property serving another market`)
    }
  }
  for (const entry of siteMap.excluded ?? []) {
    if (entry.reason !== 'off-origin') continue
    let host
    try {
      host = new URL(entry.url).hostname
    } catch {
      continue
    }
    const first = host.split('.')[0]
    // A market property is as often a region word as a country code (eventsite links europe.eventsite.example
    // from its main menu); a sibling subdomain must share the target's own domain, so a two-letter CDN host is not one.
    if (!host.endsWith(`.${siblingBase}`)) continue
    if (!/^(careers|jobs|investors|shop|store|support|news|press|europe|eu|emea|apac|asia|latam|americas|africa|mena|global|international|intl|[a-z]{2}(-[a-z]{2})?)$/.test(first)) continue
    if (seen.has(host)) continue
    seen.add(host)
    candidates.push(`linked subdomain ${host} looks like a sibling property (${first})`)
  }
  return candidates
}

function deriveBrand (siteMap) {
  const home = siteMap.pages.find((page) => page.routeKeyCandidate === 'home' && page.selected)
  const title = home?.titleHint ?? ''
  // A page title is usually "<page> - <brand>" or "<brand> - <tagline>"; the brand is the shortest
  // segment that looks like a name rather than a sentence.
  const parts = title.split(/\s+[-|–—]\s+/).map((part) => part.trim()).filter(Boolean)
  const named = parts.find((part) => part.split(/\s+/).length <= 4 && /[A-Z]/.test(part))
  return named ?? parts[0] ?? new URL(siteMap.target.url).hostname.replace(/^www\./, '')
}

function derivePrefix (brand) {
  const words = String(brand).replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  const skip = new Set(['the', 'and', 'ltd', 'limited', 'inc', 'llc', 'gmbh', 'sro', 's', 'r', 'o', 'plc', 'ag', 'bv', 'as', 'group', 'company', 'co'])
  const kept = words.filter((word) => !skip.has(word.toLowerCase()))
  const candidate = (kept[0] ?? words[0] ?? 'Site').replace(/[^A-Za-z0-9]/g, '')
  const pascal = `${candidate[0].toUpperCase()}${candidate.slice(1)}`.slice(0, 20)
  // The schema requires ^[A-Z][A-Za-z0-9]{1,20}$; a one-letter brand would not satisfy it.
  return pascal.length >= 2 ? pascal : `${pascal}Site`
}

function deriveSeedTerms (siteMap, brand) {
  const terms = new Set()
  const brandWord = String(brand).split(/\s+/)[0].toLowerCase()
  if (brandWord.length > 2) terms.add(slugify(brandWord))
  for (const page of siteMap.pages.filter((entry) => entry.selected)) {
    for (const word of String(page.titleHint ?? '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (word.length >= 5 && terms.size < 5) terms.add(word)
    }
  }
  return [...terms].slice(0, 5)
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  const run = resolve(options.run)
  const profile = await buildSiteProfile(options)
  const path = options.out ?? join(run, 'site-profile.json')
  await writeJson(path, profile)
  process.stdout.write(`${JSON.stringify({
    ok: true,
    kind: 'site-profile-summary',
    brand: profile.brand,
    prefix: profile.prefix,
    languages: profile.languages.map((language) => language.culture),
    localizationMode: profile.localizationMode,
    families: profile.counts.families,
    captured: profile.counts.captured,
    locations: profile.counts.locations,
    secondChannelCandidates: profile.secondChannelCandidates.length,
    warnings: profile.warnings.length,
    out: path,
  })}\n`)
  return 0
}

if (isMain(import.meta.url)) await runMain(main)
