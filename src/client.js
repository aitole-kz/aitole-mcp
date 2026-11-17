// Minimal Aitole API client on the built-in fetch (Node.js 18+).
// Mirrors https://github.com/aitole-kz/aitole-examples/blob/main/node/aitole.mjs

import { randomUUID } from 'node:crypto';

const REQUEST_TIMEOUT_MS = 30_000;

export class AitoleApiError extends Error {
  /**
   * @param {number} status
   * @param {{ code?: string, message?: string, category?: string, request_id?: string } | undefined} error
   * @param {string | null} retryAfter
   */
  constructor(status, error, retryAfter = null) {
    super(error?.message ?? `HTTP ${status}`);
    this.name = 'AitoleApiError';
    this.status = status;
    this.code = error?.code ?? `http_${status}`;
    // auth / validation / rate_limit / temporary (docs: transient) / permanent
    this.category = error?.category ?? (status >= 500 ? 'temporary' : 'permanent');
    this.requestId = error?.request_id ?? null;
    this.retryAfter = retryAfter;
  }
}

export class AitoleNetworkError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AitoleNetworkError';
  }
}

/**
 * Idempotency-Key for a money-creating request. A caller-supplied key is
 * namespaced by the tool, because Aitole keys are unique per account across all
 * endpoints: "order-1024" passed to create_qr and later to refund must not
 * collide. Without a key a random one is generated.
 * @param {string} tool
 * @param {string | undefined} given
 */
export function idempotencyKeyFor(tool, given) {
  if (given !== undefined && given !== '') return `mcp-${tool}-${given}`;
  return `mcp-${tool}-${randomUUID()}`;
}

/**
 * @param {{ apiKey: string, baseUrl: string, fetch?: typeof fetch }} opts
 */
export function createClient({ apiKey, baseUrl, fetch: fetchImpl = globalThis.fetch }) {
  /**
   * @param {'GET' | 'POST' | 'PATCH'} method
   * @param {string} path
   * @param {{ body?: unknown, query?: Record<string, unknown>, idempotencyKey?: string }} [opts]
   */
  async function request(method, path, { body, query, idempotencyKey } = {}) {
    let url = baseUrl + path;
    if (query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      const s = qs.toString();
      if (s) url += `?${s}`;
    }

    /** @type {Record<string, string>} */
    const headers = { 'X-API-Key': apiKey, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? `no response in ${REQUEST_TIMEOUT_MS / 1000}s` : err?.message ?? String(err);
      throw new AitoleNetworkError(`Could not reach the Aitole API at ${baseUrl}: ${reason}`);
    }

    const text = await res.text();
    let json = null;
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!res.ok) throw new AitoleApiError(res.status, json?.error, res.headers.get('Retry-After'));
    return json;
  }

  return { request };
}
