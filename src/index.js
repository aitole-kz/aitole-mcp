#!/usr/bin/env node
// Entry point: `npx aitole-mcp`. Speaks MCP over stdio; logs go to stderr only.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadConfig } from './config.js';
import { createServer, VERSION } from './server.js';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
    process.stderr.write(`aitole-mcp: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}

const server = createServer(config);
await server.connect(new StdioServerTransport());
process.stderr.write(
  `aitole-mcp ${VERSION}: ready, ${config.mode === 'test' ? 'SANDBOX (sk_test_)' : 'LIVE (sk_live_)'} key, API ${config.baseUrl}\n`,
);
