// The asset store behind the design mirror.
//
// Three rules it exists to enforce, none of which a plain download loop gets right:
//
//  - ONE FILE PER BYTE SEQUENCE. A CDN serves the same photograph at a dozen resizer URLs. Hashing
//    the response and folding duplicates is what keeps a 40-page mirror from carrying 300 copies
//    of the same hero.
//  - A BUDGET WITH A STATED VICTIM. When the corpus is over budget something has to go, and the
//    only acceptable version of that is a recorded eviction with a reason - `dropped[]` in the
//    manifest - because the preflight gate refuses a design page that references a dropped asset.
//  - A HOTLINK 403 IS NOT A MISSING IMAGE. Retrying with a Referer recovers most of them; the rest
//    become a placeholder of the right dimensions so the layout still reads.

import { extname } from 'node:path'
import { Fetcher } from './http.mjs'
import { ensureDir, sha1, writeBinary } from './io.mjs'
import { fileExtension, slugify } from './url.mjs'

const RASTER = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif', '.tif', '.tiff', '.bmp'])
const VIDEO = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv'])
const FONT = new Set(['.woff2', '.woff', '.ttf', '.otf', '.eot'])

/** Eviction weight per role: losing a logo costs more than losing the eighth gallery photo. */
const ROLE_WEIGHT = { logo: 100, hero: 40, favicon: 30, font: 90, content: 10, background: 8, gallery: 6, video: 4, unknown: 5 }

export class AssetStore {
  /**
   * @param {{ outDir: string, budgetBytes: number, maxImagePx: number, imageQuality: number,
   *           maxVideoBytes: number, fetcher?: Fetcher, sharp?: unknown, concurrency?: number }} options
   */
  constructor (options) {
    this.outDir = options.outDir
    this.budgetBytes = options.budgetBytes
    this.maxImagePx = options.maxImagePx
    this.imageQuality = options.imageQuality ?? 82
    this.maxVideoBytes = options.maxVideoBytes
    this.concurrency = options.concurrency ?? 4
    this.sharp = options.sharp
    this.fetcher = options.fetcher ?? new Fetcher({ delayMs: 0 })
    /** @type {Map<string, object>} */
    this.assets = new Map()
    /** @type {{sourceUrl: string, reason: string}[]} */
    this.dropped = []
    this.warnings = []
  }

  /**
   * Record that something references this URL. Safe to call repeatedly; usage accumulates.
   * @returns {object} the asset record (its `file` is only final after `resolve()`)
   */
  register (sourceUrl, { kind, role, group, alt, width, height, usedOn, viaCss } = {}) {
    if (typeof sourceUrl !== 'string' || sourceUrl === '') return undefined
    if (sourceUrl.startsWith('data:') || sourceUrl.startsWith('blob:')) return undefined
    let absolute
    try {
      absolute = new URL(sourceUrl).href
    } catch {
      return undefined
    }
    const existing = this.assets.get(absolute)
    const record = existing ?? {
      id: `asset-${sha1(absolute).slice(0, 10)}`,
      sourceUrl: absolute,
      kind: kind ?? kindOf(absolute),
      role: role ?? 'unknown',
      group: group ?? 'misc',
      alt: alt === undefined || alt === '' ? undefined : alt,
      width,
      height,
      usedOn: [],
      cssUsage: [],
      rights: 'unknown',
      state: 'pending',
    }
    if (existing === undefined) this.assets.set(absolute, record)
    if (role !== undefined && ROLE_WEIGHT[role] > ROLE_WEIGHT[record.role]) record.role = role
    if (group !== undefined && record.group === 'misc') record.group = group
    if (record.alt === undefined && alt !== undefined && alt !== '') record.alt = alt
    if (record.width === undefined && width !== undefined) record.width = width
    if (record.height === undefined && height !== undefined) record.height = height
    if (usedOn !== undefined && !record.usedOn.some((entry) => entry.pageId === usedOn.pageId && entry.selectorHint === usedOn.selectorHint)) {
      record.usedOn.push(usedOn)
    }
    if (viaCss !== undefined && !record.cssUsage.includes(viaCss)) record.cssUsage.push(viaCss)
    return record
  }

  /** Download, transcode and budget every registered asset. */
  async resolve ({ referer } = {}) {
    const pending = [...this.assets.values()]
    await ensureDir(this.outDir)
    const bySha = new Map()

    const worker = async (queue) => {
      while (queue.length > 0) {
        const asset = queue.shift()
        await this.#download(asset, { referer })
      }
    }
    const queue = [...pending]
    await Promise.all(Array.from({ length: Math.min(this.concurrency, Math.max(1, queue.length)) }, () => worker(queue)))

    // Fold byte-identical downloads onto one file, keeping the richest metadata.
    for (const asset of pending) {
      if (asset.state !== 'fetched') continue
      const twin = bySha.get(asset.sha1)
      if (twin === undefined) {
        bySha.set(asset.sha1, asset)
        continue
      }
      asset.state = 'duplicate'
      asset.duplicateOf = twin.id
      twin.usedOn.push(...asset.usedOn.filter((entry) => !twin.usedOn.some((other) => other.pageId === entry.pageId && other.selectorHint === entry.selectorHint)))
      twin.cssUsage.push(...asset.cssUsage.filter((entry) => !twin.cssUsage.includes(entry)))
      if (twin.alt === undefined) twin.alt = asset.alt
    }

    await this.#applyBudget()
    await this.#writeFiles()
    return this.manifest()
  }

  async #download (asset, { referer }) {
    if (asset.kind === 'video' && this.maxVideoBytes === 0) {
      asset.state = 'dropped'
      this.dropped.push({ sourceUrl: asset.sourceUrl, reason: 'video:disabled' })
      return
    }
    let response = await this.fetcher.fetch(asset.sourceUrl, { accept: acceptFor(asset.kind) })
    // Hotlink protection answers 403 to a request with no Referer. Retrying once with the page's
    // own origin is what the browser did when the design was captured.
    if (response.status === 403 && referer !== undefined) {
      asset.hotlinkRetry = true
      response = await this.fetcher.fetch(asset.sourceUrl, { accept: acceptFor(asset.kind), headers: { referer } })
    }
    if (!response.ok || response.body === undefined) {
      asset.state = 'failed'
      asset.error = response.error ?? `HTTP ${response.status}`
      this.dropped.push({ sourceUrl: asset.sourceUrl, reason: `fetch:${response.status === 0 ? asset.error : response.status}` })
      return
    }
    asset.contentType = response.headers.get('content-type') ?? undefined
    asset.originalBytes = response.body.length
    asset.buffer = response.body
    asset.sha1 = sha1(response.body)
    asset.state = 'fetched'
    if (asset.kind === 'video' && response.body.length > this.maxVideoBytes) {
      asset.state = 'dropped'
      asset.buffer = undefined
      this.dropped.push({ sourceUrl: asset.sourceUrl, reason: `video:over-cap ${response.body.length} > ${this.maxVideoBytes} bytes` })
      return
    }
    await this.#transcode(asset)
  }

  /**
   * Downscale and transcode a raster. SVG is left alone (it is already small and lossless), and so
   * is anything under 100 KB - re-encoding a small image costs CPU and usually gains nothing.
   */
  async #transcode (asset) {
    asset.bytes = asset.buffer.length
    asset.extension = fileExtension(new URL(asset.sourceUrl).pathname) ?? extensionFromType(asset.contentType) ?? ''
    if (asset.kind !== 'image' || asset.extension === '.svg' || !RASTER.has(asset.extension)) return
    if (this.sharp === undefined) {
      asset.transcode = 'skipped:no-sharp'
      return
    }
    if (this.maxImagePx === 0) {
      asset.transcode = 'skipped:disabled'
      return
    }
    try {
      const image = this.sharp(asset.buffer)
      const metadata = await image.metadata()
      asset.width = asset.width ?? metadata.width
      asset.height = asset.height ?? metadata.height
      const longEdge = Math.max(metadata.width ?? 0, metadata.height ?? 0)
      const needsResize = longEdge > this.maxImagePx
      const needsRecompress = asset.buffer.length > 200 * 1024
      if (!needsResize && !needsRecompress) {
        asset.transcode = 'none'
        return
      }
      let pipeline = this.sharp(asset.buffer, { animated: asset.extension === '.gif' })
      if (needsResize) pipeline = pipeline.resize({ width: metadata.width >= metadata.height ? this.maxImagePx : undefined, height: metadata.height > metadata.width ? this.maxImagePx : undefined, withoutEnlargement: true })
      const output = await pipeline.webp({ quality: this.imageQuality }).toBuffer({ resolveWithObject: true })
      // Only keep the transcode when it actually helped; a webp larger than the original is a loss.
      if (output.data.length >= asset.buffer.length && !needsResize) {
        asset.transcode = 'none:no-gain'
        return
      }
      asset.downscaledFrom = needsResize ? { width: metadata.width, height: metadata.height } : undefined
      asset.buffer = output.data
      asset.bytes = output.data.length
      asset.width = output.info.width
      asset.height = output.info.height
      asset.extension = '.webp'
      asset.transcode = needsResize ? `resized to ${output.info.width}x${output.info.height}, webp q${this.imageQuality}` : `webp q${this.imageQuality}`
    } catch (error) {
      asset.transcode = 'failed'
      this.warnings.push(`could not transcode ${asset.sourceUrl}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Greedy eviction by usefulness: usage count times role weight, cheapest first. */
  async #applyBudget () {
    const live = [...this.assets.values()].filter((asset) => asset.state === 'fetched')
    let total = live.reduce((sum, asset) => sum + (asset.bytes ?? 0), 0)
    if (total <= this.budgetBytes) return
    const ranked = [...live].sort((left, right) => usefulness(left) - usefulness(right) || (right.bytes ?? 0) - (left.bytes ?? 0))
    for (const asset of ranked) {
      if (total <= this.budgetBytes) break
      if (asset.role === 'logo' || asset.role === 'font') continue
      total -= asset.bytes ?? 0
      asset.state = 'dropped'
      asset.buffer = undefined
      this.dropped.push({ sourceUrl: asset.sourceUrl, reason: `budget: evicted at ${formatBytes(this.budgetBytes)} cap (used on ${asset.usedOn.length} page(s), role ${asset.role})` })
    }
    this.warnings.push(`asset budget ${formatBytes(this.budgetBytes)} exceeded; ${this.dropped.filter((entry) => entry.reason.startsWith('budget:')).length} asset(s) evicted`)
  }

  async #writeFiles () {
    const used = new Set()
    for (const asset of [...this.assets.values()].sort((left, right) => left.sourceUrl.localeCompare(right.sourceUrl, 'en'))) {
      if (asset.state !== 'fetched') continue
      const base = slugify(baseName(asset.sourceUrl).replace(/\.[A-Za-z0-9]+$/, ''), { max: 48 })
      let file = `${asset.group}/${base}${asset.extension}`
      if (used.has(file)) file = `${asset.group}/${base}-${asset.sha1.slice(0, 6)}${asset.extension}`
      used.add(file)
      asset.file = file
      await writeBinary(`${this.outDir}/${file}`, asset.buffer)
      asset.buffer = undefined
    }
    // A duplicate points at the file its twin wrote.
    for (const asset of this.assets.values()) {
      if (asset.state !== 'duplicate') continue
      const twin = [...this.assets.values()].find((entry) => entry.id === asset.duplicateOf)
      asset.file = twin?.file
    }
  }

  /**
   * The mirror path for a source URL, or undefined when it did not survive. `undefined` is the
   * signal the rewriter turns into a placeholder - never a dangling reference.
   */
  pathFor (sourceUrl, { fromDepth = 0 } = {}) {
    let absolute
    try {
      absolute = new URL(sourceUrl).href
    } catch {
      return undefined
    }
    const asset = this.assets.get(absolute)
    if (asset === undefined || asset.file === undefined) return undefined
    return `${'../'.repeat(fromDepth + 1)}assets/${asset.file}`
  }

  get (sourceUrl) {
    try {
      return this.assets.get(new URL(sourceUrl).href)
    } catch {
      return undefined
    }
  }

  manifest () {
    const assets = [...this.assets.values()]
      .filter((asset) => asset.state === 'fetched')
      .sort((left, right) => (left.file ?? '').localeCompare(right.file ?? '', 'en'))
      .map((asset) => ({
        id: asset.id,
        file: asset.file,
        sourceUrl: asset.sourceUrl,
        kind: asset.kind,
        role: asset.role,
        bytes: asset.bytes,
        originalBytes: asset.originalBytes,
        sha1: asset.sha1,
        dimensions: asset.width === undefined ? undefined : { width: asset.width, height: asset.height },
        downscaledFrom: asset.downscaledFrom,
        transcode: asset.transcode,
        alt: asset.alt,
        contentType: asset.contentType,
        rights: asset.rights,
        hotlinkRetry: asset.hotlinkRetry,
        usedOn: [...asset.usedOn].sort((left, right) => left.pageId.localeCompare(right.pageId, 'en')),
        cssUsage: [...asset.cssUsage].sort((left, right) => left.localeCompare(right, 'en')),
      }))
    return {
      schemaVersion: 1,
      kind: 'asset-manifest',
      totals: {
        files: assets.length,
        bytes: assets.reduce((sum, asset) => sum + (asset.bytes ?? 0), 0),
        originalBytes: assets.reduce((sum, asset) => sum + (asset.originalBytes ?? 0), 0),
        budgetBytes: this.budgetBytes,
        duplicatesFolded: [...this.assets.values()].filter((asset) => asset.state === 'duplicate').length,
      },
      assets,
      dropped: [...this.dropped].sort((left, right) => left.sourceUrl.localeCompare(right.sourceUrl, 'en')),
      warnings: this.warnings,
    }
  }
}

/** A grey placeholder of the recorded shape. SVG so it costs nothing and needs no image library. */
export function placeholderSvg ({ width = 1200, height = 675, label = 'image unavailable' } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(label)}" data-placeholder="true">
  <rect width="${width}" height="${height}" fill="#e5e7eb"/>
  <text x="${Math.round(width / 2)}" y="${Math.round(height / 2)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${Math.max(12, Math.round(width / 40))}" fill="#9ca3af">${escapeXml(label)}</text>
</svg>
`
}

function escapeXml (value) {
  return String(value).replace(/[<>&"']/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[character]))
}

export function kindOf (url) {
  const extension = fileExtension(new URL(url).pathname) ?? ''
  if (RASTER.has(extension) || extension === '.svg' || extension === '.ico') return 'image'
  if (VIDEO.has(extension)) return 'video'
  if (FONT.has(extension)) return 'font'
  return 'file'
}

function acceptFor (kind) {
  if (kind === 'image') return 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
  if (kind === 'font') return 'font/woff2,font/woff,*/*;q=0.8'
  if (kind === 'video') return 'video/*,*/*;q=0.8'
  return '*/*'
}

function extensionFromType (contentType) {
  if (contentType === undefined) return undefined
  const type = contentType.split(';')[0].trim().toLowerCase()
  const table = {
    'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/avif': '.avif',
    'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico',
    'video/mp4': '.mp4', 'video/webm': '.webm', 'font/woff2': '.woff2', 'font/woff': '.woff',
    'font/ttf': '.ttf', 'font/otf': '.otf', 'application/font-woff2': '.woff2',
  }
  return table[type]
}

function baseName (url) {
  const path = new URL(url).pathname
  const name = path.split('/').filter(Boolean).pop() ?? 'asset'
  return name === '' ? 'asset' : name
}

function usefulness (asset) {
  return (asset.usedOn.length + asset.cssUsage.length) * (ROLE_WEIGHT[asset.role] ?? ROLE_WEIGHT.unknown)
}

export function formatBytes (bytes) {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export { ROLE_WEIGHT, RASTER, VIDEO, FONT, extname }
