// HTTP for the workspace side: the site's health probe, the channel probes of the boot gate and the Management API
// calls of step 01. The POC used Invoke-WebRequest / Invoke-RestMethod with -SkipCertificateCheck, because an
// HTTPS workspace runs on the ASP.NET Core development certificate; fetch cannot skip that check without a dependency,
// so this goes through node:http and node:https.
import http from 'node:http';
import https from 'node:https';

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Redirects followed, as Invoke-WebRequest -MaximumRedirection; default 5. */
  maxRedirects?: number;
}

/** Raised when nothing answered (connection refused, timeout, TLS failure): there is no HTTP status to report. */
export class HttpUnreachableError extends Error {}

/** One request; any HTTP status resolves (the caller decides), only a transport failure rejects. */
export async function httpRequest(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
  let current = new URL(url);
  let method = options.method ?? 'GET';
  let body = options.body;
  for (let redirects = options.maxRedirects ?? 5; ; redirects--) {
    const response = await once(current, method, options.headers ?? {}, body, options.timeoutMs ?? 30_000);
    const location = response.headers.location;
    if (response.status >= 300 && response.status < 400 && location && redirects > 0) {
      current = new URL(location, current);
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }
    return response;
  }
}

function once(url: URL, method: string, headers: Record<string, string>, body: string | undefined, timeoutMs: number): Promise<HttpResponse> {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method,
        headers: { ...headers, ...(body !== undefined ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) },
        // The development certificate (see the header).
        rejectUnauthorized: false,
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', (error) => reject(new HttpUnreachableError(error.message)));
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`The request timed out after ${Math.round(timeoutMs / 1000)} seconds.`)));
    request.on('error', (error: NodeJS.ErrnoException) => reject(new HttpUnreachableError(describeError(error, url))));
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function describeError(error: NodeJS.ErrnoException, url: URL): string {
  if (error.code === 'ECONNREFUSED') return `No connection could be made because the target machine actively refused it. (${url.host})`;
  return error.message || String(error.code ?? error);
}

/** The status of a GET, or null when nothing answered; never throws. */
export async function probeStatus(url: string, timeoutMs = 5000): Promise<number | null> {
  try {
    return (await httpRequest(url, { timeoutMs })).status;
  } catch {
    return null;
  }
}

/** An HTTP status outside 2xx from a JSON API call; `body` is what Invoke-RestMethod's ErrorDetails.Message carried. */
export class HttpStatusError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, url: string) {
    super(`Response status code does not indicate success: ${status}. (${url})`);
    this.status = status;
    this.body = body;
  }
}

/** Invoke-RestMethod: a JSON request whose non-2xx status throws HttpStatusError. Returns the parsed body (or null). */
export async function restRequest(url: string, options: HttpRequestOptions = {}): Promise<unknown> {
  const response = await httpRequest(url, options);
  if (response.status < 200 || response.status > 299) throw new HttpStatusError(response.status, response.body, url);
  const text = response.body.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** What the POC put in a downgrade reason: the response body when there was one, else the exception message. */
export function restErrorText(error: unknown): string {
  if (error instanceof HttpStatusError && error.body.trim()) return error.body;
  return error instanceof Error ? error.message : String(error);
}
