// Turning API responses and errors into MCP tool results.

import { AitoleApiError, AitoleNetworkError } from './client.js';

const CATEGORY_HINTS = {
  auth: 'Access problem: check the API key, its mode (sk_test_ works only with the sandbox, sk_live_ only with real Kaspi) and its allowed tools. Do not retry until it is fixed.',
  validation: 'The request itself is invalid: fix the arguments, do not retry as is.',
  permanent: 'The request conflicts with the current state: retrying the same request will not help.',
  temporary: 'Temporary problem on the platform or Kaspi side: it is safe to retry later with the same idempotency_key.',
  transient: 'Temporary problem on the platform or Kaspi side: it is safe to retry later with the same idempotency_key.',
  rate_limit: 'Rate or plan limit reached: wait before retrying.',
};

/**
 * Removes the API key from any text, in case it ever appears in a message.
 * @param {string} text
 * @param {string} apiKey
 */
export function redact(text, apiKey) {
  return apiKey ? text.split(apiKey).join('sk_***') : text;
}

/**
 * @param {unknown} err
 */
export function errorMessage(err) {
  if (err instanceof AitoleApiError) {
    const parts = [
      `Aitole API error ${err.status} ${err.code}: ${err.message}`,
      `category: ${err.category}`,
      `request_id: ${err.requestId ?? 'n/a'}`,
    ];
    if (err.retryAfter) parts.push(`retry after: ${err.retryAfter}s`);
    const hint = CATEGORY_HINTS[err.category];
    return parts.join('; ') + (hint ? `. ${hint}` : '');
  }
  if (err instanceof AitoleNetworkError) {
    return `${err.message}. The request may or may not have reached the server; retry with the same idempotency_key to avoid a duplicate.`;
  }
  return `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * @param {unknown} data
 * @param {string[]} notes
 * @param {string} apiKey
 */
export function okResult(data, notes, apiKey) {
  const content = [{ type: 'text', text: redact(JSON.stringify(data ?? null), apiKey) }];
  for (const note of notes) content.push({ type: 'text', text: redact(note, apiKey) });
  return { content };
}

/**
 * @param {string} message
 * @param {string} apiKey
 */
export function errorResult(message, apiKey) {
  return { isError: true, content: [{ type: 'text', text: redact(message, apiKey) }] };
}

/**
 * Notes about an operation's status, so the model does not mistake a created
 * invoice for a paid one.
 * @param {any} op
 */
export function operationNotes(op) {
  if (!op || typeof op !== 'object') return [];
  switch (op.status) {
    case 'paid':
      return ['Status "paid": the payment is confirmed.'];
    case 'failed':
      return [
        `Kaspi refused to create the payment (HTTP 200 with status "failed"): failure_reason=${op.failure_reason ?? 'n/a'}` +
          (op.failure_message ? `, failure_message="${op.failure_message}"` : '') +
          '. Nothing was charged.',
      ];
    case 'created':
    case 'pending':
      return [
        `Status "${op.status}": the payment is NOT confirmed yet. It counts as paid only when the status becomes "paid" ` +
          '(check with get_operation or list_events).',
      ];
    case 'cancelled':
      return [
        'Status "cancelled": not paid' +
          (op.failure_reason ? ` (failure_reason=${op.failure_reason}${op.failure_message ? `, "${op.failure_message}"` : ''})` : '') +
          '.',
      ];
    case 'expired':
      return ['Status "expired": not paid, the QR or invoice is no longer valid.'];
    default:
      return [];
  }
}
