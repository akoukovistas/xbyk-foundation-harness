// Locale detection helpers.
//
// Xperience wants a full culture (`cs-CZ`), while a site usually declares a bare language
// (`lang="cs"`, `/cs/`). The mapping below is the default region per language; a `-Languages`
// value from the user always wins over it, and every promotion is recorded as evidence so a
// reader can see that `cs` became `cs-CZ` by convention rather than by observation.

/** Default region for a bare language code. Extend deliberately; a wrong guess is visible. */
export const DEFAULT_REGION = {
  en: 'US', cs: 'CZ', sk: 'SK', de: 'DE', fr: 'FR', es: 'ES', it: 'IT', nl: 'NL', pl: 'PL',
  pt: 'PT', da: 'DK', sv: 'SE', nb: 'NO', no: 'NO', fi: 'FI', hu: 'HU', ro: 'RO', bg: 'BG',
  el: 'GR', tr: 'TR', ru: 'RU', uk: 'UA', ja: 'JP', ko: 'KR', zh: 'CN', ar: 'SA', he: 'IL',
  hi: 'IN', th: 'TH', vi: 'VN', id: 'ID', sl: 'SI', hr: 'HR', sr: 'RS', et: 'EE', lv: 'LV',
  lt: 'LT', ca: 'ES', is: 'IS', ga: 'IE',
}

const CULTURE_PATTERN = /^([a-z]{2,3})(?:-([A-Za-z]{4}))?(?:-([A-Za-z]{2}))?$/

/**
 * Normalise a language tag to an Xperience culture.
 * @param {string} tag e.g. `cs`, `cs-cz`, `pt-BR`, `zh-Hant-TW`
 * @returns {{ culture: string, language: string, promoted: boolean } | undefined}
 */
export function toCulture (tag) {
  if (typeof tag !== 'string') return undefined
  const cleaned = tag.trim().replace(/_/g, '-')
  if (cleaned === '' || cleaned.toLowerCase() === 'x-default') return undefined
  const match = CULTURE_PATTERN.exec(cleaned)
  if (match === null) return undefined
  const language = match[1].toLowerCase()
  const script = match[2] === undefined ? undefined : `${match[2][0].toUpperCase()}${match[2].slice(1).toLowerCase()}`
  let region = match[3]?.toUpperCase()
  const promoted = region === undefined
  if (region === undefined) region = DEFAULT_REGION[language]
  if (region === undefined) return { culture: script === undefined ? language : `${language}-${script}`, language, promoted: false }
  return {
    culture: [language, script, region].filter(Boolean).join('-'),
    language,
    promoted,
  }
}

/** The path without its locale prefix (`/cs/zoo` -> `/zoo`, `/cs` -> `/`); unchanged when the prefix is absent. */
export function stripLocalePrefix (path, prefix) {
  if (typeof path !== 'string' || typeof prefix !== 'string' || prefix === '' || prefix === '/') return path
  const normalised = prefix.replace(/\/+$/, '')
  if (path === normalised || path === `${normalised}/`) return '/'
  return path.startsWith(`${normalised}/`) ? path.slice(normalised.length) : path
}

/** True when the first path segment looks like a language or culture code. */
export function localePathPrefix (path) {
  const segments = path.split('/').filter(Boolean)
  if (segments.length === 0) return undefined
  const candidate = segments[0]
  if (!/^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$/.test(candidate)) return undefined
  const culture = toCulture(candidate)
  if (culture === undefined) return undefined
  // Reject segments that are plausible words rather than language codes.
  if (!Object.hasOwn(DEFAULT_REGION, culture.language) && !/^[a-z]{2}-[A-Z]{2}$/.test(candidate)) return undefined
  return { prefix: `/${candidate}`, culture: culture.culture, language: culture.language }
}

/**
 * The culture the caller declared for a language, when one was declared: a page tagged `en-EN` or
 * `en-GB` on a build that serves `en-US` is an `en-US` page. Undeclared languages keep their culture.
 */
export function canonicalCulture (culture, authoritative = []) {
  if (typeof culture !== 'string') return culture
  const language = culture.split('-')[0].toLowerCase()
  const declared = authoritative.map((tag) => toCulture(tag)?.culture).filter(Boolean)
  return declared.find((candidate) => candidate.split('-')[0].toLowerCase() === language) ?? culture
}

/**
 * Merge locale signals into a detection result.
 * @param {{ htmlLang: Map<string,string[]>, hreflang: Map<string,string[]>, pathPrefix: Map<string,string[]>,
 *           hostPrefix: Map<string,string[]>, switcher: {found: boolean, selectorHint?: string, evidencePageId?: string} }} signals
 * @param {{ primaryHint?: string }} [options]
 */
export function resolveLocales (signals, options = {}) {
  const authoritative = options.authoritative ?? []
  const detected = new Map()
  const record = (tag, signal, urls, weight) => {
    const culture = toCulture(tag)
    if (culture === undefined) return
    const cultureName = canonicalCulture(culture.culture, authoritative)
    const folded = cultureName !== culture.culture
    const existing = detected.get(cultureName) ?? {
      code: culture.language,
      culture: cultureName,
      pathPrefix: undefined,
      host: undefined,
      pageCount: 0,
      score: 0,
      promotedRegion: culture.promoted && !folded,
      evidence: [],
    }
    existing.score += weight
    existing.pageCount = Math.max(existing.pageCount, urls.length)
    existing.evidence.push(`${signal}: ${urls.length} url(s), e.g. ${urls[0] ?? 'n/a'}`)
    if (folded) existing.evidence.push(`${signal}: ${tag} folded into ${cultureName}, the culture the caller declared for ${culture.language}`)
    detected.set(cultureName, existing)
  }

  for (const [tag, urls] of signals.hreflang) record(tag, 'hreflang', urls, 100)
  for (const [tag, urls] of signals.pathPrefix) {
    record(tag, 'path-prefix', urls, urls.length >= 3 ? 80 : 40)
    const cultureName = canonicalCulture(toCulture(tag)?.culture, authoritative)
    if (cultureName !== undefined && detected.has(cultureName)) detected.get(cultureName).pathPrefix = `/${tag}`
  }
  for (const [tag, urls] of signals.htmlLang) record(tag, 'html-lang', urls, 50)
  for (const [tag, urls] of signals.hostPrefix) {
    record(tag, 'host', urls, 45)
    const cultureName = canonicalCulture(toCulture(tag)?.culture, authoritative)
    if (cultureName !== undefined && detected.has(cultureName)) detected.get(cultureName).host = urls[0]
  }

  const list = [...detected.values()].sort((left, right) => right.score - left.score || left.culture.localeCompare(right.culture, 'en'))
  for (const entry of list) {
    entry.evidence.sort((left, right) => left.localeCompare(right, 'en'))
    if (entry.promotedRegion) entry.evidence.push(`region ${entry.culture.split('-').pop()} added by convention, not observed`)
  }
  const primaryFromHint = options.primaryHint === undefined ? undefined : toCulture(options.primaryHint)?.culture
  const defaultCulture = (primaryFromHint !== undefined && list.some((entry) => entry.culture === primaryFromHint))
    ? primaryFromHint
    : (list.find((entry) => entry.pathPrefix === undefined)?.culture ?? list[0]?.culture)

  const strategy = list.some((entry) => entry.pathPrefix !== undefined)
    ? 'path-prefix'
    : (signals.hreflang.size > 0 ? 'hreflang' : (list.length > 1 ? 'host' : 'single'))

  return {
    strategy,
    default: defaultCulture,
    detected: list.map(({ score, promotedRegion, ...rest }) => ({ ...rest, confidence: score >= 100 ? 'high' : score >= 50 ? 'medium' : 'low' })),
    switcher: signals.switcher,
  }
}

/**
 * The URL path prefix a non-primary culture is served under: the source site's own prefix for it when the
 * crawl detected one (countysite.example serves Irish under `/ga-ie/`, not `/ga/`), otherwise the language code.
 * @param {string} culture
 * @param {Array<{ culture: string, pathPrefix?: string }>} [detected] SITE-MAP.json `locales.detected`
 */
export function cultureUrlPrefix (culture, detected = []) {
  const own = detected.find((entry) => entry.culture === culture)?.pathPrefix
  return own === undefined ? `/${culture.split('-')[0].toLowerCase()}` : own.toLowerCase()
}

/**
 * A crawled path re-rooted for one culture. A detected locale prefix comes off first (countysite.example's English
 * pages sit under `/en-ie/`), so a variant's prefix replaces the primary's rather than stacking on it
 * (`/ga/en-ie/home`); the primary culture is then served at the root and every other under its prefix.
 */
export function localisePath (path, culture, { primary, detected = [] }) {
  const lower = path.toLowerCase()
  const found = detected
    .map((entry) => entry.pathPrefix?.toLowerCase())
    .find((prefix) => prefix !== undefined && (lower === prefix || lower.startsWith(`${prefix}/`)))
  const bare = found === undefined ? path : (path.slice(found.length) || '/')
  if (culture === primary) return bare
  const prefix = cultureUrlPrefix(culture, detected)
  return bare === '/' ? `${prefix}/` : `${prefix}${bare}`
}
