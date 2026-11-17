// MCP tool definitions for the Aitole API.

import { z } from 'zod';
import { idempotencyKeyFor } from './client.js';
import { errorMessage, errorResult, okResult, operationNotes } from './format.js';

const PAID_RULE = 'A payment is confirmed ONLY when the operation status is "paid"; creating a QR or invoice does not mean it was paid.';
const AMOUNT_RULE = 'Amounts are whole tenge (KZT) as integers: 5000 means 5,000 tenge, no tiyn/decimals.';

const id = (what) => z.string().min(1).max(200).describe(what);
const amount = (what) => z.number().int().positive().describe(`${what} Integer, whole tenge (KZT).`);
const phone = z
  .string()
  .regex(/^\+\d{10,15}$/, 'Phone must be in E.164 format, e.g. +77001234567')
  .describe('Customer phone in E.164 format, e.g. +77001234567. Must be a Kaspi client.');
const idempotencyKey = z
  .string()
  .min(1)
  .max(150)
  .regex(/^[\x21-\x7e]+$/, 'Printable ASCII without spaces')
  .optional()
  .describe(
    'Optional. Your own unique id for this request, e.g. the order number "order-1024". Repeating a call with the same ' +
      'idempotency_key returns the same result instead of creating a duplicate, so pass one whenever you might retry. ' +
      'If omitted, a random key is generated (then a retry WILL create a duplicate).',
  );
const metadata = z
  .record(z.string(), z.unknown())
  .optional()
  .describe('Optional JSON object stored with the record and returned back (e.g. {"order_id": "1024"}).');
const connectionId = z
  .string()
  .min(1)
  .optional()
  .describe('Optional Kaspi connection (cash register) id. Only needed when the account has several connections.');
const limit = (max, def) => z.number().int().min(1).max(max).optional().describe(`Page size, 1-${max} (default ${def}).`);
const cursor = z.string().min(1).optional().describe('Pagination cursor: pass next_cursor from the previous page.');
const date = (what) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date as YYYY-MM-DD')
    .optional()
    .describe(`${what} Date YYYY-MM-DD in Almaty time, inclusive.`);

const OPERATION_STATUS = ['created', 'pending', 'paid', 'cancelled', 'expired', 'failed'];
const EVENT_TYPES = [
  'payment.created',
  'payment.paid',
  'payment.expired',
  'payment.cancelled',
  'payment.refunded',
  'connection.session_expired',
  'connection.restored',
  'billing.past_due',
  'billing.downgraded',
];

const enc = encodeURIComponent;
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const UPDATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

const DASHBOARD = 'https://aitole.kz/dashboard/';

/**
 * Hints for the agent from GET /v2/account: what works now and how to get to
 * real payments.
 * @param {any} data
 * @returns {string[]}
 */
export function accountNotes(data) {
  const d = data ?? {};
  const notes = [];
  const kaspi = d.kaspi?.connected === true;
  if (d.key_mode === 'test') {
    notes.push(
      'This connection is the SANDBOX: QR codes and invoices are simulated, no real money moves. Use sandbox_pay / ' +
        'sandbox_expire / sandbox_reject to play out what the customer does.',
    );
    if (kaspi) {
      notes.push(
        'A live Kaspi cashier is connected. For real payments the user creates a live key (sk_live_...) at ' +
          `${DASHBOARD}keys, puts it into AITOLE_API_KEY in the MCP client config and restarts the client.`,
      );
    }
  } else if (d.key_mode === 'live') {
    notes.push('This connection is LIVE: QR codes and invoices take real money. Confirm amounts and refunds with the user.');
  }
  if (!kaspi) {
    notes.push(
      'Real payments need a Kaspi cashier connected to Aitole. Steps for the business owner (they do it themselves; ' +
        'never ask for their Kaspi password or SMS code): 1) in the Kaspi Pay app open Сервисы → Профиль компании → ' +
        'Сотрудники → Добавить, role "Кассир", the sales point, a SEPARATE phone number that nobody uses to log into ' +
        `Kaspi Pay; 2) in the Aitole dashboard ${DASHBOARD}connections press "Подключить Kaspi" and enter that number; ` +
        '3) enter the SMS code that comes to that number. Guide: https://aitole.kz/kaspi-kassir/ . After that, create a ' +
        `live key at ${DASHBOARD}keys and put it into AITOLE_API_KEY.`,
    );
  }
  return notes;
}

/**
 * Refuses an update with no fields to change, before any request.
 * @param {readonly string[]} fields
 */
function requireSome(fields) {
  return (a) =>
    fields.some((f) => a[f] !== undefined) ? undefined : `Nothing to change: pass at least one of ${fields.join(', ')}.`;
}

const LINK_UPDATE_FIELDS = ['title', 'amount', 'min_amount', 'max_amount', 'description', 'merchant_name', 'ask_name', 'status'];
const SUB_UPDATE_FIELDS = ['amount', 'description', 'billing_time', 'subscriber_name', 'external_subscriber_id', 'metadata'];

/**
 * Each tool: description, input shape, annotations, flags and `build(args)`
 * returning the HTTP request (GET, POST or PATCH). `liveNote` marks tools that
 * move or request real money; `sandbox` marks tools that work only with
 * sk_test_ keys; `validate(args)` returns an error text for argument
 * combinations the schema cannot express, and the request is then not sent.
 */
export const TOOLS = {
  account_status: {
    title: 'Account status',
    description:
      'Call this first. Shows whether this connection works in the sandbox (sk_test_, no real money) or live ' +
      '(sk_live_, real money), the plan with its monthly limit and usage, and whether a live Kaspi cashier is connected. ' +
      'If the user wants to accept real payments and Kaspi is not connected, relay the connection steps from the result.',
    input: {},
    annotations: READ,
    build: () => ({ method: 'GET', path: '/v2/account' }),
    notes: accountNotes,
  },

  create_qr: {
    title: 'Create Kaspi QR payment',
    description:
      'Create a Kaspi Pay QR payment for a given amount. Returns an operation with status "pending", `qr_token` ' +
      '(the link/QR to show the buyer; it lives about 5 minutes) and `expires_at`. ' +
      `${AMOUNT_RULE} ${PAID_RULE} Kaspi may refuse with status "failed" and failure_reason/failure_message.`,
    input: {
      amount: amount('Amount to charge.'),
      comment: z.string().max(500).optional().describe('Optional comment, e.g. "Order #1024".'),
      metadata,
      connection_id: connectionId,
      idempotency_key: idempotencyKey,
    },
    annotations: CREATE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: '/v2/qr',
      body: pick(a, ['amount', 'comment', 'metadata', 'connection_id']),
      idempotencyKey: idempotencyKeyFor('qr', a.idempotency_key),
    }),
    notes: operationNotes,
  },

  create_invoice: {
    title: 'Send Kaspi invoice to a phone',
    description:
      "Send a Kaspi Pay invoice to the customer's phone number; the customer pays it in the Kaspi app. " +
      `${AMOUNT_RULE} Phone in E.164 (+77001234567). ${PAID_RULE} ` +
      'Kaspi may refuse with status "failed" (e.g. the number is not a Kaspi client).',
    input: {
      amount: amount('Amount to charge.'),
      phone,
      comment: z.string().max(500).optional().describe('Optional comment shown with the invoice, e.g. "Order #1025".'),
      metadata,
      connection_id: connectionId,
      idempotency_key: idempotencyKey,
    },
    annotations: CREATE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: '/v2/invoices',
      body: pick(a, ['amount', 'phone', 'comment', 'metadata', 'connection_id']),
      idempotencyKey: idempotencyKeyFor('invoice', a.idempotency_key),
    }),
    notes: operationNotes,
  },

  get_operation: {
    title: 'Get operation',
    description:
      'Get one payment operation (QR or invoice) by id, with its current status: created, pending, paid, cancelled, ' +
      `expired or failed. ${PAID_RULE} Also shows refunded_amount and failure_reason/failure_message. Amounts in whole tenge.`,
    input: { operation_id: id('Operation id returned by create_qr / create_invoice.') },
    annotations: READ,
    build: (a) => ({ method: 'GET', path: `/v2/operations/${enc(a.operation_id)}` }),
    notes: operationNotes,
  },

  list_operations: {
    title: 'List operations',
    description:
      'List payment operations, newest first, with cursor pagination (has_more / next_cursor). Filter by status ' +
      `(use status "paid" to see confirmed payments), type (qr or invoice) and creation date. Amounts in whole tenge. ${PAID_RULE}`,
    input: {
      status: z.enum(OPERATION_STATUS).optional().describe('Filter by status.'),
      type: z.enum(['qr', 'invoice']).optional().describe('Filter by operation type.'),
      date_from: date('Created on or after this date.'),
      date_to: date('Created on or before this date.'),
      connection_id: connectionId,
      limit: limit(100, 20),
      cursor,
    },
    annotations: READ,
    build: (a) => ({
      method: 'GET',
      path: '/v2/operations',
      query: pick(a, ['status', 'type', 'date_from', 'date_to', 'connection_id', 'limit', 'cursor']),
    }),
  },

  cancel_operation: {
    title: 'Cancel operation (irreversible)',
    description:
      'IRREVERSIBLE: cancel an unpaid QR or invoice so the customer can no longer pay it. It cannot be undone; ' +
      'ask the user to confirm the operation id before calling. Does not refund paid operations (use refund for that).',
    input: {
      operation_id: id('Operation id to cancel.'),
      idempotency_key: idempotencyKey,
    },
    annotations: DESTRUCTIVE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: `/v2/operations/${enc(a.operation_id)}/cancel`,
      idempotencyKey: idempotencyKeyFor('cancel', a.idempotency_key),
    }),
    notes: operationNotes,
  },

  refund: {
    title: 'Refund a paid operation (moves money)',
    description:
      'MOVES MONEY, IRREVERSIBLE: return money to the customer for a paid operation, fully or partially. Always ask the ' +
      'user to confirm the operation id and amount before calling. Omit amount for a full refund of the remaining sum. ' +
      `${AMOUNT_RULE} Refund window is 90 days; the key needs the "refund" scope. The operation stays "paid" and its ` +
      'refunded_amount grows. Check the returned refund `status`: Kaspi can refuse with HTTP 200 and status "failed". ' +
      'Pass idempotency_key (e.g. "refund-1024-1") so a retry does not refund twice.',
    input: {
      operation_id: id('Id of the paid operation to refund.'),
      amount: amount('Optional partial refund amount; omit to refund the full remaining amount.').optional(),
      reason: z.string().max(500).optional().describe('Optional reason for the refund.'),
      idempotency_key: idempotencyKey,
    },
    annotations: DESTRUCTIVE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: '/v2/refunds',
      body: pick(a, ['operation_id', 'amount', 'reason']),
      idempotencyKey: idempotencyKeyFor('refund', a.idempotency_key),
    }),
    notes: (r) =>
      r && r.status === 'failed'
        ? [
            `Refund was refused (status "failed"): failure_reason=${r.failure_reason ?? 'n/a'}` +
              (r.failure_message ? `, failure_message="${r.failure_message}"` : '') +
              '. No money was returned.',
          ]
        : [],
  },

  create_payment_link: {
    title: 'Create permanent payment link',
    description:
      'Create a permanent payment page aitole.kz/pay/<slug>. Each click on "Pay" creates a fresh Kaspi QR, so the link ' +
      'can be shared in messengers and bios. Set a fixed amount, or omit it so the customer enters the amount within ' +
      `min_amount/max_amount. ${AMOUNT_RULE} Payments through the link are normal operations with payment_link_id; ` +
      `${PAID_RULE} Note: this endpoint is not idempotent, so do not retry blindly (a taken slug returns 409 slug_taken).`,
    input: {
      title: z.string().min(1).max(80).describe('Title shown on the payment page, e.g. "Consultation".'),
      amount: amount('Fixed amount.').optional(),
      min_amount: amount('Minimum amount when the customer enters it.').optional(),
      max_amount: amount('Maximum amount when the customer enters it.').optional(),
      description: z.string().max(300).optional().describe('Optional description on the page.'),
      merchant_name: z.string().max(60).optional().describe('Optional merchant name shown on the page.'),
      ask_name: z
        .boolean()
        .optional()
        .describe('Ask the customer for their name (default true): Kaspi does not tell who paid by QR.'),
      slug: z
        .string()
        .regex(/^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/, '3-40 chars: lowercase latin, digits, hyphen (not at the edges)')
        .optional()
        .describe('Optional custom address; by default it is built from the title.'),
      connection_id: connectionId,
    },
    annotations: CREATE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: '/v2/payment-links',
      body: pick(a, [
        'title',
        'amount',
        'min_amount',
        'max_amount',
        'description',
        'merchant_name',
        'ask_name',
        'slug',
        'connection_id',
      ]),
    }),
  },

  list_payment_links: {
    title: 'List payment links',
    description:
      'List permanent payment links with their stats: paid_count and paid_total (whole tenge, counting only paid payments). ' +
      'Cursor pagination.',
    input: {
      status: z.enum(['active', 'disabled']).optional().describe('Filter by link status.'),
      limit: limit(100, 50),
      cursor,
    },
    annotations: READ,
    build: (a) => ({ method: 'GET', path: '/v2/payment-links', query: pick(a, ['status', 'limit', 'cursor']) }),
  },

  get_payment_link: {
    title: 'Get payment link',
    description:
      'Get one permanent payment link by id: url, title, amount settings, status (active or disabled) and stats ' +
      'paid_count / paid_total (whole tenge, paid payments only). To see the payments themselves use list_operations.',
    input: { payment_link_id: id('Payment link id returned by create_payment_link / list_payment_links.') },
    annotations: READ,
    build: (a) => ({ method: 'GET', path: `/v2/payment-links/${enc(a.payment_link_id)}` }),
  },

  update_payment_link: {
    title: 'Update or disable payment link',
    description:
      'Change a permanent payment link: title, fixed amount or min/max range, description, merchant name, ask_name. ' +
      'Set status "disabled" to stop accepting payments through it (the page then answers "not found") and ' +
      `"active" to turn it back on; nothing is deleted. Pass only the fields to change. ${AMOUNT_RULE} ` +
      'The slug (address) cannot be changed.',
    input: {
      payment_link_id: id('Payment link id.'),
      title: z.string().min(1).max(80).optional().describe('New title.'),
      amount: amount('New fixed amount.').optional(),
      min_amount: amount('New minimum when the customer enters the amount.').optional(),
      max_amount: amount('New maximum when the customer enters the amount.').optional(),
      description: z.string().max(300).optional().describe('New description.'),
      merchant_name: z.string().max(60).optional().describe('New merchant name shown on the page.'),
      ask_name: z.boolean().optional().describe('Ask the customer for their name.'),
      status: z.enum(['active', 'disabled']).optional().describe('"disabled" stops payments, "active" resumes them.'),
    },
    annotations: UPDATE,
    liveNote: true,
    validate: requireSome(LINK_UPDATE_FIELDS),
    build: (a) => ({
      method: 'PATCH',
      path: `/v2/payment-links/${enc(a.payment_link_id)}`,
      body: pick(a, LINK_UPDATE_FIELDS),
    }),
  },

  create_subscription: {
    title: 'Create recurring invoice (subscription)',
    description:
      "Create a recurring invoice: Kaspi has no auto-debit, so Aitole sends an invoice to the customer's phone on a " +
      'schedule and the customer pays it in Kaspi in one tap. ' +
      `${AMOUNT_RULE} Each invoice is a normal operation with subscription_id; it counts as paid only with status "paid". ` +
      'By default the first invoice is sent one period from now; use bill_immediately or first_billing_at to change it. ' +
      'Pass idempotency_key (e.g. "sub-client-77") so a retry does not create a second subscription.',
    input: {
      phone,
      amount: amount('Amount of each invoice.'),
      period: z.enum(['week', 'month', 'quarter']).describe('Billing period.'),
      billing_day: z
        .number()
        .int()
        .min(1)
        .max(28)
        .optional()
        .describe('Day of the period to bill: 1-7 for week (day of week), 1-28 for month/quarter.'),
      billing_day_from_end: z
        .number()
        .int()
        .min(0)
        .max(27)
        .optional()
        .describe('For month/quarter instead of billing_day: days from the end of the month (0 = last day).'),
      billing_time: z
        .string()
        .regex(/^\d{2}:\d{2}$/, 'HH:MM')
        .optional()
        .describe('Time "HH:MM" in Almaty time, 06:00-22:00 (default 13:00).'),
      bill_immediately: z.boolean().optional().describe('Send the first invoice right away.'),
      first_billing_at: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
        .optional()
        .describe('Date YYYY-MM-DD of the first invoice (not together with bill_immediately).'),
      total_cycles: z.number().int().min(1).max(600).optional().describe('Total number of payments; omit for no end.'),
      description: z
        .string()
        .max(200)
        .optional()
        .describe('Invoice description; "{today}" is replaced by the billing date, e.g. "Course, {today}".'),
      subscriber_name: z.string().max(100).optional().describe('Optional customer name for your records.'),
      external_subscriber_id: z.string().max(100).optional().describe('Optional id of the customer in your system.'),
      metadata,
      on_unpaid: z
        .enum(['expire', 'continue'])
        .optional()
        .describe('After all retries fail: "expire" ends the subscription after a grace period, "continue" moves to the next period.'),
      max_retry_attempts: z.number().int().min(1).max(10).optional().describe('Retries of an unpaid invoice (default 3).'),
      retry_interval_hours: z.number().int().min(1).max(168).optional().describe('Hours between retries (default 24).'),
      grace_period_days: z.number().int().min(1).max(30).optional().describe('Grace period in days (default 3).'),
      connection_id: connectionId,
      idempotency_key: idempotencyKey,
    },
    annotations: CREATE,
    liveNote: true,
    build: (a) => {
      const { idempotency_key, ...body } = a;
      return {
        method: 'POST',
        path: '/v2/subscriptions',
        body: pick(body, Object.keys(body)),
        idempotencyKey: idempotencyKeyFor('subscription', idempotency_key),
      };
    },
  },

  list_subscriptions: {
    title: 'List recurring invoices',
    description:
      'List recurring invoices (subscriptions) with status, amount (whole tenge), period, next_billing_at, cycles_paid ' +
      'and a masked phone. Cursor pagination.',
    input: {
      status: z.enum(['active', 'paused', 'cancelled', 'expired']).optional().describe('Filter by status.'),
      limit: limit(100, 20),
      cursor,
    },
    annotations: READ,
    build: (a) => ({ method: 'GET', path: '/v2/subscriptions', query: pick(a, ['status', 'limit', 'cursor']) }),
  },

  get_subscription: {
    title: 'Get recurring invoice',
    description:
      'Get one recurring invoice (subscription) by id: status (active, paused, cancelled, expired) and status_reason, ' +
      'amount (whole tenge), schedule, next_billing_at, cycles_paid, retry settings and a masked phone.',
    input: { subscription_id: id('Subscription id returned by create_subscription / list_subscriptions.') },
    annotations: READ,
    build: (a) => ({ method: 'GET', path: `/v2/subscriptions/${enc(a.subscription_id)}` }),
  },

  list_subscription_invoices: {
    title: 'List invoices of a recurring invoice',
    description:
      'List the invoices a subscription has sent, each a normal operation with its status. ' +
      `${PAID_RULE} Use it to see which periods the customer paid and which are still pending or expired.`,
    input: { subscription_id: id('Subscription id.') },
    annotations: READ,
    build: (a) => ({ method: 'GET', path: `/v2/subscriptions/${enc(a.subscription_id)}/invoices` }),
  },

  update_subscription: {
    title: 'Update recurring invoice',
    description:
      'Change a recurring invoice that is not cancelled: amount of future invoices, description, billing_time, ' +
      `subscriber_name, external_subscriber_id, metadata. Pass only the fields to change. ${AMOUNT_RULE} ` +
      'Already sent invoices keep their amount. The phone and the period cannot be changed: cancel and create a new one.',
    input: {
      subscription_id: id('Subscription id.'),
      amount: amount('New amount of each future invoice.').optional(),
      description: z
        .string()
        .max(200)
        .optional()
        .describe('New invoice description; "{today}" is replaced by the billing date.'),
      billing_time: z
        .string()
        .regex(/^\d{2}:\d{2}$/, 'HH:MM')
        .optional()
        .describe('New time "HH:MM" in Almaty time, 06:00-22:00.'),
      subscriber_name: z.string().max(100).optional().describe('Customer name for your records.'),
      external_subscriber_id: z.string().max(100).optional().describe('Id of the customer in your system.'),
      metadata,
    },
    annotations: UPDATE,
    liveNote: true,
    validate: requireSome(SUB_UPDATE_FIELDS),
    build: (a) => ({
      method: 'PATCH',
      path: `/v2/subscriptions/${enc(a.subscription_id)}`,
      body: pick(a, SUB_UPDATE_FIELDS),
    }),
  },

  pause_subscription: {
    title: 'Pause recurring invoice',
    description:
      'Pause an active recurring invoice: no new invoices are sent until resume_subscription. An invoice already sent stays payable. ' +
      'Reversible, unlike cancel_subscription.',
    input: { subscription_id: id('Subscription id to pause.'), idempotency_key: idempotencyKey },
    annotations: UPDATE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: `/v2/subscriptions/${enc(a.subscription_id)}/pause`,
      idempotencyKey: idempotencyKeyFor('subscription-pause', a.idempotency_key),
    }),
  },

  resume_subscription: {
    title: 'Resume recurring invoice',
    description:
      'Resume a paused or expired recurring invoice. Billing continues from the next scheduled date (see next_billing_at ' +
      'in the result); periods skipped meanwhile are not billed. A cancelled or fully paid one cannot be resumed.',
    input: { subscription_id: id('Subscription id to resume.'), idempotency_key: idempotencyKey },
    annotations: UPDATE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: `/v2/subscriptions/${enc(a.subscription_id)}/resume`,
      idempotencyKey: idempotencyKeyFor('subscription-resume', a.idempotency_key),
    }),
  },

  cancel_subscription: {
    title: 'Cancel recurring invoice (irreversible)',
    description:
      'IRREVERSIBLE: cancel a recurring invoice (subscription); no further invoices will be sent to the customer and it ' +
      'cannot be resumed. Ask the user to confirm the subscription id before calling. Already paid invoices are not refunded.',
    input: {
      subscription_id: id('Subscription id to cancel.'),
      idempotency_key: idempotencyKey,
    },
    annotations: DESTRUCTIVE,
    liveNote: true,
    build: (a) => ({
      method: 'POST',
      path: `/v2/subscriptions/${enc(a.subscription_id)}/cancel`,
      idempotencyKey: idempotencyKeyFor('subscription-cancel', a.idempotency_key),
    }),
  },

  list_events: {
    title: 'List account events',
    description:
      'List the account event log, newest first, with cursor pagination: payment.created, payment.paid, payment.expired, ' +
      'payment.cancelled, payment.refunded, connection.session_expired, connection.restored, billing.*. ' +
      'payment.paid is the confirmation that money was received. Use it as a fallback when a webhook was missed.',
    input: {
      type: z.enum(EVENT_TYPES).optional().describe('Filter by event type.'),
      date_from: date('Created on or after this date.'),
      date_to: date('Created on or before this date.'),
      connection_id: connectionId,
      limit: limit(100, 20),
      cursor,
    },
    annotations: READ,
    build: (a) => ({
      method: 'GET',
      path: '/v2/events',
      query: pick(a, ['type', 'date_from', 'date_to', 'connection_id', 'limit', 'cursor']),
    }),
  },

  sandbox_pay: {
    title: 'Sandbox: mark operation paid',
    description:
      'SANDBOX ONLY (sk_test_ key): simulate the customer paying a sandbox QR or invoice. No real money. The operation ' +
      'status changes to "paid" a few seconds later (the same poller as in production); check with get_operation.',
    input: { operation_id: id('Sandbox operation id.') },
    annotations: { ...CREATE, idempotentHint: true },
    sandbox: true,
    build: (a) => ({ method: 'POST', path: `/v2/sandbox/operations/${enc(a.operation_id)}/pay` }),
  },

  sandbox_expire: {
    title: 'Sandbox: expire operation',
    description:
      'SANDBOX ONLY (sk_test_ key): simulate a sandbox QR or invoice expiring unpaid. The status changes to "expired" ' +
      'a few seconds later; check with get_operation.',
    input: { operation_id: id('Sandbox operation id.') },
    annotations: { ...CREATE, idempotentHint: true },
    sandbox: true,
    build: (a) => ({ method: 'POST', path: `/v2/sandbox/operations/${enc(a.operation_id)}/expire` }),
  },

  sandbox_reject: {
    title: 'Sandbox: customer rejects invoice',
    description:
      'SANDBOX ONLY (sk_test_ key): simulate the customer rejecting the invoice in Kaspi. The operation becomes ' +
      '"cancelled" with failure_reason "payer_refused" a few seconds later; check with get_operation.',
    input: { operation_id: id('Sandbox operation id.') },
    annotations: { ...CREATE, idempotentHint: true },
    sandbox: true,
    build: (a) => ({ method: 'POST', path: `/v2/sandbox/operations/${enc(a.operation_id)}/reject` }),
  },

  sandbox_bill_now: {
    title: 'Sandbox: bill subscription now',
    description:
      'SANDBOX ONLY (sk_test_ key): run the next step of a sandbox recurring invoice right now instead of waiting for ' +
      'its date (sends the next invoice or the next retry).',
    input: { subscription_id: id('Sandbox subscription id.') },
    annotations: CREATE,
    sandbox: true,
    build: (a) => ({ method: 'POST', path: `/v2/sandbox/subscriptions/${enc(a.subscription_id)}/bill-now` }),
  },
};

export const LIVE_NOTE =
  'LIVE MODE (sk_live_ key): this request involves real money on the merchant\'s Kaspi account. ' +
  'Make sure the user explicitly confirmed it.';

export const SANDBOX_REFUSAL =
  'This tool works only with a sandbox key (sk_test_...). The configured key is a live key (sk_live_...), so the ' +
  'request was not sent. To test payment flows, configure AITOLE_API_KEY with a sk_test_ key.';

/**
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {{ request: Function }} client
 * @param {{ apiKey: string, mode: 'test' | 'live' }} cfg
 */
export function registerTools(server, client, { apiKey, mode }) {
  for (const [name, tool] of Object.entries(TOOLS)) {
    server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: tool.annotations,
      },
      async (args) => {
        if (tool.sandbox && mode !== 'test') return errorResult(SANDBOX_REFUSAL, apiKey);
        const invalid = tool.validate?.(args ?? {});
        if (invalid !== undefined) return errorResult(invalid, apiKey);
        const { method, path, ...opts } = tool.build(args ?? {});
        try {
          const data = await client.request(method, path, opts);
          const notes = tool.notes ? tool.notes(data) : [];
          if (tool.liveNote && mode === 'live') notes.push(LIVE_NOTE);
          return okResult(data, notes, apiKey);
        } catch (err) {
          return errorResult(errorMessage(err), apiKey);
        }
      },
    );
  }
}
