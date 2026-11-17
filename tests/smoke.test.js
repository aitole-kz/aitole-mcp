// End-to-end over stdio: spawn the real `aitole-mcp` binary against a local mock HTTP API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { OP, TEST_KEY } from './helpers.js';

const BIN = fileURLToPath(new URL('../src/index.js', import.meta.url));

function startMockApi() {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/v2/qr') {
        res.end(JSON.stringify({ ...OP, amount: body.amount }));
      } else if (req.method === 'PATCH' && req.url === '/v2/payment-links/pl_1') {
        res.end(JSON.stringify({ id: 'pl_1', status: body.status }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: { code: 'not_found', message: 'Not found', category: 'permanent', request_id: 'req_mock' } }));
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, url: `http://127.0.0.1:${server.address().port}` })),
  );
}

function runBin(env) {
  const child = spawn(process.execPath, [BIN], { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));
  return new Promise((resolve) => child.on('exit', (code) => resolve({ code, stderr })));
}

test('stdio: tools/list and create_qr against a local mock API', async () => {
  const api = await startMockApi();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN],
    env: { PATH: process.env.PATH ?? '', AITOLE_API_KEY: TEST_KEY, AITOLE_BASE_URL: api.url },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (c) => (stderr += c));
  const client = new Client({ name: 'smoke', version: '0.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 24);
    assert.ok(tools.some((t) => t.name === 'create_qr'));

    const res = await client.callTool({
      name: 'create_qr',
      arguments: { amount: 5000, comment: 'Smoke', idempotency_key: 'smoke-1' },
    });
    assert.equal(res.isError, undefined);
    assert.equal(JSON.parse(res.content[0].text).amount, 5000);

    const [req] = api.requests;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v2/qr');
    assert.equal(req.headers['x-api-key'], TEST_KEY);
    assert.equal(req.headers['idempotency-key'], 'mcp-qr-smoke-1');
    assert.deepEqual(req.body, { amount: 5000, comment: 'Smoke' });

    const patched = await client.callTool({
      name: 'update_payment_link',
      arguments: { payment_link_id: 'pl_1', status: 'disabled' },
    });
    assert.equal(patched.isError, undefined);
    assert.equal(JSON.parse(patched.content[0].text).status, 'disabled');
    const patchReq = api.requests.find((r) => r.method === 'PATCH');
    assert.equal(patchReq.url, '/v2/payment-links/pl_1');
    assert.equal(patchReq.headers['content-type'], 'application/json');
    assert.deepEqual(patchReq.body, { status: 'disabled' });

    const missing = await client.callTool({ name: 'get_operation', arguments: { operation_id: 'nope' } });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /404 not_found.*request_id: req_mock/);
  } finally {
    await client.close();
    api.server.close();
  }
  assert.match(stderr, /SANDBOX/);
  assert.ok(!stderr.includes(TEST_KEY), 'the key must not be logged');
});

test('stdio: a malformed key stops the server with a clear error and no echo', async () => {
  const badKey = 'sk_live_has spaces in it';
  const { code, stderr } = await runBin({ AITOLE_API_KEY: badKey });
  assert.equal(code, 1);
  assert.match(stderr, /does not look like an Aitole key/);
  assert.ok(!stderr.includes(badKey));
});

test('stdio: a missing key stops the server', async () => {
  const { code, stderr } = await runBin({});
  assert.equal(code, 1);
  assert.match(stderr, /AITOLE_API_KEY is not set/);
});

test('stdio: plain http to a non-local host is refused', async () => {
  const { code, stderr } = await runBin({ AITOLE_API_KEY: TEST_KEY, AITOLE_BASE_URL: 'http://api.example.test' });
  assert.equal(code, 1);
  assert.match(stderr, /must use https/);
});
