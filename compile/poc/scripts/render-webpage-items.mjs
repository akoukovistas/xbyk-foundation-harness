#!/usr/bin/env node
// Phase F1 - the page tree, the page table and the route skeleton.
//
// This exists to take structure away from the model. The channel tree, the route keys, the parent
// links and the sibling order are derivable from the crawl, and a language model asked to derive
// them will get most of them right and one of them wrong - and the wrong one is a page whose
// `SEORouteKey` differs between stage 02 and stage 03, which stages 03, 04 and 05 then look up and
// miss. The spec writer copies these fragments verbatim and spends its judgement on naming and
// acceptance instead.
//
// One structural decision is made here rather than observed: a detail family with no captured
// listing page gets a CONTAINER node. `/news/first-post` cannot exist without `/news` in the tree,
// so the node is created, marked `container`, excluded from the sitemap, and the benchmark's own
// shape (`/models`, `/technology`) is reproduced.

import { join, resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { readJson, writeJson, writeText } from './lib/io.mjs'
import { cultureUrlPrefix, localisePath } from './lib/locale.mjs'
import { slugify } from './lib/url.mjs'

const OPTIONS = {
  run: { describe: 'Run directory', required: true, placeholder: 'dir' },
  prefix: { describe: 'Content type and template prefix, e.g. Acme', required: true },
  brand: { describe: 'Brand name for the channel display name' },
  'channel-code': { describe: 'Channel code name (default <Prefix>Web)' },
  'primary-language': { describe: 'Primary culture', default: 'en-US' },
  languages: { type: 'list', describe: 'All cultures this stage serves (default: primary only)' },
  'content-model': { describe: 'CONTENT-MODEL.json, when one exists', placeholder: 'file' },
  'out-dir': { describe: 'Fragment output directory', placeholder: 'dir' },
  'domain-hint': { describe: "The customer's real domain, for reporting only" },
}

const META = {
  usage: 'node ingest/scripts/render-webpage-items.mjs --run <runDir> --prefix <Prefix> [options]',
  description: 'Render the channel tree, the page table and routes.json from the crawl, in the benchmark\'s webpage-items.md shape.',
  examples: ['node ingest/scripts/render-webpage-items.mjs --run runs/r1 --prefix Lumen --brand "Lumen Works"'],
}

/** Archetype -> the page content type and template the spec will use, before the model renames them. */
const ARCHETYPE_TYPES = {
  home: { type: 'StandardContentPage', template: 'Home' },
  inner: { type: 'StandardContentPage', template: 'Inner' },
  listing: { type: 'ListingPage', template: 'Listing' },
  container: { type: 'ListingPage', template: 'Listing' },
  detail: { type: 'DetailPage', template: 'Detail' },
  article: { type: 'ArticlePage', template: 'Article' },
  person: { type: 'PersonPage', template: 'PersonDetail' },
  event: { type: 'EventPage', template: 'Event' },
  location: { type: 'StandardContentPage', template: 'Inner' },
  contact: { type: 'StandardContentPage', template: 'Inner' },
  search: { type: 'SearchPage', template: 'Search' },
}

export async function renderWebpageItems (options) {
  const run = resolve(options.run)
  const prefix = options.prefix
  const primary = options.primaryLanguage ?? 'en-US'
  const languages = (options.languages ?? []).length > 0 ? options.languages : [primary]
  const channelCode = options.channelCode ?? `${prefix}Web`
  const brand = options.brand ?? prefix

  const siteMap = await readJson(join(run, 'discovery', 'SITE-MAP.json'))
  const pageMap = await readJson(join(run, 'out', 'html_design', 'DESIGN-PAGE-MAP.json'))
  const copyIndex = await readJson(join(run, 'discovery', 'COPY-INDEX.json'), { pages: [] }).catch(() => ({ pages: [] }))
  const contentModel = options.contentModel === undefined
    ? undefined
    : await readJson(options.contentModel, undefined).catch(() => undefined)

  const copyByPageId = new Map((copyIndex.pages ?? []).map((page) => [page.pageId, page]))
  const siteByPageId = new Map(siteMap.pages.filter((page) => page.selected).map((page) => [page.pageId, page]))

  const routes = buildRoutes({ pageMap, siteMap, siteByPageId, copyByPageId, prefix, channelCode, languages, primary, contentModel })
  const tree = renderTree(routes, { brand, channelCode, primary, domain: options.domainHint ?? new URL(siteMap.target.url).hostname, languages, detected: siteMap.locales?.detected })
  const table = renderTable(routes, { languages, primary })

  return { routes, tree, table, channelCode, brand, primary, languages }
}

function buildRoutes ({ pageMap, siteMap, siteByPageId, copyByPageId, prefix, channelCode, languages, primary, contentModel }) {
  const typeFor = (archetype) => {
    const mapped = contentModel?.archetypes?.[archetype]?.pageType
    if (mapped !== undefined) return mapped
    return `${prefix}.${(ARCHETYPE_TYPES[archetype] ?? ARCHETYPE_TYPES.inner).type}`
  }
  const templateFor = (archetype) => `${prefix}.Templates.${(ARCHETYPE_TYPES[archetype] ?? ARCHETYPE_TYPES.inner).template}`
  const detected = siteMap.locales?.detected ?? []
  const at = (path, language) => localisePath(path, language, { primary, detected })

  /** @type {Map<string, object>} */
  const routes = new Map()
  for (const page of pageMap.pages) {
    const site = siteByPageId.get(page.pageId)
    const routeKey = page.routeKeyCandidate ?? site?.routeKeyCandidate ?? slugify(page.path)
    const archetype = normaliseArchetype(page.archetypeHint)
    const variants = {}
    variants[primary] = variantOf(page, copyByPageId.get(page.pageId), page.designFile)
    for (const [locale, designFile] of Object.entries(page.localeFiles ?? {})) {
      if (!languages.includes(locale)) continue
      const twinId = `${page.pageId}.${locale.split('-')[0]}`
      const twin = siteByPageId.get(twinId)
      variants[locale] = variantOf(
        { path: twin?.path ?? page.path, title: twin?.titleHint ?? page.title, url: twin?.url },
        copyByPageId.get(twinId),
        designFile,
      )
    }
    for (const [language, variant] of Object.entries(variants)) variant.path = at(variant.path, language)
    routes.set(routeKey, {
      routeKey,
      archetype,
      channel: channelCode,
      pageType: typeFor(archetype),
      template: templateFor(archetype),
      parentRouteKey: null,
      navOrder: site?.navOrder ?? null,
      inSitemap: true,
      container: false,
      variants,
      family: page.family,
      pageId: page.pageId,
    })
  }

  // Container nodes. A detail page cannot sit in the tree without its parent, and the parent is a
  // real routed page in Xperience even when the site never linked one.
  for (const route of [...routes.values()]) {
    const segments = route.routeKey.split('/').filter(Boolean)
    for (let depth = 1; depth < segments.length; depth += 1) {
      const parentKey = segments.slice(0, depth).join('/')
      if (routes.has(parentKey)) continue
      const path = `/${parentKey}`
      routes.set(parentKey, {
        routeKey: parentKey,
        archetype: 'container',
        channel: channelCode,
        pageType: typeFor('listing'),
        template: templateFor('listing'),
        parentRouteKey: null,
        navOrder: null,
        // A node nothing links to must not appear in the sitemap: it would advertise a page with no
        // content, and the smoke gate would then require a unique <title> for it.
        inSitemap: false,
        container: true,
        variants: Object.fromEntries(languages.map((language) => [language, {
          path: at(path, language),
          title: titleCase(segments[depth - 1]),
        }])),
        family: `${segments[depth - 1]}-container`,
        synthesised: 'no page was captured at this path, but its children depend on it being in the tree',
      })
    }
  }

  applyMenuGrouping(routes, siteMap.navigation, {
    primary, languages, detected, channelCode, containerType: typeFor('listing'), containerTemplate: templateFor('listing'),
  })

  // Parent links and sibling order.
  for (const route of routes.values()) {
    const segments = route.routeKey.split('/').filter(Boolean)
    route.parentRouteKey = segments.length <= 1 ? null : segments.slice(0, -1).join('/')
    if (route.routeKey === 'home') route.parentRouteKey = null
  }

  return [...routes.values()].sort(byTreeOrder)
}

/**
 * The header menu is the structure the owner wants mirrored. A top-level menu group becomes a container
 * node (or the page it links to), the captured pages the group names move under it with their URL paths,
 * menu order becomes navOrder, and every menu page records its menu path. Pages the menu never names keep
 * their crawl-derived place.
 */
export function applyMenuGrouping (routes, navigation, { primary, languages, detected = [], channelCode, containerType, containerTemplate }) {
  const items = navigation?.items ?? []
  if (items.length === 0) return routes
  const keyOf = (url) => {
    try {
      const parsed = new URL(url)
      return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '').toLowerCase() || '/'}`
    } catch { return undefined }
  }
  const byUrl = new Map()
  for (const route of routes.values()) {
    for (const variant of Object.values(route.variants)) {
      const key = variant.sourceUrl === undefined ? undefined : keyOf(variant.sourceUrl)
      if (key !== undefined && !byUrl.has(key)) byUrl.set(key, route)
    }
  }
  const routeFor = (item) => (item.href === undefined ? undefined : byUrl.get(keyOf(item.href)))
  const leavesOf = (item, trail) => [
    ...(item.href === undefined ? [] : [{ item, trail }]),
    ...item.children.flatMap((child) => leavesOf(child, [...trail, child.label])),
  ]
  const usedKeys = new Set(routes.keys())

  items.forEach((item, index) => {
    const own = routeFor(item)
    const members = []
    for (const { item: leaf, trail } of item.children.flatMap((child) => leavesOf(child, [item.label, child.label]))) {
      const route = routeFor(leaf)
      if (route === undefined || route === own || route.routeKey === 'home' || members.some((member) => member.route === route)) continue
      members.push({ route, trail })
    }
    if (members.length === 0) {
      if (own !== undefined && own.routeKey !== 'home') { own.navOrder = index; own.menuPath = [item.label] }
      return
    }
    let parent = own
    const reusable = routes.get(slugify(item.label))
    if (parent === undefined && reusable !== undefined && reusable.routeKey !== 'home') {
      // A heading without a link whose page exists at its slug (associationsite: "What We Do" and /what-we-do) is that page:
      // one node, so its children keep live's /what-we-do/advocacy rather than /what-we-do-menu/advocacy.
      parent = reusable
      parent.navOrder = index
      parent.menuPath = [item.label]
      if (reusable.container === true) for (const variant of Object.values(parent.variants)) variant.title = item.label
    }
    if (parent === undefined) {
      let key = slugify(item.label) || `menu-${index + 1}`
      while (usedKeys.has(key)) key = `${key}-menu`
      usedKeys.add(key)
      parent = {
        routeKey: key,
        archetype: 'container',
        channel: channelCode,
        pageType: containerType,
        template: containerTemplate,
        parentRouteKey: null,
        navOrder: index,
        inSitemap: false,
        container: true,
        variants: Object.fromEntries(languages.map((language) => [language, {
          path: localisePath(`/${key}`, language, { primary, detected }),
          title: item.label,
        }])),
        family: `${key}-container`,
        menuPath: [item.label],
        synthesised: 'a header menu group with no page of its own; the pages it names sit under it',
      }
      routes.set(key, parent)
    } else {
      parent.navOrder = index
      parent.menuPath = [item.label]
    }
    members.forEach(({ route, trail }, order) => {
      const leafKey = route.routeKey.split('/').pop()
      let newKey = `${parent.routeKey}/${leafKey}`
      if (newKey !== route.routeKey && usedKeys.has(newKey)) newKey = `${newKey}-${order + 1}`
      const oldKey = route.routeKey
      const oldPaths = Object.fromEntries(Object.entries(route.variants).map(([language, variant]) => [language, variant.path]))
      routes.delete(route.routeKey)
      usedKeys.delete(route.routeKey)
      route.routeKey = newKey
      usedKeys.add(newKey)
      routes.set(newKey, route)
      route.navOrder = order
      route.menuPath = trail
      for (const [language, variant] of Object.entries(route.variants)) {
        const leaf = variant.path.split('/').filter(Boolean).pop() ?? leafKey
        variant.path = localisePath(`/${[...parent.routeKey.split('/'), leaf].join('/')}`, language, { primary, detected })
      }
      // Its children move with it (associationsite: continuing-education-accreditation kept the old parent and failed the check).
      if (newKey === oldKey) return
      for (const descendant of [...routes.values()]) {
        if (!descendant.routeKey.startsWith(`${oldKey}/`)) continue
        routes.delete(descendant.routeKey)
        usedKeys.delete(descendant.routeKey)
        descendant.routeKey = `${newKey}${descendant.routeKey.slice(oldKey.length)}`
        usedKeys.add(descendant.routeKey)
        routes.set(descendant.routeKey, descendant)
        for (const [language, variant] of Object.entries(descendant.variants)) {
          const from = oldPaths[language]
          const to = route.variants[language]?.path
          if (from !== undefined && to !== undefined && variant.path.startsWith(`${from}/`)) variant.path = `${to}${variant.path.slice(from.length)}`
        }
      }
    })
  })
  // A container synthesised for a path whose pages all moved under a menu group would be an empty tree node.
  for (const route of [...routes.values()]) {
    if (route.container !== true || route.synthesised === undefined || route.menuPath !== undefined) continue
    if (![...routes.keys()].some((key) => key.startsWith(`${route.routeKey}/`))) routes.delete(route.routeKey)
  }
  return routes
}

function variantOf (page, copy, designFile) {
  const path = page.path === undefined || page.path === '' ? '/' : page.path
  return {
    path,
    title: cleanTitle(page.title ?? copy?.title ?? titleCase(path.split('/').filter(Boolean).pop() ?? 'Home')),
    slug: path === '/' ? undefined : slugify(path.split('/').filter(Boolean).pop() ?? ''),
    designFile,
    sourceUrl: page.url,
    // The schema says this is relative to `build_resources/content_source/`, and COPY-INDEX stores
    // it with that folder already on the front for readability. Carrying the prefix through would
    // make every binding resolve to `content_source/content_source/page-001.md`.
    contentSource: copy?.contentSource?.replace(/^content_source\//, ''),
  }
}

function normaliseArchetype (hint) {
  const allowed = new Set(['home', 'inner', 'listing', 'detail', 'person', 'article', 'event', 'location', 'search', 'container'])
  if (allowed.has(hint)) return hint
  if (hint === 'contact') return 'inner'
  return 'inner'
}

function byTreeOrder (left, right) {
  if (left.routeKey === 'home') return -1
  if (right.routeKey === 'home') return 1
  const leftSegments = left.routeKey.split('/')
  const rightSegments = right.routeKey.split('/')
  for (let index = 0; index < Math.max(leftSegments.length, rightSegments.length); index += 1) {
    const a = leftSegments[index]
    const b = rightSegments[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a !== b) return a.localeCompare(b, 'en')
  }
  return 0
}

/** The benchmark's ASCII channel tree. The spec writer copies this verbatim. */
export function renderTree (routes, { brand, channelCode, primary, domain, languages, detected = [] }) {
  const home = routes.find((route) => route.routeKey === 'home')
  const childrenOf = (parentKey) => routes.filter((route) => route.parentRouteKey === parentKey && route.routeKey !== 'home')

  // Two passes: build the rows, then pad. Padding to a guess makes every long title push the type
  // column out of alignment, and the tree is a thing a human reads.
  const rows = [{ branch: '/', title: home?.variants[primary]?.title ?? 'Home', type: home?.pageType ?? '', suffix: '' }]
  const walk = (parentKey, ancestors) => {
    const list = childrenOf(parentKey)
    list.forEach((route, index) => {
      const last = index === list.length - 1
      const prefix = ancestors.map((ancestorIsLast) => (ancestorIsLast ? '    ' : '│   ')).join('')
      rows.push({
        branch: `${prefix}${last ? '└── ' : '├── '}${route.routeKey.split('/').pop()}`,
        title: route.variants[primary]?.title ?? '',
        type: route.pageType,
        suffix: route.container ? '   (container)' : '',
      })
      walk(route.routeKey, [...ancestors, last])
    })
  }
  walk(null, [])

  const branchWidth = Math.max(...rows.map((row) => row.branch.length)) + 2
  const titleWidth = Math.max(...rows.map((row) => row.title.length)) + 2
  const lines = [
    '```',
    `${brand} (${primary})${domain === undefined ? '' : ` - ${domain}`}   channel code name ${channelCode}`,
    ...rows.map((row) => `${row.branch.padEnd(branchWidth)}${row.title.padEnd(titleWidth)}${row.type}${row.suffix}`),
    '```',
  ]
  if (languages.length > 1) {
    lines.push('', `The primary language ${primary} carries no URL path prefix. ${languages.filter((language) => language !== primary).map((language) => `${language} is served under \`${cultureUrlPrefix(language, detected)}/\``).join('; ')}.`)
  }
  return lines.join('\n')
}

/** The benchmark's page table: Path | Route key | Page type | Template | Name | Notes. */
export function renderTable (routes, { languages, primary }) {
  const lines = [
    '| Path | Route key | Page type | Template | Name | Notes |',
    '| --- | --- | --- | --- | --- | --- |',
  ]
  for (const route of routes) {
    const variant = route.variants[primary]
    const notes = []
    if (route.container) notes.push('Structural container: nothing links to it, excluded from the sitemap, no widget placed')
    if (route.menuPath !== undefined) notes.push(`Menu: ${route.menuPath.join(' › ')}`)
    if (route.archetype === 'home') notes.push('No breadcrumb')
    if (variant?.contentSource !== undefined) notes.push(`Copy: \`${variant.contentSource}\``)
    if (variant?.designFile !== undefined) notes.push(`Design: \`${variant.designFile}\``)
    lines.push(`| \`${variant?.path ?? '/'}\` | \`${route.routeKey}\` | \`${route.pageType}\` | \`${route.template.replace(/^[^.]+\./, '.')}\` | ${variant?.title ?? ''} | ${notes.join('; ') || '-'} |`)
  }
  if (languages.length > 1) {
    lines.push('', '### Language variants', '', `| Route key | ${languages.map((language) => language).join(' | ')} |`, `| --- | ${languages.map(() => '---').join(' | ')} |`)
    for (const route of routes) {
      lines.push(`| \`${route.routeKey}\` | ${languages.map((language) => {
        const variant = route.variants[language]
        return variant === undefined ? '_missing_' : `\`${variant.path}\``
      }).join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

function cleanTitle (title) {
  // Page titles carry the brand as a suffix far more often than not; the page NAME is the part
  // before the separator, and using the whole title makes every node in the tree read identically.
  const value = String(title ?? '').trim()
  const split = /^(.*?)\s+[-|–—]\s+.+$/.exec(value)
  return (split === null ? value : split[1]).trim() || 'Untitled'
}

function titleCase (value) {
  return String(value ?? '').split(/[-_]/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ') || 'Home'
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  const run = resolve(options.run)
  const outDir = options.outDir ?? join(run, 'spec', 'fragments')
  const { routes, tree, table, channelCode, brand, primary, languages } = await renderWebpageItems(options)
  await writeText(join(outDir, 'webpage-items.tree.md'), tree)
  await writeText(join(outDir, 'webpage-items.table.md'), table)
  await writeJson(join(outDir, 'routes.json'), {
    schemaVersion: 1,
    kind: 'route-skeleton',
    generatedAt: new Date().toISOString(),
    note: 'Structure derived from the crawl. A specification uses these route keys, parents and paths verbatim; renaming one breaks the lookups stages 03, 04 and 05 depend on.',
    channel: { codeName: channelCode, displayName: brand, primaryLanguage: primary, languages },
    routes: routes.map(({ family, pageId, synthesised, ...route }) => ({ ...route, family, pageId, synthesised })),
  })
  process.stdout.write(`${JSON.stringify({
    ok: true,
    kind: 'webpage-items-summary',
    routes: routes.length,
    containers: routes.filter((route) => route.container).length,
    archetypes: [...new Set(routes.map((route) => route.archetype))].sort((left, right) => left.localeCompare(right, 'en')),
    languages,
    out: outDir,
  })}\n`)
  return 0
}

if (isMain(import.meta.url)) await runMain(main)
