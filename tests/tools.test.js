import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, LIVE_KEY, OP, TEST_KEY, connect, json, mockFetch, texts } from './helpers.js';
import { LIVE_NOTE, SANDBOX_REFUSAL, TOOLS } from '../src/tools.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('lists every tool with a description and input schema', async () => {
  const { client, close } = await connect();
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, Object.keys(TOOLS).sort());
  for (const name of [
    'create_qr', 'create_invoice', 'get_operation', 'list_operations', 'cancel_operation', 'refund',
    'create_payment_link', 'list_payment_links', 'create_subscription', 'list_subscriptions',
    'cancel_subscription', 'list_events', 'sandbox_pay', 'sandbox_expire', 'sandbox_reject',
  ]) {
    assert.ok(names.includes(name), name);
  }
  for (const t of tools) {
    assert.ok(t.description.length > 40, t.name);
    assert.equal(t.inputSchema.type, 'object');
  }
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const name of ['refund', 'cancel_operation', 'cancel_subscription']) {
    assert.match(byName[name].description, /IRREVERSIBLE/);
    assert.equal(byName[name].annotations.destructiveHint, true);
  }
  assert.match(byName.refund.description, /MOVES MONEY/);
  assert.match(byName.create_qr.description, /whole tenge/);
  assert.match(byName.create_qr.description, /"paid"/);
  await close();
});

test('create_qr sends key, JSON body and a generated Idempotency-Key', async () => {
  const fetch = mockFetch(() => ({ body: OP }));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'create_qr', arguments: { amount: 5000, comment: 'Order 1024' } });
  assert.equal(res.isError, undefined);
  assert.equal(fetch.calls.length, 1);
  const [call] = fetch.calls;
  assert.equal(call.url, `${BASE}/v2/qr`);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.headers['X-API-Key'], TEST_KEY);
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.match(call.headers['Idempotency-Key'], /^mcp-qr-/);
  assert.match(call.headers['Idempotency-Key'], UUID);
  assert.deepEqual(call.body, { amount: 5000, comment: 'Order 1024' });
  assert.deepEqual(json(res), OP);
  assert.match(texts(res)[1], /NOT confirmed/);
  await close();
});

test('generated Idempotency-Keys differ between calls; a given key is reused and namespaced', async () => {
  const fetch = mockFetch(() => ({ body: OP }));
  const { client, close } = await connect({ fetch });
  await client.callTool({ name: 'create_qr', arguments: { amount: 100 } });
  await client.callTool({ name: 'create_qr', arguments: { amount: 100 } });
  await client.callTool({ name: 'create_qr', arguments: { amount: 100, idempotency_key: 'order-1024' } });
  await client.callTool({ name: 'create_qr', arguments: { amount: 100, idempotency_key: 'order-1024' } });
  await client.callTool({ name: 'refund', arguments: { operation_id: 'op_1', idempotency_key: 'order-1024' } });
  const keys = fetch.calls.map((c) => c.headers['Idempotency-Key']);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(keys[2], 'mcp-qr-order-1024');
  assert.equal(keys[3], keys[2]);
  assert.equal(keys[4], 'mcp-refund-order-1024');
  await close();
});

test('every money-creating or state-changing POST carries an Idempotency-Key', async () => {
  const fetch = mockFetch(() => ({ body: {} }));
  const { client, close } = await connect({ fetch });
  await client.callTool({ name: 'create_invoice', arguments: { amount: 12000, phone: '+77001234567' } });
  await client.callTool({ name: 'create_subscription', arguments: { phone: '+77001234567', amount: 4990, period: 'month', billing_day: 5 } });
  await client.callTool({ name: 'refund', arguments: { operation_id: 'op_1', amount: 1000 } });
  await client.callTool({ name: 'cancel_operation', arguments: { operation_id: 'op_1' } });
  await client.callTool({ name: 'cancel_subscription', arguments: { subscription_id: 'sub_1' } });
  const got = fetch.calls.map((c) => [new URL(c.url).pathname, c.headers['Idempotency-Key']]);
  assert.deepEqual(got.map((g) => g[0]), [
    '/v2/invoices', '/v2/subscriptions', '/v2/refunds', '/v2/operations/op_1/cancel', '/v2/subscriptions/sub_1/cancel',
  ]);
  for (const [path, key] of got) assert.match(key ?? '', /^mcp-[a-z-]+-.+/, path);
  assert.deepEqual(fetch.calls[1].body, { phone: '+77001234567', amount: 4990, period: 'month', billing_day: 5 });
  assert.equal(fetch.calls[3].body, undefined);
  await close();
});

test('GET tools send no body and no Idempotency-Key, and build the query string', async () => {
  const fetch = mockFetch(() => ({ body: { data: [], next_cursor: null, has_more: false } }));
  const { client, close } = await connect({ fetch });
  await client.callTool({ name: 'list_operations', arguments: { status: 'paid', limit: 5, date_from: '2026-11-01' } });
  await client.callTool({ name: 'get_operation', arguments: { operation_id: 'op/../x' } });
  await client.callTool({ name: 'list_events', arguments: { type: 'payment.paid' } });
  const [ops, get, events] = fetch.calls;
  assert.equal(ops.url, `${BASE}/v2/operations?status=paid&date_from=2026-11-01&limit=5`);
  assert.equal(ops.init.method, 'GET');
  assert.equal(ops.headers['Idempotency-Key'], undefined);
  assert.equal(ops.init.body, undefined);
  assert.equal(get.url, `${BASE}/v2/operations/op%2F..%2Fx`);
  assert.equal(events.url, `${BASE}/v2/events?type=payment.paid`);
  await close();
});

test('input validation rejects non-integer amounts and bad phones before any request', async () => {
  const fetch = mockFetch();
  const { client, close } = await connect({ fetch });
  for (const args of [{ amount: 10.5 }, { amount: -1 }, { amount: '5000' }]) {
    const res = await client.callTool({ name: 'create_qr', arguments: args });
    assert.equal(res.isError, true, JSON.stringify(args));
  }
  const res = await client.callTool({ name: 'create_invoice', arguments: { amount: 100, phone: '87001234567' } });
  assert.equal(res.isError, true);
  assert.equal(fetch.calls.length, 0);
  await close();
});

test('API errors map to a readable message with code, category and request_id', async () => {
  const fetch = mockFetch(() => ({
    status: 422,
    body: { error: { code: 'validation_error', message: 'Сумма должна быть целым числом тенге', category: 'validation', request_id: 'req_abc' } },
  }));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'create_qr', arguments: { amount: 1 } });
  assert.equal(res.isError, true);
  const [msg] = texts(res);
  assert.match(msg, /422 validation_error/);
  assert.match(msg, /Сумма должна быть целым числом тенге/);
  assert.match(msg, /category: validation/);
  assert.match(msg, /request_id: req_abc/);
  assert.match(msg, /do not retry/);
  await close();
});

test('rate limit errors include Retry-After; non-JSON errors still map', async () => {
  let n = 0;
  const fetch = mockFetch(() =>
    n++ === 0
      ? { status: 429, headers: { 'Retry-After': '17' }, body: { error: { code: 'rate_limit_exceeded', message: 'Too many', category: 'rate_limit', request_id: 'req_1' } } }
      : { status: 502 },
  );
  const { client, close } = await connect({ fetch });
  const a = texts(await client.callTool({ name: 'list_events', arguments: {} }))[0];
  assert.match(a, /429 rate_limit_exceeded/);
  assert.match(a, /retry after: 17s/);
  const b = texts(await client.callTool({ name: 'list_events', arguments: {} }))[0];
  assert.match(b, /502 http_502/);
  assert.match(b, /category: temporary/);
  assert.match(b, /request_id: n\/a/);
  await close();
});

test('network failures become a readable error', async () => {
  const fetch = mockFetch(() => Promise.reject(new TypeError('fetch failed')));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'get_operation', arguments: { operation_id: 'op_1' } });
  assert.equal(res.isError, true);
  assert.match(texts(res)[0], /Could not reach the Aitole API at https:\/\/api\.example\.test: fetch failed/);
  await close();
});

test('HTTP 200 with status "failed" is reported as a Kaspi refusal, not success', async () => {
  const fetch = mockFetch(() => ({
    body: { ...OP, type: 'invoice', status: 'failed', failure_reason: 'payment_declined', failure_message: 'Отклонено' },
  }));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'create_invoice', arguments: { amount: 100, phone: '+77001234567' } });
  assert.equal(res.isError, undefined);
  assert.match(texts(res)[1], /Kaspi refused.*payment_declined.*Отклонено/);
  await close();
});

test('sandbox tools refuse with a live key and send nothing', async () => {
  const fetch = mockFetch();
  const { client, close } = await connect({ apiKey: LIVE_KEY, fetch });
  for (const [name, args] of [
    ['sandbox_pay', { operation_id: 'op_1' }],
    ['sandbox_expire', { operation_id: 'op_1' }],
    ['sandbox_reject', { operation_id: 'op_1' }],
    ['sandbox_bill_now', { subscription_id: 'sub_1' }],
  ]) {
    const res = await client.callTool({ name, arguments: args });
    assert.equal(res.isError, true, name);
    assert.equal(texts(res)[0], SANDBOX_REFUSAL);
  }
  assert.equal(fetch.calls.length, 0);
  await close();
});

test('sandbox tools call the sandbox endpoints with a test key', async () => {
  const fetch = mockFetch(() => ({ body: { ok: true, operation_id: 'op_1' } }));
  const { client, close } = await connect({ fetch });
  await client.callTool({ name: 'sandbox_pay', arguments: { operation_id: 'op_1' } });
  await client.callTool({ name: 'sandbox_expire', arguments: { operation_id: 'op_1' } });
  await client.callTool({ name: 'sandbox_reject', arguments: { operation_id: 'op_1' } });
  await client.callTool({ name: 'sandbox_bill_now', arguments: { subscription_id: 'sub_1' } });
  assert.deepEqual(
    fetch.calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`),
    [
      'POST /v2/sandbox/operations/op_1/pay',
      'POST /v2/sandbox/operations/op_1/expire',
      'POST /v2/sandbox/operations/op_1/reject',
      'POST /v2/sandbox/subscriptions/sub_1/bill-now',
    ],
  );
  await close();
});

test('live key adds a real-money note to money tools only', async () => {
  const fetch = mockFetch(() => ({ body: OP }));
  const live = await connect({ apiKey: LIVE_KEY, fetch });
  assert.ok(texts(await live.client.callTool({ name: 'create_qr', arguments: { amount: 100 } })).includes(LIVE_NOTE));
  assert.ok(texts(await live.client.callTool({ name: 'refund', arguments: { operation_id: 'op_1' } })).includes(LIVE_NOTE));
  assert.ok(!texts(await live.client.callTool({ name: 'get_operation', arguments: { operation_id: 'op_1' } })).includes(LIVE_NOTE));
  await live.close();
  const sandbox = await connect({ fetch });
  assert.ok(!texts(await sandbox.client.callTool({ name: 'create_qr', arguments: { amount: 100 } })).includes(LIVE_NOTE));
  await sandbox.close();
});

test('the API key never appears in tool results, even if the server echoes it', async () => {
  const fetch = mockFetch(() => ({
    status: 401,
    body: { error: { code: 'invalid_api_key', message: `Key ${TEST_KEY} is revoked`, category: 'auth', request_id: 'req_2' } },
  }));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'get_operation', arguments: { operation_id: 'op_1' } });
  const all = JSON.stringify(res);
  assert.ok(!all.includes(TEST_KEY));
  assert.match(all, /sk_\*\*\*/);
  assert.match(all, /category: auth/);
  await close();
});

test('server has 24 tools; update tools are non-destructive and idempotent', async () => {
  const { client, close } = await connect();
  const { tools } = await client.listTools();
  assert.equal(tools.length, 24);
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const name of ['update_payment_link', 'update_subscription', 'pause_subscription', 'resume_subscription']) {
    assert.equal(byName[name].annotations.destructiveHint, false, name);
    assert.equal(byName[name].annotations.idempotentHint, true, name);
  }
  for (const name of ['account_status', 'get_payment_link', 'get_subscription', 'list_subscription_invoices']) {
    assert.equal(byName[name].annotations.readOnlyHint, true, name);
  }
  await close();
});

test('account_status calls GET /v2/account; sandbox without Kaspi explains how to connect a cashier', async () => {
  const fetch = mockFetch(() => ({ body: { key_mode: 'test', plan: { code: 'free' }, kaspi: { connected: false, connections: [] } } }));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'account_status', arguments: {} });
  assert.equal(fetch.calls[0].url, `${BASE}/v2/account`);
  assert.equal(fetch.calls[0].init.method, 'GET');
  const text = texts(res).join('\n');
  assert.match(text, /SANDBOX/);
  assert.match(text, /Кассир/);
  assert.match(text, /never ask for their Kaspi password or SMS code/);
  assert.match(text, /AITOLE_API_KEY/);
  await close();
});

test('account_status with a live key warns about real money, no Kaspi steps', async () => {
  const fetch = mockFetch(() => ({ body: { key_mode: 'live', kaspi: { connected: true, connections: [] } } }));
  const { client, close } = await connect({ apiKey: LIVE_KEY, fetch });
  const text = texts(await client.callTool({ name: 'account_status', arguments: {} })).join('\n');
  assert.match(text, /LIVE/);
  assert.doesNotMatch(text, /Профиль компании/);
  await close();
});

test('get_payment_link, get_subscription and list_subscription_invoices read one record by id', async () => {
  const fetch = mockFetch(() => ({ body: { id: 'x' } }));
  const { client, close } = await connect({ fetch });
  await client.callTool({ name: 'get_payment_link', arguments: { payment_link_id: 'pl/1' } });
  await client.callTool({ name: 'get_subscription', arguments: { subscription_id: 'sub_1' } });
  await client.callTool({ name: 'list_subscription_invoices', arguments: { subscription_id: 'sub_1' } });
  assert.deepEqual(
    fetch.calls.map((c) => [c.init.method, c.url.slice(BASE.length)]),
    [
      ['GET', '/v2/payment-links/pl%2F1'],
      ['GET', '/v2/subscriptions/sub_1'],
      ['GET', '/v2/subscriptions/sub_1/invoices'],
    ],
  );
  for (const c of fetch.calls) assert.equal(c.init.body, undefined);
  await close();
});

test('update_payment_link sends PATCH with only the given fields and can disable the link', async () => {
  const fetch = mockFetch(() => ({ body: { id: 'pl_1', status: 'disabled' } }));
  const { client, close } = await connect({ fetch });
  const res = await client.callTool({ name: 'update_payment_link', arguments: { payment_link_id: 'pl_1', status: 'disabled' } });
  assert.equal(res.isError, undefined);
  const [call] = fetch.calls;
  assert.equal(call.init.method, 'PATCH');
  assert.equal(call.url, `${BASE}/v2/payment-links/pl_1`);
  assert.deepEqual(call.body, { status: 'disabled' });
  assert.equal(call.headers['Content-Type'], 'application/json');
  assert.equal(call.headers['Idempotency-Key'], undefined);
  await close();
});

test('update_subscription sends PATCH; with a live key the result carries the LIVE note', async () => {
  const fetch = mockFetch(() => ({ body: { id: 'sub_1' } }));
  const { client, close } = await connect({ apiKey: LIVE_KEY, fetch });
  const res = await client.callTool({
    name: 'update_subscription',
    arguments: { subscription_id: 'sub_1', amount: 7000, billing_time: '10:00' },
  });
  const [call] = fetch.calls;
  assert.equal(call.init.method, 'PATCH');
  assert.equal(call.url, `${BASE}/v2/subscriptions/sub_1`);
  assert.deepEqual(call.body, { amount: 7000, billing_time: '10:00' });
  assert.ok(texts(res).includes(LIVE_NOTE));
  await close();
});

test('pause_subscription and resume_subscription are idempotent by key', async () => {
  const fetch = mockFetch(() => ({ body: { id: 'sub_1' } }));
  const { client, close } = await connect({ fetch });
  await client.callTool({ name: 'pause_subscription', arguments: { subscription_id: 'sub_1', idempotency_key: 'p1' } });
  await client.callTool({ name: 'resume_subscription', arguments: { subscription_id: 'sub_1' } });
  const [pause, resume] = fetch.calls;
  assert.equal(pause.init.method, 'POST');
  assert.equal(pause.url, `${BASE}/v2/subscriptions/sub_1/pause`);
  assert.equal(pause.headers['Idempotency-Key'], 'mcp-subscription-pause-p1');
  assert.equal(resume.init.method, 'POST');
  assert.equal(resume.url, `${BASE}/v2/subscriptions/sub_1/resume`);
  assert.match(resume.headers['Idempotency-Key'], /^mcp-subscription-resume-/);
  assert.match(resume.headers['Idempotency-Key'], UUID);
  await close();
});

test('an empty update is refused before any request', async () => {
  const fetch = mockFetch();
  const { client, close } = await connect({ fetch });
  const link = await client.callTool({ name: 'update_payment_link', arguments: { payment_link_id: 'pl_1' } });
  assert.equal(link.isError, true);
  assert.match(texts(link)[0], /Nothing to change: pass at least one of title, amount/);
  const sub = await client.callTool({ name: 'update_subscription', arguments: { subscription_id: 'sub_1' } });
  assert.equal(sub.isError, true);
  assert.match(texts(sub)[0], /Nothing to change: pass at least one of amount, description/);
  assert.equal(fetch.calls.length, 0);
  await close();
});
