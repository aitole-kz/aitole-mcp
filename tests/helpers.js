import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';

export const TEST_KEY = 'sk_test_AbCdEf0123456789_-xyzXYZ0123456789';
export const LIVE_KEY = 'sk_live_AbCdEf0123456789_-xyzXYZ0123456789';
export const BASE = 'https://api.example.test';

/**
 * Mocked fetch: records calls and answers with queued or default responses.
 * @param {(call: { url: string, init: RequestInit }) => { status?: number, body?: unknown, headers?: Record<string,string> } | Promise<never>} [respond]
 */
export function mockFetch(respond = () => ({ status: 200, body: {} })) {
  const calls = [];
  const fn = async (url, init) => {
    const call = { url: String(url), init, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const r = await respond(call);
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...(r.headers ?? {}) },
    });
  };
  fn.calls = calls;
  return fn;
}

/** Connects an MCP client to a server built around the mocked fetch. */
export async function connect({ apiKey = TEST_KEY, fetch = mockFetch() } = {}) {
  const mode = apiKey.startsWith('sk_live_') ? 'live' : 'test';
  const server = createServer({ apiKey, mode, baseUrl: BASE, fetch });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return { client, fetch, close: () => client.close() };
}

export const texts = (res) => res.content.map((c) => c.text);
export const json = (res) => JSON.parse(res.content[0].text);

export const OP = {
  id: 'op_1',
  type: 'qr',
  status: 'pending',
  amount: 5000,
  qr_token: 'https://pay.kaspi.kz/pay/xyz',
  expires_at: '2026-11-15T10:05:00.000Z',
  paid_at: null,
  failure_reason: null,
  failure_message: null,
  refunded_amount: 0,
  comment: 'Order 1024',
  metadata: null,
  subscription_id: null,
  created_at: '2026-11-15T10:00:00.000Z',
  updated_at: '2026-11-15T10:00:00.000Z',
};
