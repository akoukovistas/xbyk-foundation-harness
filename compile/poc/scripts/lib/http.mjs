// Polite HTTP for the two phases that touch the network (discovery and the mirror's asset
// downloads). Serial by default with a delay, an identifying user agent, and a back-off on 429 or
// 503 rather than a tight retry loop - the target is someone else's production system.

const DEFAULT_USER_AGENT = 'xbyk-foundation-poc/0.1 (+ingest; contact via the operator of this run)'
const PERMANENT_FAILURE = /redirect count exceeded|unsupported protocol|invalid url/i

export class Fetcher {
  /**
   * @param {{ userAgent?: string, delayMs?: number, timeoutMs?: number, maxRetries?: number,
   *           backoffMs?: number, onBackoff?: (info: object) => void }} [options]
   */
  constructor (options = {}) {
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT
    this.delayMs = options.delayMs ?? 250
    this.timeoutMs = options.timeoutMs ?? 20_000
    this.maxRetries = options.maxRetries ?? 2
    this.backoffMs = options.backoffMs ?? 5_000
    this.onBackoff = options.onBackoff
    this.requests = 0
    this.throttled = 0
    this.lastAt = 0
  }

  async #pace () {
    const wait = this.delayMs - (Date.now() - this.lastAt)
    if (wait > 0) await sleep(wait)
    this.lastAt = Date.now()
  }

  /**
   * @param {string} url
   * @param {{ headers?: Record<string,string>, accept?: string, method?: string }} [options]
   * @returns {Promise<{ ok: boolean, status: number, url: string, headers: Headers, body?: Buffer, text?: string, error?: string }>}
   */
  async fetch (url, options = {}) {
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      await this.#pace()
      this.requests += 1
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        const response = await fetch(url, {
          method: options.method ?? 'GET',
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'user-agent': this.userAgent,
            accept: options.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'accept-language': 'en,*;q=0.5',
            ...options.headers,
          },
        })
        if ((response.status === 429 || response.status === 503) && attempt < this.maxRetries) {
          clearTimeout(timer)
          controller.abort()
          this.throttled += 1
          const retryAfter = Number(response.headers.get('retry-after'))
          const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.backoffMs * (attempt + 1)
          this.onBackoff?.({ url, status: response.status, waitMs: wait, attempt: attempt + 1 })
          await sleep(wait)
          continue
        }
        // The timeout also covers the body; cleared at the headers, a body that stalls would wait forever.
        const buffer = Buffer.from(await response.arrayBuffer())
        clearTimeout(timer)
        return {
          ok: response.ok,
          status: response.status,
          url: response.url || url,
          headers: response.headers,
          body: buffer,
          text: isTextual(response.headers.get('content-type')) ? buffer.toString('utf8') : undefined,
        }
      } catch (error) {
        clearTimeout(timer)
        const message = error instanceof Error ? error.message : String(error)
        const cause = error?.cause instanceof Error ? error.cause.message : ''
        // A redirect loop (associationsite.example's member pages bounce through an off-site login) fails the same way every time:
        // retrying with back-off cost about 24 s per URL and most of a 14-minute discovery.
        if (attempt >= this.maxRetries || PERMANENT_FAILURE.test(cause)) {
          return { ok: false, status: 0, url, headers: new Headers(), error: cause === '' ? message : `${message}: ${cause}` }
        }
        await sleep(this.backoffMs * (attempt + 1))
      }
    }
    return { ok: false, status: 0, url, headers: new Headers(), error: 'exhausted retries' }
  }
}

function isTextual (contentType) {
  if (contentType === null || contentType === undefined) return true
  return /^(text\/|application\/(json|xml|xhtml|javascript|rss|atom))/i.test(contentType) || contentType.includes('+xml')
}

export function sleep (milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export { DEFAULT_USER_AGENT }
