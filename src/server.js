// Builds the Aitole MCP server (transport-agnostic, used by index.js and tests).

import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createClient } from './client.js';
import { registerTools } from './tools.js';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const INSTRUCTIONS =
  'Aitole is a REST API over a merchant\'s Kaspi Pay account (Kazakhstan). Amounts are whole tenge (integers). ' +
  'A payment is confirmed only when the operation status is "paid". Tools that refund or cancel are irreversible: ' +
  'confirm them with the user first. With a sk_test_ key everything runs in the sandbox and no real money moves.';

/**
 * @param {{ apiKey: string, mode: 'test' | 'live', baseUrl: string, fetch?: typeof fetch }} cfg
 */
export function createServer({ apiKey, mode, baseUrl, fetch }) {
  const server = new McpServer({ name: 'aitole-mcp', version: VERSION }, { instructions: INSTRUCTIONS });
  const client = createClient({ apiKey, baseUrl, ...(fetch ? { fetch } : {}) });
  registerTools(server, client, { apiKey, mode });
  return server;
}
