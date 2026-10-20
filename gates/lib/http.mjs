// HTTP for the smoke and search gates. Built-in fetch only — no dependency, no proxy configuration, and
// nothing that reaches the internet: every URL a gate requests is an origin the harness just started.

const DEFAULT_TIMEOUT_MS = 20_000;

/** GET a URL and return status, headers and body text. Never throws; a failure is a result. */
export async function get(url, { timeoutMs = DEFAULT_TIMEOUT_MS, headers = {}, redirect = 'follow' } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers, redirect });
    const body = await response.text();
    return {
      url,
      ok: response.ok,
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body,
      error: null,
    };
  } catch (error) {
    return { url, ok: false, status: 0, headers: {}, body: '', error: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

/** GET several URLs with bounded concurrency, preserving input order. */
export async function getAll(urls, options = {}, concurrency = 6) {
  const results = new Array(urls.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= urls.length) return;
      results[index] = await get(urls[index], options);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Join an origin and a path without doubling or dropping the slash. */
export function joinUrl(origin, pathname) {
  const base = String(origin ?? '').replace(/\/+$/, '');
  const rest = String(pathname ?? '/');
  return `${base}${rest.startsWith('/') ? '' : '/'}${rest}`;
}
