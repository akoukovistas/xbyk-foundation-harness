// URL normalisation, same-origin rules, exclusion rules and filename derivation.
//
// The dedupe key is the whole point of this module: a crawl that visits `/about`, `/about/`,
// `/About`, `/about?utm_source=x` and `/about#team` as five pages produces five design files and
// five page items, and nothing downstream can recover from that.

const DEFAULT_KEEP_QUERY = ['page', 'id', 'lang', 'culture']

const INDEX_FILES = new Set(['index.html', 'index.htm', 'index.php', 'default.aspx', 'default.asp', 'home.html'])

const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|_ga$|msclkid$|ref$|source$)/i

const BINARY_EXTENSIONS = new Set([
  '.pdf', '.zip', '.rar', '.7z', '.gz', '.tar', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.svg', '.ico', '.bmp', '.tif', '.tiff',
  '.mp4', '.webm', '.mov', '.avi', '.mp3', '.wav', '.ogg', '.dmg', '.exe', '.msi', '.pkg',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.rss', '.atom',
])

/**
 * Path patterns excluded by default, each with the reason recorded in SITE-MAP `excluded[]`.
 * Order matters only for which reason is reported first.
 */
export const DEFAULT_EXCLUSIONS = [
  { reason: 'auth', pattern: /^\/(login|signin|sign-in|register|signup|sign-up|account|profile|my-account|logout|password)(\/|$)/i },
  // Sign-in pages a CMS or membership system nests anywhere (councilsite /iCore/Contacts/Sign_In.aspx, associationsite /AA/Login).
  { reason: 'auth', pattern: /(^|\/)(log-?in|log_in|sign-?in|sign_in|log-?out|sign-?out)(\.[a-z]{2,5})?(\/|$)/i },
  { reason: 'commerce', pattern: /^\/(cart|basket|checkout|order|payment|wishlist)(\/|$)/i },
  { reason: 'admin', pattern: /^\/(wp-admin|wp-login|umbraco|admin|administrator|cms|dashboard|kentico-api)(\/|$)/i },
  { reason: 'search', pattern: /^\/(search|suche|hledani|recherche)(\/|$)/i },
  // Archives nest under a section as often as they sit at the root: `/blog/tag/river` is the same
  // kind of page as `/tag/river` and both are generated listings, not authored content.
  { reason: 'taxonomy-archive', pattern: /(^|\/)(tag|tags|author|authors|category|categories|archive|archives)\//i },
  { reason: 'pagination', pattern: /\/page\/\d+(\/|$)/i },
  { reason: 'feed', pattern: /(\/feed|\/rss|\/atom)(\/|$)|\.(rss|atom)$/i },
  { reason: 'api', pattern: /^\/(api|wp-json|graphql|umbraco\/delivery)(\/|$)/i },
  { reason: 'infrastructure', pattern: /^\/(cdn-cgi|_next\/static|static\/chunks|\.well-known)(\/|$)/i },
  // Error and access pages a CMS routes like content (councilsite /page-not-found, associationsite /access-denied).
  { reason: 'error-page', pattern: /(^|\/)(page-not-found|not-found|404|error|access-denied|forbidden|unauthori[sz]ed)(\/|$)/i },
  // A CMS copy that kept its original slug plus a 32-hex suffix (councilsite /home-153041486aafb5aafbdd512a9fd6dbcf).
  { reason: 'cms-duplicate', pattern: /-[0-9a-f]{32}(\/|$)/i },
  // Leftover working copies of a section (councilsite /annual-conference-dev, /annual-conference-old).
  { reason: 'stale-copy', pattern: /(^|\/)[^/]+-(dev|old|test|staging|backup|copy)(\/|$)/i },
  { reason: 'html-sitemap', pattern: /^\/(sitemap|site-map)(\/|$)/i },
]

const QUERY_EXCLUSIONS = [
  { reason: 'search', keys: ['s', 'q', 'query', 'search', 'keyword'] },
  { reason: 'comment', keys: ['replytocom'] },
]

/**
 * Normalise a URL for identity purposes.
 * @param {string} input
 * @param {{ base?: string, keepQuery?: string[] }} [options]
 * @returns {{ url: string, key: string, origin: string, host: string, path: string, query: string } | undefined}
 */
export function normaliseUrl (input, options = {}) {
  const { base, keepQuery = DEFAULT_KEEP_QUERY } = options
  let parsed
  try {
    parsed = new URL(input, base)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  parsed.hash = ''

  let path = parsed.pathname.replace(/\/{2,}/g, '/')
  const lastSegment = path.split('/').pop() ?? ''
  if (INDEX_FILES.has(lastSegment.toLowerCase())) path = path.slice(0, path.length - lastSegment.length)
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  if (path === '') path = '/'

  const kept = [...parsed.searchParams.entries()]
    .filter(([name]) => keepQuery.includes(name.toLowerCase()) && !TRACKING_PARAMS.test(name))
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
  const query = kept.length === 0 ? '' : `?${kept.map(([name, value]) => `${name}=${value}`).join('&')}`

  const host = parsed.hostname.toLowerCase()
  const port = parsed.port === '' || parsed.port === '80' || parsed.port === '443' ? '' : `:${parsed.port}`
  const origin = `${parsed.protocol}//${host}${port}`
  return {
    url: `${origin}${path}${query}`,
    // Identity ignores scheme and a leading `www.`: http/https and www/apex are the same page.
    key: `${host.replace(/^www\./, '')}${port}${decodeURIComponent(path).toLowerCase()}${query}`,
    origin,
    host,
    path,
    query,
  }
}

/** `www.example.com` and `example.com` are the same site; an explicit allow list widens it. */
export function isSameSite (host, targetHost, allowedHosts = []) {
  const strip = (value) => value.toLowerCase().replace(/^www\./, '')
  if (strip(host) === strip(targetHost)) return true
  return allowedHosts.some((allowed) => strip(allowed) === strip(host))
}

/**
 * Why this URL must not be captured, or undefined when it may be.
 * @returns {string | undefined} the exclusion reason
 */
export function exclusionReason (url, { extraExcludes = [], includes = [] } = {}) {
  const parsed = normaliseUrl(url)
  if (parsed === undefined) return 'unparseable'
  const extension = fileExtension(parsed.path)
  if (extension !== undefined && BINARY_EXTENSIONS.has(extension)) {
    return extension === '.pdf' ? 'binary:pdf' : `binary:${extension.slice(1)}`
  }
  for (const { reason, pattern } of DEFAULT_EXCLUSIONS) {
    if (pattern.test(parsed.path)) return reason
  }
  let search
  try {
    search = new URL(url).searchParams
  } catch {
    search = new URLSearchParams()
  }
  for (const { reason, keys } of QUERY_EXCLUSIONS) {
    if (keys.some((key) => search.has(key))) return `query:${reason}`
  }
  for (const pattern of extraExcludes) {
    if (new RegExp(pattern).test(parsed.path)) return `user:${pattern}`
  }
  if (includes.length > 0 && !includes.some((pattern) => new RegExp(pattern).test(parsed.path))) {
    return 'not-included'
  }
  return undefined
}

export function fileExtension (path) {
  const match = /\.[A-Za-z0-9]{1,5}$/.exec(path)
  return match === null ? undefined : match[0].toLowerCase()
}

/** ASCII slug, hyphenated, capped, never empty. */
export function slugify (text, { max = 60 } = {}) {
  const slug = String(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, max)
    .replace(/-+$/, '')
  return slug === '' ? 'page' : slug
}

/**
 * Route-key candidate for a path: the path minus the leading slash and minus a locale prefix,
 * lower-cased. `/cs/sluzby/alpha` with prefix `/cs` becomes `sluzby/alpha`.
 */
export function routeKeyCandidate (path, localePrefix) {
  let value = path
  if (localePrefix !== undefined && localePrefix !== '' && value.toLowerCase().startsWith(localePrefix.toLowerCase())) {
    value = value.slice(localePrefix.length)
  }
  value = value.replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase()
  if (value === '') return 'home'
  return value.split('/').map((segment) => slugify(segment)).join('/')
}

/** Last path segment as a slug candidate. */
export function slugCandidate (path) {
  const segments = path.split('/').filter(Boolean)
  return segments.length === 0 ? 'home' : slugify(segments[segments.length - 1])
}

/**
 * Flat design filename for a page. Collisions are resolved by the caller prefixing the parent
 * segment; this returns the preferred base name only.
 */
export function designFileName (path) {
  const segments = path.split('/').filter(Boolean)
  if (segments.length === 0) return 'home'
  return slugify(segments[segments.length - 1])
}

/** The family key for a path: the path template with the last segment replaced by `*`. */
export function familyTemplate (path) {
  const segments = path.split('/').filter(Boolean)
  if (segments.length === 0) return '/'
  if (segments.length === 1) return `/${segments[0]}`
  return `/${segments.slice(0, -1).join('/')}/*`
}

export { DEFAULT_KEEP_QUERY, BINARY_EXTENSIONS }
