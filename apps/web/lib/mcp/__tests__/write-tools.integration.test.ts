/**
 * Integration tests for price_estimate, events_since and the write tools
 * (TASK-261 step 5).
 *
 * An MCP SDK client calls /api/mcp's route handler with the service token and
 * `x-mcp-client: test-client`. Write tools call callInternalApi, whose loopback
 * fetch is stubbed here to invoke the REAL /api/v1 route handlers in-process
 * (imported below), so validation, pricing, the RLS session and
 * appendAuditLog all run. The pool runs as the restricted ai_fsm_web role.
 *
 * Needs TEST_DATABASE_URL (seeding, superuser) and TEST_RUNTIME_DATABASE_URL
 * (ai_fsm_web); skipped when either is unset.
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ENGINE_VERSION, buildPricingRules, computeEstimate } from "@ai-fsm/domain";

vi.mock("../../env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL, AUTH_SECRET: "x".repeat(32) }),
}));
// Route handlers read the cookie session first; these requests carry none.
// A test can sign in as an app user by setting cookieSession.token.
// With `once`, the token is used by the next request only (the screen-approval
// call), not by the loopback calls the approved tool then makes.
const cookieSession = vi.hoisted(() => ({ token: undefined as string | undefined, once: false }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      if (name !== "fsm_session" || !cookieSession.token) return undefined;
      const value = cookieSession.token;
      if (cookieSession.once) Object.assign(cookieSession, { token: undefined, once: false });
      return { value };
    },
  }),
  headers: async () => new Headers(),
}));
// The service token is DovetailsOS only; other apps arrive with OAuth tokens.
// "Bearer test-oauth:<client>" stands in for an app's verified access token.
vi.mock("../access-token", () => ({
  verifyAccessToken: async (token: string, traceId: string) => {
    if (!token.startsWith("test-oauth:")) return null;
    const { resolveServiceOwner } = await import("../../auth/service-token");
    return { ...(await resolveServiceOwner(traceId)), client: token.slice("test-oauth:".length) };
  },
}));
// Owner pushes are captured, not sent: the approval code is only in the push.
const pushed = vi.hoisted(() => ({ calls: [] as Array<{ userIds: string[]; input: any }> }));
vi.mock("../../push/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../push/send")>()),
  sendPushToUsers: async (_accountId: string, userIds: string[], input: unknown) => {
    pushed.calls.push({ userIds, input });
    return userIds.length;
  },
}));

// No real email, text, PDF render or Square call: the invoice send and
// payment-link routes run for real down to these delivery edges.
const delivery = vi.hoisted(() => ({
  emails: [] as Array<{ to: string; subject: string }>,
  texts: 0,
  logged: [] as string[],
  /** TASK-273 texting tests turn the gateway on and let texts succeed. */
  gateway: false,
  smsOk: false,
  lastText: null as null | { phone: string; message: string },
}));
vi.mock("../../email/mailer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../email/mailer")>()),
  isEmailConfigured: () => true,
  sendEmail: async (opts: { to: string; subject: string }) => {
    delivery.emails.push({ to: opts.to, subject: opts.subject });
    return { ok: true };
  },
}));
vi.mock("../../sms/gateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sms/gateway")>()),
  isSmsGatewayConfigured: () => delivery.gateway,
  sendSmsViaGateway: async (opts: { phone: string; message: string }) => {
    delivery.texts++;
    delivery.lastText = { phone: opts.phone, message: opts.message };
    return delivery.smsOk ? { ok: true, messageId: `msg-${delivery.texts}` } : { ok: false, error: "no texts in tests" };
  },
}));
// lib/invoices/send.ts logs through the bare pool (no account session), which
// the restricted ai_fsm_web role refuses under RLS; record it here instead.
// With realLog.pool set, the row is also really inserted, on another
// connection (as the bare pool does in production), so its client_id FK check
// meets any lock the send transaction holds on the client row. A 3 s
// statement_timeout turns a self-wait into a failure instead of a hang.
const realLog = vi.hoisted(() => ({ pool: null as null | { connect(): Promise<any> } }));
vi.mock("../../communications-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../communications-log")>()),
  logCommunication: async (opts: { accountId: string; channel: string; direction: string; outcome: string; clientId?: string | null; bodyPreview?: string | null }) => {
    delivery.logged.push(`${opts.channel}:${opts.outcome}`);
    if (!realLog.pool) return null;
    const db = await realLog.pool.connect();
    try {
      await db.query("SET statement_timeout = 3000");
      const { rows } = await db.query(
        `INSERT INTO communications_log (account_id, channel, direction, outcome, client_id, body_preview)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [opts.accountId, opts.channel, opts.direction, opts.outcome, opts.clientId ?? null, opts.bodyPreview ?? null],
      );
      return rows[0].id as string;
    } finally {
      await db.query("RESET statement_timeout").catch(() => {});
      db.release();
    }
  },
}));
vi.mock("../../pdf/load", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../pdf/load")>()),
  loadInvoicePdf: async () => null,
}));
vi.mock("../../integrations/square-payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../integrations/square-payments")>()),
  loadSquareSettings: async () => ({ enabled: true, secrets: { accessToken: "test" }, config: { locationId: "L1" } }),
  createSquarePaymentLink: async (_settings: unknown, o: { amountCents: number }) => ({
    orderId: `ord-${o.amountCents}`, paymentLinkId: "pl-1", url: "https://square.link/u/test",
  }),
}));

import { POST as MCP_POST } from "../../../app/api/mcp/route";
import { POST as ESTIMATES_POST } from "../../../app/api/v1/estimates/route";
import { DELETE as ESTIMATE_DELETE, GET as ESTIMATE_GET, PATCH as ESTIMATE_PATCH } from "../../../app/api/v1/estimates/[id]/route";
import { POST as ESTIMATE_SEND_POST } from "../../../app/api/v1/estimates/[id]/send/route";
import { POST as ESTIMATE_TRANSITION_POST } from "../../../app/api/v1/estimates/[id]/transition/route";
import { POST as ESTIMATE_CREATE_JOB_POST } from "../../../app/api/v1/estimates/[id]/create-job/route";
import { POST as ESTIMATE_TRAVEL_POST } from "../../../app/api/v1/estimates/[id]/travel/route";
import { GET as BOOKINGS_GET, POST as BOOKINGS_POST } from "../../../app/api/v1/booking-requests/route";
import { GET as BOOKING_GET, PATCH as BOOKING_PATCH } from "../../../app/api/v1/booking-requests/[id]/route";
import { POST as BOOKING_CONVERT_POST } from "../../../app/api/v1/booking-requests/[id]/convert/route";
import { POST as QUICK_BOOK_POST } from "../../../app/api/v1/quick-book/route";
import { POST as VISITS_POST } from "../../../app/api/v1/jobs/[id]/visits/route";
import { POST as BULK_VISITS_POST } from "../../../app/api/v1/jobs/[id]/visits/bulk/route";
import { PATCH as PRICING_PATCH } from "../../../app/api/v1/pricing/settings/route";
import { PATCH as PRICE_BOOK_PATCH } from "../../../app/api/v1/price-book/[id]/route";
import { POST as ACTION_ITEMS_POST } from "../../../app/api/v1/action-items/route";
import { POST as NOTES_POST } from "../../../app/api/v1/properties/[id]/notes/route";
import { POST as CLIENTS_POST } from "../../../app/api/v1/clients/route";
import { GET as CLIENT_GET, PATCH as CLIENT_PATCH, DELETE as CLIENT_DELETE } from "../../../app/api/v1/clients/[id]/route";
import { GET as PROPERTIES_GET, POST as PROPERTIES_POST } from "../../../app/api/v1/properties/route";
import { POST as PROPERTY_CONTACTS_POST } from "../../../app/api/v1/properties/[id]/contacts/route";
import { PATCH as PROPERTY_CONTACT_PATCH, DELETE as PROPERTY_CONTACT_DELETE } from "../../../app/api/v1/properties/[id]/contacts/[contactId]/route";
import { PATCH as PROPERTY_PATCH } from "../../../app/api/v1/properties/[id]/route";
import { POST as JOBS_POST } from "../../../app/api/v1/jobs/route";
import { PATCH as JOB_PATCH, DELETE as JOB_DELETE } from "../../../app/api/v1/jobs/[id]/route";
import { POST as JOB_TRANSITION_POST } from "../../../app/api/v1/jobs/[id]/transition/route";
import { POST as JOB_ARCHIVE_POST } from "../../../app/api/v1/jobs/[id]/archive/route";
import { POST as JOB_MERGE_POST } from "../../../app/api/v1/jobs/[id]/merge/route";
import { MOVED_BY_ENTITY, MOVED_BY_JOB_ID, MOVED_WITH_RULES } from "../../jobs/merge";
import { GET as APPROVALS_GET } from "../../../app/api/v1/approvals/route";
import { GET as APPROVAL_GET } from "../../../app/api/v1/approvals/[id]/route";
import { POST as APPROVE_POST } from "../../../app/api/v1/approvals/[id]/approve/route";
import { POST as DENY_POST } from "../../../app/api/v1/approvals/[id]/deny/route";
import { POST as RELEASE_NOTICES_POST } from "../../../app/api/v1/visits/[id]/release-notices/route";
import { POST as INVOICES_POST } from "../../../app/api/v1/invoices/route";
import { GET as INVOICE_GET, PATCH as INVOICE_PATCH, DELETE as INVOICE_DELETE } from "../../../app/api/v1/invoices/[id]/route";
import { POST as LINES_POST } from "../../../app/api/v1/invoices/[id]/line-items/route";
import { PATCH as LINE_PATCH, DELETE as LINE_DELETE } from "../../../app/api/v1/invoices/[id]/line-items/[lineItemId]/route";
import { POST as LABOR_FROM_TIME_POST } from "../../../app/api/v1/invoices/[id]/labor-from-time/route";
import { POST as MATERIALS_POST } from "../../../app/api/v1/invoices/[id]/materials-from-expenses/route";
import { POST as LINK_EXPENSES_POST } from "../../../app/api/v1/invoices/[id]/link-expenses/route";
import { POST as LABOR_RATE_POST } from "../../../app/api/v1/invoices/[id]/labor-rate/route";
import { POST as TRANSITION_POST } from "../../../app/api/v1/invoices/[id]/transition/route";
import { POST as SQUARE_LINK_POST } from "../../../app/api/v1/invoices/[id]/square-link/route";
import { POST as PAYMENTS_POST } from "../../../app/api/v1/invoices/[id]/payments/route";
import { POST as SEND_POST } from "../../../app/api/v1/invoices/[id]/send/route";
import { DELETE as PAYMENT_DELETE } from "../../../app/api/v1/payments/[id]/route";
import { POST as DEPOSIT_INVOICE_POST } from "../../../app/api/v1/jobs/[id]/deposit-invoice/route";
import { POST as PROGRESS_INVOICE_POST } from "../../../app/api/v1/jobs/[id]/progress-invoice/route";
import { GET as EXPENSES_GET, POST as EXPENSES_POST } from "../../../app/api/v1/expenses/route";
import { GET as EXPENSE_GET, PATCH as EXPENSE_PATCH, DELETE as EXPENSE_DELETE } from "../../../app/api/v1/expenses/[id]/route";
import { PUT as EXPENSE_LINES_PUT } from "../../../app/api/v1/expenses/[id]/line-items/route";
import { GET as WORK_ORDERS_GET, POST as WORK_ORDERS_POST } from "../../../app/api/v1/work-orders/route";
import { GET as WORK_ORDER_GET, PATCH as WORK_ORDER_PATCH, DELETE as WORK_ORDER_DELETE } from "../../../app/api/v1/work-orders/[id]/route";
import { POST as WORK_ORDER_SPLIT_POST } from "../../../app/api/v1/work-orders/[id]/split/route";
import { PATCH as WORK_ORDER_OUTCOME_PATCH } from "../../../app/api/v1/work-orders/[id]/task-outcome/route";
import { GET as CHANGE_ORDERS_GET, POST as CHANGE_ORDERS_POST } from "../../../app/api/v1/change-orders/route";
import { GET as CHANGE_ORDER_GET, PATCH as CHANGE_ORDER_PATCH } from "../../../app/api/v1/change-orders/[id]/route";
import { GET as JOB_MATERIALS_GET, POST as JOB_MATERIALS_POST } from "../../../app/api/v1/jobs/[id]/materials/route";
import { PATCH as JOB_MATERIAL_PATCH, DELETE as JOB_MATERIAL_DELETE } from "../../../app/api/v1/jobs/[id]/materials/[lineId]/route";
import { POST as JOB_LINK_EXPENSES_POST } from "../../../app/api/v1/jobs/[id]/link-expenses/route";
import { GET as JOB_LINKABLE_EXPENSES_GET } from "../../../app/api/v1/jobs/[id]/linkable-expenses/route";
import { POST as JOB_REPORT_POST } from "../../../app/api/v1/jobs/[id]/customer-report/route";
import { POST as VISIT_REASSIGN_POST } from "../../../app/api/v1/visits/[id]/reassign/route";
import { POST as CLIENT_SMS_POST } from "../../../app/api/v1/clients/[id]/sms/route";
import { PATCH as INVOICE_LINKS_PATCH } from "../../../app/api/v1/invoices/[id]/document-links/route";
import { createSession } from "../../auth/session";
import { INTERNAL_SECRET_HEADER, internalApiSecret } from "../../auth/service-token";
import createDraftEstimateTool from "../tools/write/create-draft-estimate";
import { getPool } from "../../db";
import { rowToPricingSettings } from "../../pricing/settings";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("write-tools integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

const URL_MCP = "http://localhost/api/mcp";
const TOKEN = "write-tools-integration-token-0123456789";
const CLIENT = "test-client";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Handler = (req: NextRequest) => Promise<Response>;
const ROUTES: Array<[string, RegExp, Handler]> = [
  ["POST", /^\/api\/v1\/estimates$/, ESTIMATES_POST],
  ["GET", /^\/api\/v1\/estimates\/[^/]+$/, ESTIMATE_GET],
  ["PATCH", /^\/api\/v1\/estimates\/[^/]+$/, ESTIMATE_PATCH],
  ["DELETE", /^\/api\/v1\/estimates\/[^/]+$/, ESTIMATE_DELETE],
  ["POST", /^\/api\/v1\/estimates\/[^/]+\/send$/, ESTIMATE_SEND_POST],
  ["POST", /^\/api\/v1\/estimates\/[^/]+\/transition$/, ESTIMATE_TRANSITION_POST],
  ["POST", /^\/api\/v1\/estimates\/[^/]+\/create-job$/, ESTIMATE_CREATE_JOB_POST],
  ["POST", /^\/api\/v1\/estimates\/[^/]+\/travel$/, ESTIMATE_TRAVEL_POST],
  ["GET", /^\/api\/v1\/booking-requests$/, BOOKINGS_GET],
  ["POST", /^\/api\/v1\/booking-requests$/, BOOKINGS_POST],
  ["GET", /^\/api\/v1\/booking-requests\/[^/]+$/, BOOKING_GET],
  ["PATCH", /^\/api\/v1\/booking-requests\/[^/]+$/, BOOKING_PATCH],
  ["POST", /^\/api\/v1\/booking-requests\/[^/]+\/convert$/, BOOKING_CONVERT_POST],
  ["POST", /^\/api\/v1\/quick-book$/, QUICK_BOOK_POST],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/visits$/, VISITS_POST],
  ["PATCH", /^\/api\/v1\/pricing\/settings$/, PRICING_PATCH],
  ["PATCH", /^\/api\/v1\/price-book\/[^/]+$/, PRICE_BOOK_PATCH],
  ["POST", /^\/api\/v1\/properties\/[^/]+\/notes$/, NOTES_POST],
  ["POST", /^\/api\/v1\/action-items$/, ACTION_ITEMS_POST],
  ["POST", /^\/api\/v1\/clients$/, CLIENTS_POST],
  ["GET", /^\/api\/v1\/clients\/[^/]+$/, CLIENT_GET],
  ["PATCH", /^\/api\/v1\/clients\/[^/]+$/, CLIENT_PATCH],
  ["GET", /^\/api\/v1\/properties$/, PROPERTIES_GET],
  ["POST", /^\/api\/v1\/properties$/, PROPERTIES_POST],
  ["POST", /^\/api\/v1\/properties\/[^/]+\/contacts$/, PROPERTY_CONTACTS_POST],
  ["PATCH", /^\/api\/v1\/properties\/[^/]+\/contacts\/[^/]+$/, PROPERTY_CONTACT_PATCH],
  ["DELETE", /^\/api\/v1\/properties\/[^/]+\/contacts\/[^/]+$/, PROPERTY_CONTACT_DELETE],
  ["PATCH", /^\/api\/v1\/properties\/[^/]+$/, PROPERTY_PATCH],
  ["POST", /^\/api\/v1\/jobs$/, JOBS_POST],
  ["PATCH", /^\/api\/v1\/jobs\/[^/]+$/, JOB_PATCH],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/transition$/, JOB_TRANSITION_POST],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/archive$/, JOB_ARCHIVE_POST],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/merge$/, JOB_MERGE_POST],
  ["GET", /^\/api\/v1\/approvals$/, APPROVALS_GET],
  ["GET", /^\/api\/v1\/approvals\/[^/]+$/, APPROVAL_GET],
  ["POST", /^\/api\/v1\/approvals\/[^/]+\/approve$/, APPROVE_POST],
  ["POST", /^\/api\/v1\/approvals\/[^/]+\/deny$/, DENY_POST],
  ["POST", /^\/api\/v1\/invoices$/, INVOICES_POST],
  ["GET", /^\/api\/v1\/invoices\/[^/]+$/, INVOICE_GET],
  ["PATCH", /^\/api\/v1\/invoices\/[^/]+$/, INVOICE_PATCH],
  ["DELETE", /^\/api\/v1\/invoices\/[^/]+$/, INVOICE_DELETE],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/line-items$/, LINES_POST],
  ["PATCH", /^\/api\/v1\/invoices\/[^/]+\/line-items\/[^/]+$/, LINE_PATCH],
  ["DELETE", /^\/api\/v1\/invoices\/[^/]+\/line-items\/[^/]+$/, LINE_DELETE],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/labor-from-time$/, LABOR_FROM_TIME_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/materials-from-expenses$/, MATERIALS_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/link-expenses$/, LINK_EXPENSES_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/labor-rate$/, LABOR_RATE_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/transition$/, TRANSITION_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/square-link$/, SQUARE_LINK_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/payments$/, PAYMENTS_POST],
  ["POST", /^\/api\/v1\/invoices\/[^/]+\/send$/, SEND_POST],
  ["DELETE", /^\/api\/v1\/payments\/[^/]+$/, PAYMENT_DELETE],
  ["GET", /^\/api\/v1\/expenses$/, EXPENSES_GET],
  ["POST", /^\/api\/v1\/expenses$/, EXPENSES_POST],
  ["GET", /^\/api\/v1\/expenses\/[^/]+$/, EXPENSE_GET],
  ["PATCH", /^\/api\/v1\/expenses\/[^/]+$/, EXPENSE_PATCH],
  ["DELETE", /^\/api\/v1\/expenses\/[^/]+$/, EXPENSE_DELETE],
  ["PUT", /^\/api\/v1\/expenses\/[^/]+\/line-items$/, EXPENSE_LINES_PUT],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/deposit-invoice$/, DEPOSIT_INVOICE_POST],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/progress-invoice$/, PROGRESS_INVOICE_POST],
  ["GET", /^\/api\/v1\/work-orders$/, WORK_ORDERS_GET],
  ["POST", /^\/api\/v1\/work-orders$/, WORK_ORDERS_POST],
  ["GET", /^\/api\/v1\/work-orders\/[^/]+$/, WORK_ORDER_GET],
  ["PATCH", /^\/api\/v1\/work-orders\/[^/]+$/, WORK_ORDER_PATCH],
  ["DELETE", /^\/api\/v1\/work-orders\/[^/]+$/, WORK_ORDER_DELETE],
  ["POST", /^\/api\/v1\/work-orders\/[^/]+\/split$/, WORK_ORDER_SPLIT_POST],
  ["PATCH", /^\/api\/v1\/work-orders\/[^/]+\/task-outcome$/, WORK_ORDER_OUTCOME_PATCH],
  ["GET", /^\/api\/v1\/change-orders$/, CHANGE_ORDERS_GET],
  ["POST", /^\/api\/v1\/change-orders$/, CHANGE_ORDERS_POST],
  ["GET", /^\/api\/v1\/change-orders\/[^/]+$/, CHANGE_ORDER_GET],
  ["PATCH", /^\/api\/v1\/change-orders\/[^/]+$/, CHANGE_ORDER_PATCH],
  ["GET", /^\/api\/v1\/jobs\/[^/]+\/materials$/, JOB_MATERIALS_GET],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/materials$/, JOB_MATERIALS_POST],
  ["PATCH", /^\/api\/v1\/jobs\/[^/]+\/materials\/[^/]+$/, JOB_MATERIAL_PATCH],
  ["DELETE", /^\/api\/v1\/jobs\/[^/]+\/materials\/[^/]+$/, JOB_MATERIAL_DELETE],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/link-expenses$/, JOB_LINK_EXPENSES_POST],
  ["GET", /^\/api\/v1\/jobs\/[^/]+\/linkable-expenses$/, JOB_LINKABLE_EXPENSES_GET],
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/customer-report$/, JOB_REPORT_POST],
  ["DELETE", /^\/api\/v1\/jobs\/[^/]+$/, JOB_DELETE],
  ["DELETE", /^\/api\/v1\/clients\/[^/]+$/, CLIENT_DELETE],
  ["POST", /^\/api\/v1\/visits\/[^/]+\/reassign$/, VISIT_REASSIGN_POST],
  ["POST", /^\/api\/v1\/clients\/[^/]+\/sms$/, CLIENT_SMS_POST],
  ["PATCH", /^\/api\/v1\/invoices\/[^/]+\/document-links$/, INVOICE_LINKS_PATCH],
];

/** Every loopback request a write tool made (method, path, client header). */
const internalCalls: Array<{ method: string; path: string; client: string | null }> = [];

/** When set, the next loopback call answers this 5xx instead of running the route. */
const loopbackFault = { status: 0 };

/**
 * When set, runs once just before the first loopback call whose path matches,
 * i.e. after the approval executor's own revision check passed: an edit
 * landing between that check and the mutation route's transaction.
 */
const beforeRoute = { path: null as RegExp | null, fn: null as null | (() => Promise<void>) };

/** callInternalApi's loopback fetch, dispatched to the real route handlers. */
async function loopbackFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const raw = input instanceof Request ? input : new Request(input, init);
  if (new URL(raw.url).origin !== "http://127.0.0.1:3000") throw new Error(`unexpected fetch ${raw.url}`);
  if (loopbackFault.status) {
    const status = loopbackFault.status;
    loopbackFault.status = 0;
    return Response.json({ error: { message: "database is down" } }, { status });
  }
  const req = new NextRequest(raw);
  if (beforeRoute.fn && beforeRoute.path?.test(req.nextUrl.pathname)) {
    const fn = beforeRoute.fn;
    Object.assign(beforeRoute, { path: null, fn: null });
    await fn();
  }
  internalCalls.push({ method: req.method, path: req.nextUrl.pathname, client: req.headers.get("x-mcp-client") });
  const route = ROUTES.find(([m, re]) => m === req.method && re.test(req.nextUrl.pathname));
  if (!route) return Response.json({ error: { message: "no such route in test" } }, { status: 404 });
  return route[2](req);
}

/** The MCP client's HTTP calls go straight into the /api/mcp handler. */
const mcpFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  MCP_POST(new Request(input, init));

/** Auth headers for `client`: the service token for DovetailsOS, a (faked) OAuth token for any other app. */
function authFor(client?: string): Record<string, string> {
  if (!client || client === "dovetails-os") return { authorization: `Bearer ${TOKEN}` };
  return { authorization: `Bearer test-oauth:${client}` };
}

async function connect(clientName: string) {
  const client = new Client({ name: "write-it", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_MCP), {
      fetch: mcpFetch,
      requestInit: { headers: authFor(clientName) },
    }),
  );
  return client;
}

async function listToolNames(clientName: string): Promise<string[]> {
  const client = await connect(clientName);
  try {
    return (await client.listTools()).tools.map((t) => t.name);
  } finally {
    await client.close();
  }
}

/** The one-time code from the newest approval push for this request. */
function codeFor(approvalId: string): string {
  const push = [...pushed.calls].reverse().find((c) => c.input.approvalId === approvalId);
  const m = /Code (\d{6})$/.exec(push?.input.body ?? "");
  if (!m) throw new Error(`no approval push for ${approvalId}`);
  return m[1];
}

async function call(name: string, args: Record<string, unknown>) {
  const client = await connect(CLIENT);
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0].text;
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: text };
    }
    return { isError: !!result.isError, body };
  } finally {
    await client.close();
  }
}

describe.skipIf(!enabled)("write tools, price_estimate and events_since (ai_fsm_web role)", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const accountA = randomUUID();
  const accountB = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const emailA = `write-a-${randomUUID()}@test.invalid`;
  let clientA: string;
  let clientB: string;
  let propA: string;
  let jobA: string;
  let walkVisit: string;
  let priceBookId: string;
  let priceBookBefore: Record<string, unknown>;
  let invoiceOnlyInWorkflow: string;
  let bookedVisit: string;
  const realFetch = globalThis.fetch;
  /** Estimates the TASK-270 tests sent through an approved send_estimate (the second raced and was refused). */
  const estimateSends: string[] = [];
  /** Jobs whose report send_customer_report reached the route for (publish then send, or a raced publish). */
  const reportSends: string[] = [];
  /** Customers an approved chat text reached the texting route for (TASK-273). */
  const textSends: string[] = [];
  /** Work orders the TASK-271 tests made, in order. */
  const wos: string[] = [];
  const savedEnv = { ...process.env };

  const one = async (sql: string, params: unknown[]) => (await admin.query<{ id: string }>(sql, params)).rows[0].id;

  async function auditRows(entityType: string, entityId: string) {
    const { rows } = await admin.query<{ action: string; client: string | null; trace_id: string | null; new_value: any }>(
      `SELECT action, client, trace_id::text, new_value FROM audit_log
        WHERE account_id = $1 AND entity_type = $2 AND entity_id = $3 ORDER BY created_at`,
      [accountA, entityType, entityId],
    );
    return rows;
  }

  function expectAttributed(rows: Array<{ client: string | null; trace_id: string | null }>) {
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.client).toBe(CLIENT);
      expect(r.trace_id).toMatch(UUID);
    }
  }

  beforeAll(async () => {
    for (const [acct, owner, email] of [
      [accountA, ownerA, emailA],
      [accountB, ownerB, `write-b-${randomUUID()}@test.invalid`],
    ]) {
      await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'Write IT')", [acct]);
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, 'Write owner', 'x', 'owner')`,
        [owner, acct, email],
      );
    }
    clientA = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Pat Alpha') RETURNING id", [accountA]);
    clientB = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Pat Beta') RETURNING id", [accountB]);
    propA = await one(
      "INSERT INTO properties (account_id, client_id, address) VALUES ($1, $2, '7 Oak St') RETURNING id",
      [accountA, clientA],
    );
    jobA = await one(
      "INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'Porch', $4) RETURNING id",
      [accountA, clientA, propA, ownerA],
    );
    await admin.query(
      "INSERT INTO business_pricing_settings (account_id, labor_billing_cents_per_hour, labor_cost_cents_per_hour) VALUES ($1, 11000, 4000)",
      [accountA],
    );
    const pb = await admin.query("SELECT * FROM price_book WHERE code = '5001'");
    priceBookBefore = pb.rows[0];
    priceBookId = priceBookBefore.id as string;

    // Feed rows, settled (older than the 10 s lag), plus decoys.
    walkVisit = await one(
      `INSERT INTO visits (account_id, job_id, visit_type, status, scheduled_start, scheduled_end)
       VALUES ($1, $2, 'sales_walkthrough', 'completed', now() - interval '3 hours', now() - interval '2 hours') RETURNING id`,
      [accountA, jobA],
    );
    const estForEvent = await one(
      "INSERT INTO estimates (account_id, client_id, status, created_by) VALUES ($1, $2, 'approved', $3) RETURNING id",
      [accountA, clientA, ownerA],
    );
    await admin.query(
      `INSERT INTO attention_events (account_id, type, entity_type, entity_id, title, href, created_at)
       VALUES ($1, 'estimate.approved', 'estimate', $2, 'Estimate approved', '/app/estimates/x', now() - interval '120 seconds')`,
      [accountA, estForEvent],
    );
    await admin.query(
      `INSERT INTO workflow_events (account_id, event_type, entity_type, entity_id, created_at)
       VALUES ($1, 'estimate.approved', 'estimate', $2, now() - interval '119 seconds'),
              ($1, 'visit.completed', 'visit', $3, now() - interval '60 seconds')`,
      [accountA, estForEvent, walkVisit],
    );
    const invoiceX = randomUUID();
    const invoiceY = randomUUID();
    await admin.query(
      `INSERT INTO attention_events (account_id, type, entity_type, entity_id, title, href, created_at)
       VALUES ($1, 'invoice.paid', 'invoice', $2, 'Invoice paid', '/app/invoices/x', now() - interval '50 seconds')`,
      [accountA, invoiceX],
    );
    await admin.query(
      `INSERT INTO workflow_events (account_id, event_type, entity_type, entity_id, created_at)
       VALUES ($1, 'invoice.paid', 'invoice', $2, now() - interval '49 seconds'),
              ($1, 'invoice.paid', 'invoice', $3, now() - interval '40 seconds')`,
      [accountA, invoiceX, invoiceY],
    );
    invoiceOnlyInWorkflow = invoiceY;
    await admin.query(
      `INSERT INTO communications_log (account_id, client_id, channel, direction, outcome, body_preview, created_at, initiated_by)
       VALUES ($1, $2, 'sms', 'inbound', 'received', 'Can you look at my porch?', now() - interval '90 seconds', NULL),
              ($1, $2, 'sms', 'outbound', 'sent', 'outbound reply', now() - interval '80 seconds', $5),
              ($1, $2, 'sms', 'outbound', 'sent', 'automated reminder', now() - interval '79 seconds', NULL),
              ($1, $2, 'email', 'outbound', 'sent', 'automated email', now() - interval '78 seconds', NULL),
              ($1, $2, 'sms', 'outbound', 'failed', 'failed text', now() - interval '77 seconds', $5),
              ($3, $4, 'sms', 'inbound', 'received', 'other account', now() - interval '70 seconds', NULL)`,
      [accountA, clientA, accountB, clientB, ownerA],
    );
    // Fixture rows stand for messages written back then: events_since pages on logged_at.
    await admin.query(
      `UPDATE communications_log SET logged_at = created_at WHERE account_id = ANY($1::uuid[])`,
      [[accountA, accountB]],
    );

    process.env.DOVETAILS_OS_SERVICE_TOKEN = TOKEN;
    process.env.DOVETAILS_MCP_USER_EMAIL = emailA;
    delete process.env.INTERNAL_API_BASE;
    delete process.env.PORT;
    globalThis.fetch = loopbackFetch as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    process.env = savedEnv;
    await admin.query(
      `UPDATE price_book SET name = $2, default_price_cents = $3, notes = $4 WHERE id = $1`,
      [priceBookId, priceBookBefore.name, priceBookBefore.default_price_cents, priceBookBefore.notes],
    );
    for (const t of ["communications_log", "audit_log", "workflow_events", "attention_events", "property_notes", "status_history"]) {
      await admin.query(`DELETE FROM ${t} WHERE account_id IN ($1, $2)`, [accountA, accountB]);
    }
    await admin.query("DELETE FROM accounts WHERE id IN ($1, $2)", [accountA, accountB]);
    await admin.end();
    await getPool().end();
  });

  it("price_estimate equals ai-fsm's computeEstimate with this account's rules", async () => {
    const spec = {
      type: "general" as const,
      lineItems: [
        { id: "a", description: "Rehang door", quantity: 2, unit: "hour" as const, unitLaborCents: 11000, materialCents: 2500 },
        { id: "b", description: "Patch drywall", quantity: 1, unit: "flat" as const, unitLaborCents: 18000 },
      ],
      adjustments: [{ id: "t", type: "trip_fee" as const, label: "Trip", amountCents: 3500 }],
    };
    const r = await call("price_estimate", { spec });
    expect(r.isError).toBe(false);
    const { rows } = await admin.query("SELECT * FROM business_pricing_settings WHERE account_id = $1", [accountA]);
    const expected = computeEstimate({ engineVersion: ENGINE_VERSION, ...spec }, buildPricingRules(rowToPricingSettings(rows[0])));
    expect(r.body.total.cents).toBe(expected.summary.totalCents);
    expect(r.body.summary.deposit.cents).toBe(expected.summary.depositCents);
    expect(r.body.line_items).toHaveLength(expected.lineItems.length);
    expect(r.body.total.cents).toBeGreaterThan(0);
  });

  it("events_since with no cursor starts from now; from_start replays in (occurred_at, id) order", async () => {
    const fresh = await call("events_since", {});
    expect(fresh.isError).toBe(false);
    expect(fresh.body.events).toEqual([]);
    expect(fresh.body.cursor).toBeTruthy();
    expect((await call("events_since", { cursor: fresh.body.cursor })).body.events).toEqual([]);

    const first = await call("events_since", { from_start: true });
    expect(first.isError).toBe(false);
    expect(first.body.events.map((e: any) => e.kind)).toEqual([
      "estimate_responded", "text_in", "text_out", "walkthrough_closed", "other", "other",
    ]);
    expect(first.body.events[1]).toMatchObject({
      entity: { type: "client", id: clientA },
      summary: "Inbound sms: Can you look at my porch?",
    });
    expect(first.body.events[2]).toMatchObject({
      kind: "text_out",
      entity: { type: "client", id: clientA },
      summary: "Outbound sms: outbound reply",
    });
    expect(first.body.events[3].entity).toEqual({ type: "visit", id: walkVisit });
    // invoice.paid in both tables is one event; workflow-only invoice.paid is kept.
    expect(first.body.events[5].entity).toEqual({ type: "invoice", id: invoiceOnlyInWorkflow });
    expect(JSON.stringify(first.body)).not.toMatch(/other account|automated reminder|automated email|failed text/);

    const again = await call("events_since", { cursor: first.body.cursor });
    expect(again.body.events).toEqual([]);
    expect(again.body.cursor).toBe(first.body.cursor);

    const page1 = await call("events_since", { from_start: true, limit: 1 });
    const page2 = await call("events_since", { cursor: page1.body.cursor, limit: 2 });
    expect(page2.body.events.map((e: any) => e.kind)).toEqual(["text_in", "text_out"]);

    const bad = await call("events_since", { cursor: "garbage" });
    expect(bad.isError).toBe(true);
  });

  let estimateId: string;
  let version: string;
  let stale: string;

  it("create_draft_estimate creates a draft through POST /api/v1/estimates, audited as test-client", async () => {
    const r = await call("create_draft_estimate", {
      client_id: clientA,
      property_id: propA,
      line_items: [
        { description: "Porch repair labor", quantity: 3, unit_price_cents: 11000 },
        { description: "Lumber", quantity: 1, unit_price_cents: 4500, line_item_type: "materials" },
      ],
    });
    expect(r.isError).toBe(false);
    estimateId = r.body.estimate_id;
    version = r.body.updated_at;
    expect(version).toMatch(/^\d{4}-/);
    expect(r.body.total.cents).toBe(37500);
    const { rows } = await admin.query("SELECT status, total_cents FROM estimates WHERE id = $1", [estimateId]);
    expect(rows[0]).toEqual({ status: "draft", total_cents: 37500 });
    const audit = await auditRows("estimate", estimateId);
    expect(audit.map((a) => a.action)).toEqual(["insert"]);
    expectAttributed(audit);
  });

  it("a malformed create_draft_estimate returns the route's 400 message and creates nothing", async () => {
    const count = async () =>
      Number((await admin.query("SELECT count(*) FROM estimates WHERE account_id = $1", [accountA])).rows[0].count);
    const before = await count();
    const r = await call("create_draft_estimate", { client_id: "not-a-uuid" });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/^Invalid request body: client_id /);
    expect(await count()).toBe(before);
  });

  it("another account's customer is the route's not-found, not a write", async () => {
    const r = await call("create_draft_estimate", { client_id: clientB, line_items: [] });
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe("Customer not found");
  });

  it("update_estimate_lines replaces the lines through PATCH /api/v1/estimates/[id]", async () => {
    const missing = await call("update_estimate_lines", {
      estimate_id: estimateId,
      line_items: [{ description: "Porch repair labor", quantity: 4, unit_price_cents: 11000 }],
    });
    expect(missing.isError).toBe(true);

    const r = await call("update_estimate_lines", {
      estimate_id: estimateId,
      updated_at: version,
      line_items: [{ description: "Porch repair labor", quantity: 4, unit_price_cents: 11000 }],
    });
    expect(r.isError).toBe(false);
    stale = version;
    version = r.body.updated_at;
    const { rows } = await admin.query("SELECT total_cents FROM estimates WHERE id = $1", [estimateId]);
    expect(rows[0].total_cents).toBe(44000);
    const lines = await admin.query("SELECT quantity FROM estimate_line_items WHERE estimate_id = $1", [estimateId]);
    expect(lines.rows.map((l) => Number(l.quantity))).toEqual([4]);
    const updates = (await auditRows("estimate", estimateId)).filter((a) => a.action === "update");
    expect(updates).toHaveLength(1);
    expectAttributed(updates);
  });

  it("a stale updated_at comes back as a clear stale-edit error and changes nothing", async () => {
    const r = await call("update_estimate_lines", {
      estimate_id: estimateId,
      updated_at: stale,
      line_items: [{ description: "x", quantity: 1, unit_price_cents: 1 }],
    });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/changed since you opened it.*retry with the new updated_at/);
    const adj = await call("set_owner_adjustment", {
      estimate_id: estimateId, updated_at: stale, kind: "risk_adjustment", amount_cents: 1, reason: "late",
    });
    expect(adj.isError).toBe(true);
    expect(adj.body.error).toMatch(/changed since you opened it/);
    const { rows } = await admin.query("SELECT total_cents FROM estimates WHERE id = $1", [estimateId]);
    expect(rows[0].total_cents).toBe(44000);
  });

  it("set_owner_adjustment requires a reason and records it in the audit row", async () => {
    const missing = await call("set_owner_adjustment", { estimate_id: estimateId, updated_at: version, kind: "risk_adjustment", amount_cents: 5000 });
    expect(missing.isError).toBe(true);
    const blank = await call("set_owner_adjustment", {
      estimate_id: estimateId, updated_at: version, kind: "risk_adjustment", amount_cents: 5000, reason: "  ",
    });
    expect(blank.isError).toBe(true);
    expect((await admin.query("SELECT risk_adjustment_cents FROM estimates WHERE id = $1", [estimateId])).rows[0])
      .toEqual({ risk_adjustment_cents: 0 });

    const r = await call("set_owner_adjustment", {
      estimate_id: estimateId, updated_at: version, kind: "risk_adjustment", amount_cents: 5000, reason: "Rotten sill likely under the porch",
    });
    expect(r.isError).toBe(false);
    const { rows } = await admin.query(
      "SELECT risk_adjustment_cents, total_cents, pricing_review_status FROM estimates WHERE id = $1",
      [estimateId],
    );
    expect(rows[0]).toEqual({ risk_adjustment_cents: 5000, total_cents: 49000, pricing_review_status: "needs_review" });
    const updates = (await auditRows("estimate", estimateId)).filter((a) => a.action === "update");
    const last = updates[updates.length - 1];
    expect(last.new_value).toMatchObject({ risk_adjustment_cents: 5000, adjustment_reason: "Rotten sill likely under the porch" });
    expectAttributed([last]);
  });

  it("a taxed estimate keeps its tax, or the write is refused", async () => {
    const created = await call("create_draft_estimate", {
      client_id: clientA,
      tax_rate: 10,
      line_items: [{ description: "Taxable labor", quantity: 1, unit_price_cents: 10000 }],
    });
    const id = created.body.estimate_id;
    expect((await admin.query("SELECT tax_cents FROM estimates WHERE id = $1", [id])).rows[0].tax_cents).toBe(1000);
    const lines = [{ description: "Taxable labor", quantity: 2, unit_price_cents: 10000 }];

    const refused = await call("update_estimate_lines", { estimate_id: id, updated_at: created.body.updated_at, line_items: lines });
    expect(refused.isError).toBe(true);
    expect(refused.body.error).toMatch(/taxed; pass tax_rate/);
    const adj = await call("set_owner_adjustment", {
      estimate_id: id, updated_at: created.body.updated_at, kind: "travel_surcharge", amount_cents: 500, reason: "far",
    });
    expect(adj.isError).toBe(true);
    expect((await admin.query("SELECT tax_cents, total_cents FROM estimates WHERE id = $1", [id])).rows[0])
      .toEqual({ tax_cents: 1000, total_cents: 11000 });

    const kept = await call("update_estimate_lines", {
      estimate_id: id, updated_at: created.body.updated_at, line_items: lines, tax_rate: 10,
    });
    expect(kept.isError).toBe(false);
    expect((await admin.query("SELECT tax_cents, total_cents FROM estimates WHERE id = $1", [id])).rows[0])
      .toEqual({ tax_cents: 2000, total_cents: 22000 });
  });

  it("a write refuses a caller whose account is not the service owner's (fails closed)", async () => {
    const before = Number((await admin.query("SELECT count(*) FROM estimates WHERE account_id = $1", [accountB])).rows[0].count);
    await expect(
      createDraftEstimateTool.run(
        { userId: ownerB, accountId: accountB, role: "owner", traceId: randomUUID(), client: CLIENT },
        { client_id: clientB },
      ),
    ).rejects.toThrow(/account does not match/);
    const after = Number((await admin.query("SELECT count(*) FROM estimates WHERE account_id = $1", [accountB])).rows[0].count);
    expect(after).toBe(before);
  });

  it("book_visit books a sales_walkthrough through POST /api/v1/jobs/[id]/visits", async () => {
    const start = new Date(Date.now() + 2 * 86400_000);
    const r = await call("book_visit", {
      job_id: jobA,
      visit_type: "sales_walkthrough",
      scheduled_start: start.toISOString(),
      scheduled_end: new Date(start.getTime() + 3600_000).toISOString(),
    });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ visit_type: "sales_walkthrough", status: "scheduled", customer_notices_held: true });
    bookedVisit = r.body.visit_id;
    const { rows } = await admin.query("SELECT job_id, visit_type FROM visits WHERE id = $1", [r.body.visit_id]);
    expect(rows[0]).toEqual({ job_id: jobA, visit_type: "sales_walkthrough" });
    expectAttributed(await auditRows("visit", r.body.visit_id));
    expectAttributed(await auditRows("job", jobA));
  });

  it("book_visit passes the route's 422 overlap message through", async () => {
    const start = new Date(Date.now() + 2 * 86400_000);
    const r = await call("book_visit", {
      job_id: jobA,
      visit_type: "sales_walkthrough",
      scheduled_start: start.toISOString(),
      scheduled_end: new Date(start.getTime() + 3600_000).toISOString(),
    });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/overlaps an existing visit/);
  });

  it("only a signed-in owner releases the hold; app-booked visits are never held", async () => {
    const releaseReq = (headers: Record<string, string>) =>
      new NextRequest(`http://localhost/api/v1/visits/${bookedVisit}/release-notices`, { method: "POST", headers });
    // The raw DovetailsOS service token is not an /api/v1 login at all.
    const service = await RELEASE_NOTICES_POST(releaseReq({ authorization: `Bearer ${TOKEN}`, "x-mcp-client": CLIENT }));
    expect(service.status).toBe(401);
    // An MCP write tool's loopback session (it always names a client) is refused.
    const internal = await RELEASE_NOTICES_POST(
      releaseReq({ [INTERNAL_SECRET_HEADER]: internalApiSecret(), "x-mcp-client": CLIENT }),
    );
    expect(internal.status).toBe(403);
    expect((await admin.query("SELECT customer_notices_held FROM visits WHERE id = $1", [bookedVisit])).rows[0])
      .toEqual({ customer_notices_held: true });

    cookieSession.token = await createSession({ userId: ownerA, accountId: accountA, role: "owner" });
    try {
      const ok = await RELEASE_NOTICES_POST(releaseReq({}));
      expect(ok.status).toBe(200);
      const { rows } = await admin.query(
        "SELECT customer_notices_held, notices_confirmed_at IS NOT NULL AS confirmed FROM visits WHERE id = $1",
        [bookedVisit],
      );
      expect(rows[0]).toEqual({ customer_notices_held: false, confirmed: true });
      expect((await RELEASE_NOTICES_POST(releaseReq({}))).status).toBe(404);

      const start = new Date(Date.now() + 5 * 86400_000);
      const appBooked = await VISITS_POST(
        new NextRequest(`http://localhost/api/v1/jobs/${jobA}/visits`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            visit_type: "sales_walkthrough",
            scheduled_start: start.toISOString(),
            scheduled_end: new Date(start.getTime() + 3600_000).toISOString(),
          }),
        }),
      );
      expect(appBooked.status).toBe(201);
      expect((await appBooked.json()).data.customer_notices_held).toBe(false);
    } finally {
      cookieSession.token = undefined;
    }
  });

  it("the raw service token is 401 on /api/v1 write routes and creates nothing", async () => {
    const count = async () =>
      Number((await admin.query("SELECT count(*) FROM estimates WHERE account_id = $1", [accountA])).rows[0].count);
    const before = await count();
    for (const headers of [
      { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      { authorization: `Bearer ${TOKEN}`, "x-mcp-client": "dovetails-os", "content-type": "application/json" },
    ]) {
      const res = await ESTIMATES_POST(
        new NextRequest("http://localhost/api/v1/estimates", { method: "POST", headers, body: JSON.stringify({ client_id: clientA }) }),
      );
      expect(res.status).toBe(401);
    }
    expect(await count()).toBe(before);
  });

  it("the bulk visits route holds customer notices for an MCP caller session", async () => {
    const start = new Date(Date.now() + 9 * 86400_000);
    const day = (offset: number) => ({
      scheduled_start: new Date(start.getTime() + offset * 86400_000).toISOString(),
      scheduled_end: new Date(start.getTime() + offset * 86400_000 + 3600_000).toISOString(),
    });
    const res = await BULK_VISITS_POST(
      new NextRequest(`http://localhost/api/v1/jobs/${jobA}/visits/bulk`, {
        method: "POST",
        headers: { [INTERNAL_SECRET_HEADER]: internalApiSecret(), "x-mcp-client": CLIENT, "content-type": "application/json" },
        body: JSON.stringify({ visit_type: "sales_walkthrough", days: [day(0), day(1)] }),
      }),
    );
    expect(res.status).toBe(201);
    const ids = ((await res.json()).data.visits as Array<{ id: string }>).map((v) => v.id);
    expect(ids).toHaveLength(2);
    const { rows } = await admin.query("SELECT customer_notices_held FROM visits WHERE id = ANY($1::uuid[])", [ids]);
    expect(rows).toEqual([{ customer_notices_held: true }, { customer_notices_held: true }]);
  });

  it("an internal route failure comes back as an isError marked code INTERNAL", async () => {
    loopbackFault.status = 500;
    const r = await call("create_draft_estimate", { client_id: clientA });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ code: "INTERNAL", error: expect.stringMatching(/^Internal error \(traceId /) });
    expect(JSON.stringify(r.body)).not.toMatch(/database is down/);
  });

  it("update_pricing_setting returns awaiting_approval and the setting is unchanged", async () => {
    const before = (await admin.query(
      "SELECT minimum_service_fee_cents, to_json(updated_at) #>> '{}' AS updated_at FROM business_pricing_settings WHERE account_id = $1",
      [accountA],
    )).rows[0];
    const r = await call("update_pricing_setting", { minimum_service_fee_cents: 17500 });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      approval_id: expect.stringMatching(UUID),
      status: "awaiting_approval",
      summary: "Change minimum service fee",
      expires_at: expect.any(String),
    });
    const after = (await admin.query(
      "SELECT minimum_service_fee_cents, to_json(updated_at) #>> '{}' AS updated_at FROM business_pricing_settings WHERE account_id = $1",
      [accountA],
    )).rows[0];
    expect(after).toEqual(before);
    const { rows } = await admin.query(
      "SELECT tool_name, risk, entity_type, summary_body, revision, requested_by_client FROM approval_requests WHERE id = $1",
      [r.body.approval_id],
    );
    expect(rows[0]).toEqual({
      tool_name: "update_pricing_setting",
      risk: "pricing",
      entity_type: "pricing_settings",
      summary_body: `minimum service fee $${(before.minimum_service_fee_cents / 100).toFixed(2)} → $175.00`,
      revision: before.updated_at,
      requested_by_client: CLIENT,
    });
    // The owner got the push, with the code.
    expect(codeFor(r.body.approval_id)).toMatch(/^\d{6}$/);
  });

  it("a pricing request lists every changed field; bad or no-op input files nothing", async () => {
    const r = await call("update_pricing_setting", {
      labor_billing_cents_per_hour: 12000, margin_floor_pct: 0.35, labor_cost_cents_per_hour: 4000,
    });
    expect(r.isError).toBe(false);
    expect(r.body.summary).toBe("Change pricing settings");
    const { rows } = await admin.query("SELECT summary_body FROM approval_requests WHERE id = $1", [r.body.approval_id]);
    // labor cost is unchanged (4000), so it is not listed.
    expect(rows[0].summary_body).toMatch(/^labor billing \$110\.00\/h → \$120\.00\/h · margin floor 30% → 35%$/);

    const count = async () =>
      Number((await admin.query("SELECT count(*) FROM approval_requests WHERE account_id = $1", [accountA])).rows[0].count);
    const n = await count();
    const bad = await call("update_pricing_setting", { labor_billing_cents_per_hour: 1000 });
    expect(bad.isError).toBe(true);
    expect(bad.body.error).toMatch(/Billing rate must be at least the cost/);
    const same = await call("update_pricing_setting", { labor_cost_cents_per_hour: 4000 });
    expect(same.isError).toBe(true);
    expect(same.body.error).toBe("No change: those are already the current values");
    expect(await count()).toBe(n);
  });

  it("approve_request with the wrong code → isError \"Wrong code\"", async () => {
    const r = await call("update_pricing_setting", { minimum_service_fee_cents: 18000 });
    const code = codeFor(r.body.approval_id);
    const wrong = code === "000000" ? "111111" : "000000";
    const out = await call("approve_request", { approval_id: r.body.approval_id, code: wrong });
    expect(out.isError).toBe(true);
    expect(out.body.error).toBe("Wrong code");
    const { rows } = await admin.query(
      "SELECT minimum_service_fee_cents FROM business_pricing_settings WHERE account_id = $1",
      [accountA],
    );
    expect(rows[0].minimum_service_fee_cents).not.toBe(18000);
    const status = await call("get_approval_status", { approval_id: r.body.approval_id });
    expect(status.body.approval.status).toBe("pending");
  });

  it("approve_request with the code applies it", async () => {
    const r = await call("update_pricing_setting", { minimum_service_fee_cents: 17500 });
    const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
    expect(out.isError).toBe(false);
    expect(out.body.approval).toMatchObject({ id: r.body.approval_id, status: "approved", decided_via: "chat_code" });
    expect(out.body.approval.result.settings.minimum_service_fee_cents).toBe(17500);
    expect(JSON.stringify(out.body)).not.toMatch(/code_hash|"input"/);
    const { rows } = await admin.query(
      "SELECT minimum_service_fee_cents FROM business_pricing_settings WHERE account_id = $1",
      [accountA],
    );
    expect(rows[0].minimum_service_fee_cents).toBe(17500);
    expectAttributed(await auditRows("account", accountA));

    const again = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
    expect(again.isError).toBe(true);
    expect(again.body.error).toBe("This request is already approved");

    const status = await call("get_approval_status", { approval_id: r.body.approval_id });
    expect(status.body.approval).toMatchObject({ id: r.body.approval_id, status: "approved", tool_name: "update_pricing_setting" });
    expect(JSON.stringify(status.body)).not.toMatch(/code_hash|"input"/);
    const approved = await call("list_approval_requests", { status: "approved" });
    expect(approved.body.approvals.map((a: { id: string }) => a.id)).toContain(r.body.approval_id);
    const pending = await call("list_approval_requests", {});
    expect(pending.body.approvals.every((a: { status: string }) => a.status === "pending")).toBe(true);
    expect(pending.body.approvals.map((a: { id: string }) => a.id)).not.toContain(r.body.approval_id);
  });

  it("deny_request denies a waiting request and nothing changes", async () => {
    const r = await call("update_pricing_setting", { minimum_service_fee_cents: 19900 });
    const out = await call("deny_request", { approval_id: r.body.approval_id });
    expect(out.isError).toBe(false);
    expect(out.body.approval).toMatchObject({ id: r.body.approval_id, status: "denied", decided_via: "chat_code" });
    const { rows } = await admin.query(
      "SELECT minimum_service_fee_cents FROM business_pricing_settings WHERE account_id = $1",
      [accountA],
    );
    expect(rows[0].minimum_service_fee_cents).toBe(17500);
    const late = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
    expect(late.body.error).toBe("This request is already denied");
  });

  it("dovetails-os listing has no approve_request", async () => {
    const dos = await listToolNames("dovetails-os");
    expect(dos).toHaveLength(27);
    for (const name of ["approve_request", "deny_request", "list_approval_requests", "get_approval_status"]) {
      expect(dos).not.toContain(name);
    }
    expect(dos).toContain("update_pricing_setting");
    const other = await listToolNames(CLIENT);
    expect(other).toEqual(expect.arrayContaining(["approve_request", "deny_request", "list_approval_requests", "get_approval_status"]));
  });

  it("PATCH /api/v1/price-book/[id] is owner-only (the book is shared across accounts)", async () => {
    const adminUser = randomUUID();
    await admin.query(
      `INSERT INTO users (id, account_id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, 'Write admin', 'x', 'admin')`,
      [adminUser, accountA, `write-admin-${randomUUID()}@test.invalid`],
    );
    cookieSession.token = await createSession({ userId: adminUser, accountId: accountA, role: "admin" });
    try {
      const res = await PRICE_BOOK_PATCH(
        new NextRequest(`http://localhost/api/v1/price-book/${priceBookId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "admin edit" }),
        }),
      );
      expect(res.status).toBe(403);
    } finally {
      cookieSession.token = undefined;
    }
    const { rows } = await admin.query("SELECT name FROM price_book WHERE id = $1", [priceBookId]);
    expect(rows[0].name).not.toBe("admin edit");
  });

  it("update_price_book_item files an approval request; approving it edits the service via PATCH /api/v1/price-book/[id]", async () => {
    const min = Number(priceBookBefore.price_min_cents);
    const r = await call("update_price_book_item", { id: priceBookId, name: "Accent wall painting (IT)", default_price_cents: min });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ status: "awaiting_approval", summary: `Change price-book item ${priceBookBefore.code}` });
    const filed = await admin.query(
      "SELECT entity_type, entity_id, summary_body, revision FROM approval_requests WHERE id = $1",
      [r.body.approval_id],
    );
    expect(filed.rows[0]).toMatchObject({ entity_type: "price_book", entity_id: priceBookId });
    expect(filed.rows[0].summary_body).toContain(`name "${priceBookBefore.name}" → "Accent wall painting (IT)"`);
    expect(filed.rows[0].revision).toEqual(expect.any(String));
    let { rows } = await admin.query("SELECT name FROM price_book WHERE id = $1", [priceBookId]);
    expect(rows[0].name).toBe(priceBookBefore.name);

    const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
    expect(out.isError).toBe(false);
    ({ rows } = await admin.query("SELECT name, default_price_cents FROM price_book WHERE id = $1", [priceBookId]));
    expect(rows[0]).toEqual({ name: "Accent wall painting (IT)", default_price_cents: min });
    const audit = await auditRows("price_book", priceBookId);
    expect(audit[0].new_value).toEqual({ name: "Accent wall painting (IT)", default_price_cents: min });
    expectAttributed(audit);

    // Bad input is refused before anything is filed.
    const bad = await call("update_price_book_item", { id: priceBookId, price_min_cents: 100, price_max_cents: 50 });
    expect(bad.isError).toBe(true);
    expect(bad.body.error).toBe("Maximum price cannot be below the minimum price");
    const outside = await call("update_price_book_item", { id: priceBookId, default_price_cents: min + 1, price_max_cents: min });
    expect(outside.body.error).toBe("Default price must be within the minimum and maximum price");
    const hours = await call("update_price_book_item", {
      id: priceBookId, labor_hours_low: 1, labor_hours_high: 2, labor_hours_typical: 3,
    });
    expect(hours.body.error).toBe("Typical labor hours must be within low and high");
    const same = await call("update_price_book_item", { id: priceBookId, name: "Accent wall painting (IT)" });
    expect(same.body.error).toBe("No change: those are already the current values");
  });

  it("a price-book request whose service changed since is refused at approval", async () => {
    const r = await call("update_price_book_item", { id: priceBookId, notes: `IT stale check ${randomUUID()}` });
    await admin.query("UPDATE price_book SET updated_at = now() + interval '1 second' WHERE id = $1", [priceBookId]);
    const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
    expect(out.isError).toBe(true);
    expect(out.body.error).toBe("It changed since the request; ask again");
  });

  it("add_note adds an office note through POST /api/v1/properties/[id]/notes, now audited", async () => {
    const r = await call("add_note", { property_id: propA, body: "Dog in the yard; use the side gate." });
    expect(r.isError).toBe(false);
    const { rows } = await admin.query("SELECT body, source, created_by FROM property_notes WHERE id = $1", [r.body.note_id]);
    expect(rows[0]).toEqual({ body: "Dog in the yard; use the side gate.", source: "office", created_by: ownerA });
    expectAttributed(await auditRows("property_note", r.body.note_id));
  });

  it("create_commitment then list_commitments shows it open; resolved ones are excluded by default", async () => {
    const created = await call("create_commitment", { title: "Call Sarah back", due_at: "2026-12-11T14:00:00Z", entity_type: "client", entity_id: clientA });
    expect(created.isError).toBe(false);
    const id = created.body.commitment_id;
    expect(id).toMatch(UUID);
    expectAttributed(await auditRows("action_item", id));

    const listed = await call("list_commitments", {});
    expect(listed.isError).toBe(false);
    const mine = listed.body.commitments.find((c: any) => c.id === id);
    expect(mine).toMatchObject({ title: "Call Sarah back", entity_type: "client", entity_id: clientA, resolved_at: null });

    const before = await call("list_commitments", { due_before: "2026-12-01T00:00:00Z" });
    expect(before.body.commitments.find((c: any) => c.id === id)).toBeUndefined();

    await admin.query("UPDATE action_items SET resolved_at = now() WHERE id = $1", [id]);
    const after = await call("list_commitments", {});
    expect(after.body.commitments.find((c: any) => c.id === id)).toBeUndefined();
    const all = await call("list_commitments", { open: false });
    expect(all.body.commitments.find((c: any) => c.id === id)?.resolved_at).toBeTruthy();
  });

  it("create_client makes a realtor, and the same phone again returns that customer", async () => {
    const phone = `603555${String(Date.now()).slice(-4)}`;
    const made = await call("create_client", {
      name: "Rita Realtor", client_type: "realtor", company_name: "Keller Test", phone, other_phones: ["978-555-0199"],
    });
    expect(made.isError).toBe(false);
    expect(made.body).toMatchObject({ client_type: "realtor", already_existed: false });
    const { rows } = await admin.query(
      "SELECT relationship_type, company_name, notes, account_id FROM clients WHERE id = $1", [made.body.client_id],
    );
    expect(rows[0]).toEqual({ relationship_type: "realtor", company_name: "Keller Test", notes: "Other phones: 978-555-0199", account_id: accountA });
    expectAttributed(await auditRows("client", made.body.client_id));

    const again = await call("create_client", { name: "Rita R.", phone: `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` });
    expect(again.body).toMatchObject({ client_id: made.body.client_id, already_existed: true });
  });

  it("update_client sets email and company, appends notes, and is audited", async () => {
    const made = await call("create_client", { name: "Ula Update", client_type: "realtor", notes: "First line" });
    const id = made.body.client_id;
    const r = await call("update_client", {
      client_id: id, email: `ula-${randomUUID()}@example.test`, company_name: "Modern Group", add_to_notes: "License 079469",
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.changed.map((c: any) => c.field)).toEqual(["company_name", "email", "notes"]);
    const { rows } = await admin.query("SELECT company_name, notes, relationship_type FROM clients WHERE id = $1", [id]);
    expect(rows[0]).toEqual({ company_name: "Modern Group", notes: "First line\nLicense 079469", relationship_type: "realtor" });
    expectAttributed(await auditRows("client", id));
    const same = await call("update_client", { client_id: id, company_name: "Modern Group" });
    expect(same.body.changed).toEqual([]);
  });

  it("update_client: two note additions at once both land, and notes stop at 5000 characters", async () => {
    const made = await call("create_client", { name: "Nina Notes", notes: "Start" });
    const id = made.body.client_id;
    const [a, b] = await Promise.all([
      call("update_client", { client_id: id, add_to_notes: "Line A" }),
      call("update_client", { client_id: id, add_to_notes: "Line B" }),
    ]);
    expect(a.isError || b.isError).toBe(false);
    const { rows } = await admin.query("SELECT notes FROM clients WHERE id = $1", [id]);
    expect(rows[0].notes.split("\n").sort()).toEqual(["Line A", "Line B", "Start"]);

    await admin.query("UPDATE clients SET notes = $2 WHERE id = $1", [id, "x".repeat(4995)]);
    const tooLong = await call("update_client", { client_id: id, add_to_notes: "one more line" });
    expect(tooLong.isError).toBe(true);
    const { rows: after } = await admin.query("SELECT length(notes) AS n FROM clients WHERE id = $1", [id]);
    expect(after[0].n).toBe(4995);
  });

  it("create_property adds a realtor's listing with the seller as owner, once per address; the invoice can then be sponsored", async () => {
    const realtor = await call("create_client", { name: "Kara Listing", client_type: "realtor", email: `kara-${randomUUID()}@example.test` });
    const rid = realtor.body.client_id;
    const made = await call("create_property", {
      client_id: rid, client_role: "realtor", address: "30 Kendall Pond Rd #52", city: "Derry", state: "NH", owner_name: "Sam Seller",
    });
    expect(made.isError).toBe(false);
    const pid = made.body.property_id;
    expectAttributed(await auditRows("property", pid));
    const { rows: contacts } = await admin.query(
      "SELECT role, client_id, external_name FROM property_contacts WHERE property_id = $1 ORDER BY role", [pid],
    );
    expect(contacts).toEqual([
      { role: "owner", client_id: null, external_name: "Sam Seller" },
      { role: "realtor", client_id: rid, external_name: null },
    ]);

    const again = await call("create_property", { client_id: rid, client_role: "realtor", address: "30 kendall pond rd. 52" });
    expect(again.body).toMatchObject({ property_id: pid, already_existed: true });


    const inv = await call("create_invoice", {
      client_id: rid, line_items: [{ description: "Pipe insulation", quantity: 1, unit_price_cents: 18500 }],
    });
    expect(inv.isError, JSON.stringify(inv.body)).toBe(false);
    const invoiceId = inv.body.invoice.id;
    const sponsored = await call("update_invoice", {
      invoice_id: invoiceId, property_id: pid, billing_context: "realtor_sponsored", sponsored_purpose: "pre_listing",
    });
    expect(sponsored.isError, JSON.stringify(sponsored.body)).toBe(false);
    const { rows: invRows } = await admin.query("SELECT billing_context, property_id FROM invoices WHERE id = $1", [invoiceId]);
    expect(invRows[0]).toEqual({ billing_context: "realtor_sponsored", property_id: pid });
  });

  // === Job and property cleanup (TASK-269, phase 3a) ===
  describe("job and property cleanup", () => {
    const k: Record<string, string> = {};
    const newJob = (title: string, status = "draft") =>
      one(
        "INSERT INTO jobs (account_id, client_id, property_id, title, status, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        [accountA, k.karen, null, title, status, ownerA],
      );

    // These tests file several approvals; keep the suite under the per-hour
    // cap (MAX_REQUESTS_PER_HOUR) by moving earlier requests out of the window.
    const clearHourWindow = () =>
      admin.query("UPDATE approval_requests SET created_at = created_at - interval '2 hours' WHERE account_id = $1", [accountA]);
    afterAll(clearHourWindow);

    beforeAll(async () => {
      await clearHourWindow();
      k.karen = await one("INSERT INTO clients (account_id, name, relationship_type) VALUES ($1, 'Kara Cleanup', 'realtor') RETURNING id", [accountA]);
      k.bob = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Bob Other') RETURNING id", [accountA]);
      k.prop = await one("INSERT INTO properties (account_id, client_id, address) VALUES ($1, $2, '30 Kendall Pond Rd #52') RETURNING id", [accountA, k.karen]);
    });

    it("every table with a job_id column is moved by merge", async () => {
      const { rows } = await admin.query<{ table_name: string }>(
        "SELECT DISTINCT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'job_id' AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE')",
      );
      expect(rows.map((r) => r.table_name).sort()).toEqual([...MOVED_BY_JOB_ID, ...MOVED_WITH_RULES].sort());
      expect(MOVED_BY_ENTITY).toContain("action_items");
    });

    it("create_job, update_job (title and property), list_jobs and change_job_status, all audited", async () => {
      const made = await call("create_job", { client_id: k.karen, title: "SMS Inquiry" });
      expect(made.isError, JSON.stringify(made.body)).toBe(false);
      const id = made.body.job_id;
      const upd = await call("update_job", { job_id: id, title: "Gutter clean", property_id: k.prop });
      expect(upd.body.changed.map((c: any) => c.field)).toContain("title");
      expect((await admin.query("SELECT property_id FROM jobs WHERE id = $1", [id])).rows[0].property_id).toBe(k.prop);
      const listed = await call("list_jobs", { client_id: k.karen });
      expect(listed.body.jobs.find((j: any) => j.id === id)).toMatchObject({ title: "Gutter clean", address: "30 Kendall Pond Rd #52", status: "draft" });
      const moved = await call("change_job_status", { job_id: id, status: "scheduled" });
      expect(moved.isError, JSON.stringify(moved.body)).toBe(false);
      expect(moved.body.status).toBe("scheduled");
      expectAttributed(await auditRows("job", id));
    });

    it("archive_job archives a draft after a code approval, refuses one with a booked visit, and restores to draft", async () => {
      const draft = await newJob("Insulate exposed pipes");
      const r = await call("archive_job", { job_id: draft, reason: "duplicate" });
      expect(r.body).toMatchObject({ status: "awaiting_approval", summary: "Archive job: Insulate exposed pipes" });
      expect((await admin.query("SELECT status FROM jobs WHERE id = $1", [draft])).rows[0].status).toBe("draft");
      const ok = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(ok.isError, JSON.stringify(ok.body)).toBe(false);
      expect((await admin.query("SELECT status FROM jobs WHERE id = $1", [draft])).rows[0].status).toBe("cancelled");
      expect(((await call("list_jobs", { client_id: k.karen })).body.jobs as any[]).some((j) => j.id === draft)).toBe(false);
      expect((await call("change_job_status", { job_id: draft, status: "draft" })).body.status).toBe("draft");

      const booked = await newJob("Booked", "scheduled");
      await admin.query(
        "INSERT INTO visits (account_id, job_id, visit_type, status, scheduled_start, scheduled_end) VALUES ($1, $2, 'sales_walkthrough', 'scheduled', now() + interval '2 days', now() + interval '2 days 2 hours')",
        [accountA, booked],
      );
      const refused = await call("archive_job", { job_id: booked, reason: "test" });
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toMatch(/still has a visit booked/);
    });

    it("merge_jobs moves texts, visits, receipts, commitments and invoices to the kept job and archives the duplicates", async () => {
      const keep = await newJob("Insulate exposed pipes", "quoted");
      const dupA = await newJob("Insulate exposed pipes");
      const dupB = await newJob("SMS Inquiry");
      await admin.query(
        "INSERT INTO communications_log (account_id, job_id, client_id, channel, direction, outcome) VALUES ($1, $2, $3, 'sms', 'inbound', 'received'), ($1, $4, $3, 'sms', 'inbound', 'received')",
        [accountA, dupA, k.karen, dupB],
      );
      await admin.query(
        "INSERT INTO visits (account_id, job_id, visit_type, status, scheduled_start, scheduled_end) VALUES ($1, $2, 'sales_walkthrough', 'scheduled', now() + interval '3 days', now() + interval '3 days 1 hour')",
        [accountA, dupA],
      );
      const exp = await one(
        "INSERT INTO expenses (account_id, job_id, vendor_name, category, amount_cents, expense_date, created_by) VALUES ($1, $2, 'Home Depot', 'materials', 2599, '2026-12-08', $3) RETURNING id",
        [accountA, dupB, ownerA],
      );
      const act = await one(
        "INSERT INTO action_items (account_id, entity_type, entity_id, action_type, title) VALUES ($1, 'job', $2, 'commitment', 'Call Kara back') RETURNING id",
        [accountA, dupB],
      );

      const r = await call("merge_jobs", { keep_job_id: keep, duplicate_job_ids: [dupA, dupB] });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
      expect(r.body).toMatchObject({ status: "awaiting_approval", summary: "Merge 2 jobs into Insulate exposed pipes" });
      const filed = (await admin.query("SELECT summary_body, risk FROM approval_requests WHERE id = $1", [r.body.approval_id])).rows[0];
      expect(filed).toEqual({
        risk: "delete",
        summary_body: "Kara Cleanup: Insulate exposed pipes, SMS Inquiry → moves 1 visit, 2 texts, 1 expense; duplicates archived",
      });

      const ok = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(ok.isError, JSON.stringify(ok.body)).toBe(false);
      const where = async (sql: string, id: string) => (await admin.query(sql, [id])).rows[0];
      expect(Number((await admin.query("SELECT count(*) FROM communications_log WHERE job_id = $1", [keep])).rows[0].count)).toBe(2);
      expect(Number((await admin.query("SELECT count(*) FROM visits WHERE job_id = $1", [keep])).rows[0].count)).toBe(1);
      expect((await where("SELECT job_id FROM expenses WHERE id = $1", exp)).job_id).toBe(keep);
      expect((await where("SELECT entity_id FROM action_items WHERE id = $1", act)).entity_id).toBe(keep);
      const st = (await admin.query("SELECT id, status FROM jobs WHERE id = ANY($1::uuid[])", [[keep, dupA, dupB]])).rows;
      expect(Object.fromEntries(st.map((x: any) => [x.id, x.status]))).toEqual({ [keep]: "quoted", [dupA]: "cancelled", [dupB]: "cancelled" });
      const audits = await auditRows("job", dupA);
      expect(audits.at(-1)?.new_value).toMatchObject({ status: "cancelled", merged_into: keep });
      expectAttributed(audits.slice(-1));
    });

    it("merge_jobs refuses another customer's job, and two open invoices on the merged job", async () => {
      const keep = await newJob("Deck repair");
      const other = await one(
        "INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'Bob job', $3) RETURNING id",
        [accountA, k.bob, ownerA],
      );
      const cross = await call("merge_jobs", { keep_job_id: keep, duplicate_job_ids: [other] });
      expect(cross.isError).toBe(true);
      expect(cross.body.error).toMatch(/different customer/);

      const dup = await newJob("Deck repair");
      for (const [job, n] of [[keep, "INV-T269A"], [dup, "INV-T269B"]]) {
        await admin.query(
          "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status) VALUES ($1, $2, $3, $4, $5, 'standard', 'draft')",
          [accountA, k.karen, job, n, ownerA],
        );
      }
      const out = await call("merge_jobs", { keep_job_id: keep, duplicate_job_ids: [dup] });
      expect(out.isError, JSON.stringify(out.body)).toBe(true);
      expect(out.body.error).toMatch(/2 open invoices \(INV-T269A, INV-T269B\)/);
      expect((await admin.query("SELECT status FROM jobs WHERE id = $1", [dup])).rows[0].status).toBe("draft");
    });

    it("merge_jobs moves one link when two duplicates link the same document or item", async () => {
      const keep = await newJob("Shed");
      const dupA = await newJob("Shed");
      const dupB = await newJob("Shed");
      for (const d of [dupA, dupB]) {
        await admin.query(
          "INSERT INTO document_links (account_id, entity_type, entity_id, paperless_doc_id, created_by) VALUES ($1, 'job', $2, 4242, $3)",
          [accountA, d, ownerA],
        );
        await admin.query(
          "INSERT INTO asset_links (account_id, entity_type, entity_id, homebox_item_id, created_by) VALUES ($1, 'job', $2, 'hb-ladder', $3)",
          [accountA, d, ownerA],
        );
      }
      const r = await call("merge_jobs", { keep_job_id: keep, duplicate_job_ids: [dupA, dupB] });
      const ok = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(ok.isError, JSON.stringify(ok.body)).toBe(false);
      expect(ok.body.approval?.status ?? ok.body.status, JSON.stringify(ok.body)).toBe("approved");
      for (const t of ["document_links", "asset_links"]) {
        const n = Number((await admin.query(`SELECT count(*) FROM ${t} WHERE entity_type = 'job' AND entity_id = $1`, [keep])).rows[0].count);
        expect(n, t).toBe(1);
      }
    });

    it("a merge whose jobs changed after the request is refused at approval", async () => {
      const keep = await newJob("Fence");
      const dup = await newJob("Fence");
      const r = await call("merge_jobs", { keep_job_id: keep, duplicate_job_ids: [dup] });
      await admin.query(
        "INSERT INTO visits (account_id, job_id, visit_type, status, scheduled_start, scheduled_end) VALUES ($1, $2, 'sales_walkthrough', 'scheduled', now() + interval '5 days', now() + interval '5 days 1 hour')",
        [accountA, dup],
      );
      const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(out.isError).toBe(true);
      expect(out.body.error).toBe("It changed since the request; ask again");
      expect((await admin.query("SELECT status FROM jobs WHERE id = $1", [dup])).rows[0].status).toBe("draft");
    });

    it("update_property fills the town, manage_property_contact adds and removes the seller, list_property_notes reads notes", async () => {
      const upd = await call("update_property", { property_id: k.prop, city: "Derry", state: "NH" });
      expect(upd.body.changed).toEqual([
        { field: "city", from: null, to: "Derry" },
        { field: "state", from: null, to: "NH" },
      ]);
      expectAttributed(await auditRows("property", k.prop));
      const add = await call("manage_property_contact", { property_id: k.prop, action: "add", role: "owner", external_name: "Sam Seller" });
      expect(add.isError, JSON.stringify(add.body)).toBe(false);
      const rem = await call("manage_property_contact", { property_id: k.prop, action: "remove", role: "owner" });
      expect(rem.body).toMatchObject({ removed: true, contact_id: add.body.contact_id });
      await call("add_note", { property_id: k.prop, body: "Lockbox code is with Kara." });
      const notes = await call("list_property_notes", { property_id: k.prop });
      expect(notes.body.notes[0]).toMatchObject({ body: "Lockbox code is with Kara.", source: "office" });
    });
  });

  // === Invoice and payment tools (TASK-267, task 11) ===
  // Invoice ids by role, filled as the tests below create them.
  const inv: Record<string, string> = {};
  const fx: Record<string, string> = {};

  describe("invoice and payment tools", () => {
    beforeAll(async () => {
      fx.sarah = await one(
        "INSERT INTO clients (account_id, name, email) VALUES ($1, 'Sarah Lee', 'sarah@example.test') RETURNING id",
        [accountA],
      );
      fx.nobody = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Nora None') RETURNING id", [accountA]);
      fx.prop = await one(
        "INSERT INTO properties (account_id, client_id, address) VALUES ($1, $2, '12 Elm St') RETURNING id",
        [accountA, fx.sarah],
      );
      fx.jobWork = await one(
        "INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'Deck', $4) RETURNING id",
        [accountA, fx.sarah, fx.prop, ownerA],
      );
      await admin.query(
        `INSERT INTO activity_entries (account_id, activity_type, category, started_at, ended_at, entity_type, entity_id, labor_bucket)
         VALUES ($1, 'job_work', 'revenue', '2026-11-02T13:00:00Z', '2026-11-02T16:00:00Z', 'job', $2, 'billable')`,
        [accountA, fx.jobWork],
      );
      fx.expenseOnJob = await one(
        `INSERT INTO expenses (account_id, job_id, vendor_name, category, amount_cents, expense_date, created_by, billable)
         VALUES ($1, $2, 'Home Depot', 'materials', 4500, '2026-11-01', $3, true) RETURNING id`,
        [accountA, fx.jobWork, ownerA],
      );
      fx.expenseLoose = await one(
        `INSERT INTO expenses (account_id, vendor_name, category, amount_cents, expense_date, created_by, billable)
         VALUES ($1, 'Lowes', 'materials', 2500, '2026-11-03', $2, true) RETURNING id`,
        [accountA, ownerA],
      );
      fx.jobEst = await one(
        "INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'Kitchen', $4) RETURNING id",
        [accountA, fx.sarah, fx.prop, ownerA],
      );
      await admin.query(
        `INSERT INTO estimates (account_id, client_id, job_id, status, total_cents, subtotal_cents, created_by)
         VALUES ($1, $2, $3, 'approved', 300000, 300000, $4)`,
        [accountA, fx.sarah, fx.jobEst, ownerA],
      );
    });

    const line = (description: string, unit_price_cents: number, quantity = 1) => ({ description, quantity, unit_price_cents });
    const invoiceRow = async (id: string) =>
      (await admin.query("SELECT status, total_cents, notes, paid_cents FROM invoices WHERE id = $1", [id])).rows[0];
    // Stands in for an approved send: only send_invoice takes a draft out of draft.
    const markSent = (id: string) =>
      admin.query("UPDATE invoices SET status = 'sent', sent_at = now(), updated_at = now() WHERE id = $1", [id]);
    const approvalCount = async () =>
      Number((await admin.query("SELECT count(*) FROM approval_requests WHERE account_id = $1", [accountA])).rows[0].count);

    it("create_invoice creates a draft through POST /api/v1/invoices; list_invoices finds it", async () => {
      const r = await call("create_invoice", {
        client_id: fx.sarah, line_items: [line("Repair fence", 25000), line("Haul away", 5000, 2)],
      });
      expect(r.isError).toBe(false);
      expect(r.body.invoice).toMatchObject({
        id: expect.stringMatching(UUID), status: "draft", client_name: "Sarah Lee",
        total: { cents: 35000, formatted: "$350.00" }, updated_at: expect.any(String),
      });
      expect(r.body.invoice.invoice_number).toBeTruthy();
      expect(r.body.invoice.line_items).toHaveLength(2);
      inv.manual = r.body.invoice.id;
      expectAttributed(await auditRows("invoice", inv.manual));

      const listed = await call("list_invoices", { client_id: fx.sarah, status: "draft" });
      expect(listed.isError).toBe(false);
      expect(listed.body.invoices.map((i: { id: string }) => i.id)).toContain(inv.manual);
      expect(listed.body.invoices.every((i: { status: string }) => i.status === "draft")).toBe(true);
      expect((await call("list_invoices", { client_id: fx.sarah, status: "paid" })).body.invoices).toEqual([]);
    });

    it("update_invoice edits a draft through PATCH /api/v1/invoices/[id]", async () => {
      const r = await call("update_invoice", { invoice_id: inv.manual, notes: "Thanks for your business" });
      expect(r.isError).toBe(false);
      expect(r.body.invoice).toMatchObject({ id: inv.manual, status: "draft" });
      expect((await invoiceRow(inv.manual)).notes).toBe("Thanks for your business");
    });

    it("update_invoice links a paid invoice to its job (money untouched); the job then owes nothing even with a void invoice on it", async () => {
      const norm = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Norm Boyd') RETURNING id", [accountA]);
      const job = await one("INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'Kitchen faucet', $3) RETURNING id", [accountA, norm, ownerA]);
      await one(
        "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status, total_cents) VALUES ($1, $2, $3, $4, $5, 'standard', 'void', 19037) RETURNING id",
        [accountA, norm, job, `INV-V-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const paid = await one(
        "INSERT INTO invoices (account_id, client_id, invoice_number, created_by, invoice_kind, status, total_cents, paid_cents, sent_at, paid_at) VALUES ($1, $2, $3, $4, 'standard', 'paid', 24718, 24718, now(), now()) RETURNING id",
        [accountA, norm, `INV-P-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const before = await call("get_job_summary", { job_id: job });
      expect(before.body.invoices.balance.cents).toBe(0);

      const sentInv = await one(
        "INSERT INTO invoices (account_id, client_id, invoice_number, created_by, invoice_kind, status, total_cents, sent_at) VALUES ($1, $2, $3, $4, 'progress', 'sent', 5000, now()) RETURNING id",
        [accountA, norm, `INV-S-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const combined = await call("update_invoice", { invoice_id: sentInv, deposit_paid_at: "2026-11-01T12:00:00Z", job_id: job });
      expect(combined.body.error).toMatch(/two separate calls/);
      expect((await admin.query("SELECT deposit_paid_at, job_id FROM invoices WHERE id = $1", [sentInv])).rows[0]).toEqual({ deposit_paid_at: null, job_id: null });
      const notes = await call("update_invoice", { invoice_id: paid, notes: "x" });
      expect(notes.body.error).toMatch(/only its job, property and deposit_paid_at can change/);

      const linked = await call("update_invoice", { invoice_id: paid, job_id: job });
      expect(linked.isError, JSON.stringify(linked.body)).toBe(false);
      const row = (await admin.query("SELECT job_id, status, total_cents, paid_cents FROM invoices WHERE id = $1", [paid])).rows[0];
      expect(row).toEqual({ job_id: job, status: "paid", total_cents: 24718, paid_cents: 24718 });
      const audit = (await auditRows("invoice", paid)).filter((r) => r.new_value?.job_id === job);
      expectAttributed(audit);

      const after = await call("get_job_summary", { job_id: job });
      expect(after.body.invoices).toMatchObject({ count: 2, total_invoiced: { cents: 24718 }, total_paid: { cents: 24718 }, balance: { cents: 0 } });

      // A second live final invoice on the same job is refused with a reason, not a 500.
      const other = await one(
        "INSERT INTO invoices (account_id, client_id, invoice_number, created_by, invoice_kind, status, total_cents, paid_cents, sent_at, paid_at) VALUES ($1, $2, $3, $4, 'standard', 'paid', 1000, 1000, now(), now()) RETURNING id",
        [accountA, norm, `INV-P-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const clash = await call("update_invoice", { invoice_id: other, job_id: job });
      expect(clash.body.error).toMatch(/already has a live final invoice/);
    });

    it("manage_invoice_lines adds, updates and removes a line; totals follow", async () => {
      const added = await call("manage_invoice_lines", {
        invoice_id: inv.manual, action: "add", description: "Paint", quantity: 2, unit_price_cents: 4000, line_item_type: "materials",
      });
      expect(added.isError).toBe(false);
      expect(added.body.totals.total).toEqual({ cents: 43000, formatted: "$430.00" });
      const lineId = added.body.line_item.id;
      const updated = await call("manage_invoice_lines", {
        invoice_id: inv.manual, action: "update", line_item_id: lineId, unit_price_cents: 5000,
      });
      expect(updated.isError).toBe(false);
      expect(updated.body.line_item).toMatchObject({ id: lineId, description: "Paint", quantity: 2, line_item_type: "materials" });
      expect(updated.body.totals.total.cents).toBe(45000);
      const removed = await call("manage_invoice_lines", { invoice_id: inv.manual, action: "remove", line_item_id: lineId });
      expect(removed.isError).toBe(false);
      expect(removed.body).toMatchObject({ removed: true, totals: { total: { cents: 35000 } } });
      expect((await invoiceRow(inv.manual)).total_cents).toBe(35000);
      const missing = await call("manage_invoice_lines", { invoice_id: inv.manual, action: "remove" });
      expect(missing.isError).toBe(true);
      expect(missing.body.error).toMatch(/line_item_id/);
    });

    it("add_labor_from_time, set_invoice_labor_rate, add_materials_from_expenses and link_expenses_to_invoice build a job invoice", async () => {
      const created = await call("create_invoice", { client_id: fx.sarah, job_id: fx.jobWork, line_items: [line("Deposit credit check", 1000)] });
      expect(created.isError).toBe(false);
      inv.job = created.body.invoice.id;

      const labor = await call("add_labor_from_time", { invoice_id: inv.job });
      expect(labor.isError).toBe(false);
      expect(labor.body).toMatchObject({ billable_hours: 3, line_item: { line_item_type: "labor", quantity: 3 } });

      const flat = await call("set_invoice_labor_rate", { invoice_id: inv.job, mode: "flat", flat_cents: 50000 });
      expect(flat.isError).toBe(false);
      expect(flat.body.line_item).toMatchObject({ quantity: 1, unit_price: { cents: 50000 } });

      const materials = await call("add_materials_from_expenses", { invoice_id: inv.job });
      expect(materials.isError).toBe(false);
      expect(materials.body.line_items.length).toBeGreaterThan(0);

      const linked = await call("link_expenses_to_invoice", { invoice_id: inv.job, expense_ids: [fx.expenseLoose] });
      expect(linked.isError).toBe(false);
      expect(linked.body.linked).toEqual([fx.expenseLoose]);
      const { rows } = await admin.query("SELECT job_id FROM expenses WHERE id = $1", [fx.expenseLoose]);
      expect(rows[0].job_id).toBe(fx.jobWork);
      expectAttributed(await auditRows("invoice", inv.job));
    });

    it("create_deposit_invoice and create_progress_invoice bill an approved job", async () => {
      const dep = await call("create_deposit_invoice", { job_id: fx.jobEst });
      expect(dep.isError).toBe(false);
      expect(dep.body).toMatchObject({ created: true, invoice: { status: "draft", id: expect.stringMatching(UUID) } });
      expect(dep.body.invoice.total.cents).toBeGreaterThan(0);
      const prog = await call("create_progress_invoice", { job_id: fx.jobEst, amount_cents: 50000 });
      expect(prog.isError).toBe(false);
      expect(prog.body.invoice).toMatchObject({ status: "draft", total: { cents: 50000 } });
    });

    it("record_payment and create_square_payment_link on a sent invoice", async () => {
      const created = await call("create_invoice", { client_id: fx.sarah, line_items: [line("Gutter cleaning", 60000)] });
      inv.pay = created.body.invoice.id;
      await markSent(inv.pay);

      const paid = await call("record_payment", {
        invoice_id: inv.pay, amount_cents: 30000, method: "zelle", received_at: "2026-12-01T15:00:00Z",
      });
      expect(paid.isError).toBe(false);
      expect(paid.body).toMatchObject({
        payment_id: expect.stringMatching(UUID), created: true, invoice_status: "partial",
        invoice_paid: { cents: 30000 }, invoice_total: { cents: 60000 },
      });
      fx.payment = paid.body.payment_id;
      expect((await invoiceRow(inv.pay)).status).toBe("partial");

      const link = await call("create_square_payment_link", { invoice_id: inv.pay, kind: "balance" });
      expect(link.isError).toBe(false);
      expect(link.body).toMatchObject({ url: "https://square.link/u/test", amount: { cents: 30000 }, payment_id: expect.stringMatching(UUID) });
      // Making a link messages no one.
      expect(delivery.emails).toEqual([]);
    });

    it("delete_payment files an approval; approving it deletes the payment", async () => {
      const r = await call("delete_payment", { payment_id: fx.payment });
      expect(r.isError).toBe(false);
      expect(r.body).toMatchObject({ status: "awaiting_approval", summary: "Delete payment $300.00" });
      const number = (await admin.query("SELECT invoice_number FROM invoices WHERE id = $1", [inv.pay])).rows[0].invoice_number;
      const filed = (await admin.query(
        "SELECT risk, entity_type, entity_id, summary_body FROM approval_requests WHERE id = $1",
        [r.body.approval_id],
      )).rows[0];
      expect(filed).toEqual({
        risk: "delete", entity_type: "payment", entity_id: fx.payment,
        summary_body: `On ${number} · Sarah Lee · Zelle 2026-12-01 · permanent`,
      });
      expect((await admin.query("SELECT 1 FROM payments WHERE id = $1", [fx.payment])).rowCount).toBe(1);

      const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(out.isError).toBe(false);
      expect(out.body.approval.status).toBe("approved");
      expect((await admin.query("SELECT 1 FROM payments WHERE id = $1", [fx.payment])).rowCount).toBe(0);
      expect((await invoiceRow(inv.pay)).paid_cents).toBe(0);
    });

    it("send_invoice files a customer_send request; the invoice is unchanged and nothing is sent", async () => {
      const created = await call("create_invoice", { client_id: fx.sarah, line_items: [line("Window repair", 124000)] });
      inv.sent = created.body.invoice.id;
      const number = created.body.invoice.invoice_number;
      const before = await invoiceRow(inv.sent);

      const r = await call("send_invoice", { invoice_id: inv.sent });
      expect(r.isError).toBe(false);
      expect(r.body).toMatchObject({ status: "awaiting_approval", summary: `Send invoice ${number}` });
      const filed = (await admin.query(
        "SELECT risk, entity_type, entity_id, summary_body, revision FROM approval_requests WHERE id = $1",
        [r.body.approval_id],
      )).rows[0];
      expect(filed).toMatchObject({
        risk: "customer_send", entity_type: "invoice", entity_id: inv.sent,
        summary_body: "To Sarah Lee (sarah@example.test) · $1,240.00",
        revision: expect.any(String),
      });
      expect(await invoiceRow(inv.sent)).toEqual(before);
      expect(before.status).toBe("draft");
      const push = [...pushed.calls].reverse().find((c) => c.input.approvalId === r.body.approval_id);
      expect(push?.input.body).toContain("To ");
      expect(push?.input.body).toContain("$");
      expect(delivery.emails).toEqual([]);
      expect(internalCalls.filter((c) => c.path.endsWith("/send"))).toEqual([]);
      fx.sendApproval = r.body.approval_id;
    });

    it("approving send_invoice on the screen calls the /send route once and emails the customer", async () => {
      cookieSession.token = await createSession({ userId: ownerA, accountId: accountA, role: "owner" });
      cookieSession.once = true;
      const res = await APPROVE_POST(
        new NextRequest(`http://localhost/api/v1/approvals/${fx.sendApproval}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ via: "screen" }),
        }),
      );
      cookieSession.token = undefined;
      expect(res.status).toBe(200);
      const data = (await res.json()).data;
      expect(data).toMatchObject({ status: "approved", decided_via: "screen", error: null });
      expect(internalCalls.filter((c) => c.path === `/api/v1/invoices/${inv.sent}/send`)).toHaveLength(1);
      expect(delivery.emails).toHaveLength(1);
      expect(delivery.emails[0].to).toBe("sarah@example.test");
      expect(delivery.texts).toBe(0);
      expect(delivery.logged).toEqual(["email:sent"]);
      expect((await invoiceRow(inv.sent)).status).toBe("sent");
      expectAttributed((await auditRows("invoice", inv.sent)).filter((a) => a.new_value?.kind === "invoice"));
    });

    it("send_invoice for a customer with no email or phone is refused and files nothing", async () => {
      const created = await call("create_invoice", { client_id: fx.nobody, line_items: [line("Odd job", 20000)] });
      const n = await approvalCount();
      const r = await call("send_invoice", { invoice_id: created.body.invoice.id });
      expect(r.isError).toBe(true);
      expect(r.body.error).toBe("Nora None has no email or phone on file");
      expect(await approvalCount()).toBe(n);
      inv.nobody = created.body.invoice.id;
    });

    it("delete_invoice files a delete request; approving it removes the invoice", async () => {
      const r = await call("delete_invoice", { invoice_id: inv.nobody });
      expect(r.isError).toBe(false);
      const number = (await admin.query("SELECT invoice_number FROM invoices WHERE id = $1", [inv.nobody])).rows[0].invoice_number;
      expect(r.body).toMatchObject({ status: "awaiting_approval", summary: `Delete invoice ${number}` });
      const filed = (await admin.query("SELECT risk, summary_body FROM approval_requests WHERE id = $1", [r.body.approval_id])).rows[0];
      expect(filed).toEqual({ risk: "delete", summary_body: "Nora None · $200.00 · status draft · permanent" });
      expect((await admin.query("SELECT 1 FROM invoices WHERE id = $1", [inv.nobody])).rowCount).toBe(1);

      const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(out.isError).toBe(false);
      expect((await admin.query("SELECT 1 FROM invoices WHERE id = $1", [inv.nobody])).rowCount).toBe(0);
    });

    const refusedFromDraft = async (id: string, status: string) => {
      const r = await call("change_invoice_status", { invoice_id: id, status });
      expect(r.isError).toBe(true);
      expect(r.body.error).toBe(
        `Moving a draft to ${status} can start automatic payment reminders to Sarah Lee. Use send_invoice (needs the owner's approval) or change it in Dovetails.`,
      );
      expect((await invoiceRow(id)).status).toBe("draft");
      expect(internalCalls.filter((c) => c.path === `/api/v1/invoices/${id}/transition`)).toEqual([]);
    };

    it("change_invoice_status never moves a draft to sent, partial or overdue (past, future or no due date)", async () => {
      const past = await call("create_invoice", {
        client_id: fx.sarah, due_date: "2026-11-01T12:00:00Z", line_items: [line("Past-due work", 30000)],
      });
      for (const status of ["sent", "partial", "overdue"]) await refusedFromDraft(past.body.invoice.id, status);
      const future = await call("create_invoice", {
        client_id: fx.sarah, due_date: "2027-03-01T12:00:00Z", line_items: [line("Future work", 30000)],
      });
      await refusedFromDraft(future.body.invoice.id, "sent");
      // An open job's invoice has no due date until the job completes.
      const openJob = await one(
        "INSERT INTO jobs (account_id, client_id, property_id, title, status, created_by) VALUES ($1, $2, $3, 'Shed', 'in_progress', $4) RETURNING id",
        [accountA, fx.sarah, fx.prop, ownerA],
      );
      const onJob = await call("create_invoice", { client_id: fx.sarah, job_id: openJob, line_items: [line("Shed work", 30000)] });
      expect(onJob.body.invoice.due_date).toBeNull();
      await refusedFromDraft(onJob.body.invoice.id, "sent");
    });

    it("change_invoice_status moves a sent invoice to overdue, then back to draft", async () => {
      const created = await call("create_invoice", { client_id: fx.sarah, line_items: [line("Late work", 30000)] });
      const id = created.body.invoice.id;
      await markSent(id);
      const overdue = await call("change_invoice_status", { invoice_id: id, status: "overdue" });
      expect(overdue.isError).toBe(false);
      expect(overdue.body.invoice).toMatchObject({ id, status: "overdue" });
      const reopened = await call("change_invoice_status", { invoice_id: id, status: "draft" });
      expect(reopened.isError).toBe(false);
      expect((await invoiceRow(id)).status).toBe("draft");
      expectAttributed(await auditRows("invoice", id));
    });

    const sendRefused = async (approvalId: string, invoiceId: string) => {
      const out = await call("approve_request", { approval_id: approvalId, code: codeFor(approvalId) });
      expect(out.isError).toBe(true);
      expect(out.body.error).toBe("It changed since the request; ask again");
      expect(internalCalls.filter((c) => c.path === `/api/v1/invoices/${invoiceId}/send`)).toEqual([]);
      expect((await invoiceRow(invoiceId)).status).toBe("draft");
    };

    it("a send request whose recipient changed since is refused at approval", async () => {
      const ken = await one(
        "INSERT INTO clients (account_id, name, email) VALUES ($1, 'Ken Kay', 'ken@a.example.test') RETURNING id",
        [accountA],
      );
      const created = await call("create_invoice", { client_id: ken, line_items: [line("Shelves", 50000)] });
      const id = created.body.invoice.id;
      const r = await call("send_invoice", { invoice_id: id });
      expect(r.isError).toBe(false);
      await admin.query("UPDATE clients SET email = 'ken@b.example.test' WHERE id = $1", [ken]);
      await sendRefused(r.body.approval_id, id);
    });

    it("a send request whose invoice was edited since is refused at approval", async () => {
      const created = await call("create_invoice", { client_id: fx.sarah, line_items: [line("Trim", 40000)] });
      const id = created.body.invoice.id;
      const r = await call("send_invoice", { invoice_id: id });
      expect(r.isError).toBe(false);
      await admin.query("UPDATE invoices SET updated_at = now() + interval '1 second' WHERE id = $1", [id]);
      await sendRefused(r.body.approval_id, id);
    });

    it("a recipient edit landing after the approval check is refused by the /send route under its lock: nothing sent", async () => {
      const rae = await one(
        "INSERT INTO clients (account_id, name, email) VALUES ($1, 'Rae Race', 'rae@a.example.test') RETURNING id",
        [accountA],
      );
      const created = await call("create_invoice", { client_id: rae, line_items: [line("Cabinet doors", 60000)] });
      const id = created.body.invoice.id;
      inv.raced = id;
      const r = await call("send_invoice", { invoice_id: id });
      expect(r.isError).toBe(false);
      const emailsBefore = delivery.emails.length;
      let edited = false;
      Object.assign(beforeRoute, {
        path: new RegExp(`^/api/v1/invoices/${id}/send$`),
        fn: async () => {
          await admin.query("UPDATE clients SET email = 'rae@b.example.test' WHERE id = $1", [rae]);
          edited = true;
        },
      });

      const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(edited).toBe(true);
      expect(out.isError).toBe(false);
      expect(out.body.approval).toMatchObject({ status: "failed", error: "It changed since the request; ask again" });
      const row = (await admin.query("SELECT status, error FROM approval_requests WHERE id = $1", [r.body.approval_id])).rows[0];
      expect(row).toEqual({ status: "failed", error: "It changed since the request; ask again" });
      expect(delivery.emails.length).toBe(emailsBefore);
      expect(delivery.emails.map((e) => e.to)).not.toContain("rae@b.example.test");
      expect((await invoiceRow(id)).status).toBe("draft");
      expect(internalCalls.filter((c) => c.path === `/api/v1/invoices/${id}/send`)).toHaveLength(1);
    });

    it("the /send route refuses a stale expected revision with 409 and contacts no one; no header sends as before", async () => {
      const created = await call("create_invoice", { client_id: fx.sarah, line_items: [line("Gutter", 30000)] });
      const id = created.body.invoice.id;
      const emailsBefore = delivery.emails.length;
      cookieSession.token = await createSession({ userId: ownerA, accountId: accountA, role: "owner" });
      try {
        const stale = await SEND_POST(new NextRequest(`http://localhost/api/v1/invoices/${id}/send`, {
          method: "POST", headers: { "x-expected-revision": encodeURIComponent(JSON.stringify("stale")) },
        }));
        expect(stale.status).toBe(409);
        expect((await stale.json()).error.message).toBe("It changed since the request; ask again");
        expect(delivery.emails.length).toBe(emailsBefore);
        expect((await invoiceRow(id)).status).toBe("draft");

        const plain = await SEND_POST(new NextRequest(`http://localhost/api/v1/invoices/${id}/send`, { method: "POST" }));
        expect(plain.status).toBe(200);
        expect(delivery.emails.length).toBe(emailsBefore + 1);
        expect((await invoiceRow(id)).status).toBe("sent");
      } finally {
        cookieSession.token = undefined;
      }
    });

    it("an approved send logs the email on another connection without waiting on its own client-row lock", async () => {
      const lou = await one(
        "INSERT INTO clients (account_id, name, email) VALUES ($1, 'Lou Lock', 'lou@example.test') RETURNING id",
        [accountA],
      );
      const created = await call("create_invoice", { client_id: lou, line_items: [line("Railing", 45000)] });
      const id = created.body.invoice.id;
      inv.logged = id;
      const r = await call("send_invoice", { invoice_id: id });
      expect(r.isError).toBe(false);
      realLog.pool = admin;
      const started = Date.now();
      try {
        const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
        expect(out.body.approval).toMatchObject({ status: "approved", error: null });
      } finally {
        realLog.pool = null;
      }
      expect(Date.now() - started).toBeLessThan(3000);
      expect(delivery.emails.at(-1)?.to).toBe("lou@example.test");
      expect((await invoiceRow(id)).status).toBe("sent");
      const logged = await admin.query(
        "SELECT channel, outcome FROM communications_log WHERE account_id = $1 AND client_id = $2",
        [accountA, lou],
      );
      expect(logged.rows).toEqual([{ channel: "email", outcome: "sent" }]);
    }, 15000);

    it("send_invoice shows the service-minimum total the send will bill", async () => {
      const { rows } = await admin.query(
        "SELECT minimum_service_fee_cents FROM business_pricing_settings WHERE account_id = $1",
        [accountA],
      );
      const min = Number(rows[0].minimum_service_fee_cents);
      expect(min).toBeGreaterThan(10000);
      const created = await call("create_invoice", { client_id: fx.sarah, line_items: [line("Small fix", 10000)] });
      const r = await call("send_invoice", { invoice_id: created.body.invoice.id });
      expect(r.isError).toBe(false);
      const filed = (await admin.query("SELECT summary_body FROM approval_requests WHERE id = $1", [r.body.approval_id])).rows[0];
      const floored = (min / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
      expect(filed.summary_body).toBe(`To Sarah Lee (sarah@example.test) · ${floored} (incl. service minimum)`);
      expect((await invoiceRow(created.body.invoice.id)).total_cents).toBe(10000);
    });

    it("dovetails-os still sees exactly its 27 tools; claude sees the invoice tools", async () => {
      const dos = await listToolNames("dovetails-os");
      expect(dos).toHaveLength(27);
      expect(dos).not.toContain("send_invoice");
      expect(await listToolNames(CLIENT)).toEqual(expect.arrayContaining(["list_invoices", "send_invoice", "delete_payment"]));
    });
  });

  describe("requests and estimates (TASK-270)", () => {
    const r: Record<string, string> = {};
    const clearHourWindow = () =>
      admin.query("UPDATE approval_requests SET created_at = created_at - interval '2 hours' WHERE account_id = $1", [accountA]);
    afterAll(clearHourWindow);
    // CI sets E2E_SKIP_EMAIL_DELIVERY, which makes the estimate route mark sent
    // without emailing; these tests check the real delivery path.
    const skipFlag = process.env.E2E_SKIP_EMAIL_DELIVERY;
    afterAll(() => {
      if (skipFlag === undefined) delete process.env.E2E_SKIP_EMAIL_DELIVERY;
      else process.env.E2E_SKIP_EMAIL_DELIVERY = skipFlag;
    });
    beforeAll(async () => {
      delete process.env.E2E_SKIP_EMAIL_DELIVERY;
      await clearHourWindow();
      // As in production: the account has pricing settings, so send_estimate
      // checks the first-send gate before filing.
      await admin.query("INSERT INTO business_pricing_settings (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING", [accountA]);
    });

    const draft = async (clientId: string, cents = 30000) => {
      const made = await call("create_draft_estimate", {
        client_id: clientId,
        line_items: [{ description: "Deck boards", quantity: 1, unit_price_cents: cents }],
      });
      expect(made.isError, JSON.stringify(made.body)).toBe(false);
      return made.body as { estimate_id: string; updated_at: string };
    };

    // What the owner fills in on the estimate page before a first send (TASK-194).
    const completeBaseline = async (estimateId: string) => {
      await admin.query("UPDATE estimate_line_items SET hours_low = 3, hours_high = 3 WHERE estimate_id = $1", [estimateId]);
      await admin.query(
        "UPDATE estimates SET other_direct_cost_cents = 0, direct_costs_confirmed_at = now() WHERE id = $1",
        [estimateId],
      );
    };

    it("create, list, get, update and convert a booking request; the site visit is held and audited as the app", async () => {
      const made = await call("create_booking_request", {
        name: "Lena Lead",
        phone: "+12075550170",
        service_description: "Sticking storm door",
      });
      expect(made.isError, JSON.stringify(made.body)).toBe(false);
      r.request = made.body.request_id;
      // TASK-275: a request is a lead; booking the site visit makes the job.
      expect(made.body.job_id).toBeNull();

      const listed = await call("list_booking_requests", { status: "pending" });
      expect(listed.body.requests.map((x: any) => x.id)).toContain(r.request);
      const got = await call("get_booking_request", { request_id: r.request });
      expect(got.body.request).toMatchObject({ id: r.request, name: "Lena Lead" });

      const upd = await call("update_booking_request", { request_id: r.request, status: "reviewed", review_notes: "Wants a quote" });
      expect(upd.isError, JSON.stringify(upd.body)).toBe(false);
      expect(upd.body.request.status).toBe("reviewed");

      const conv = await call("convert_booking_request", { request_id: r.request, preferred_date: "2027-03-02", preferred_time_slot: "morning" });
      expect(conv.isError, JSON.stringify(conv.body)).toBe(false);
      const visit = (await admin.query("SELECT v.customer_notices_held FROM visits v JOIN booking_requests br ON br.visit_id = v.id WHERE br.id = $1", [r.request])).rows[0];
      expect(visit).toEqual({ customer_notices_held: true });
      const linked = (await admin.query("SELECT job_id FROM booking_requests WHERE id = $1", [r.request])).rows[0];
      expect(linked.job_id).toMatch(UUID);
    });

    it("quick_book makes the customer, property, job and a held visit in one step", async () => {
      const out = await call("quick_book", {
        client_name: "Quinn Quick",
        address: "9 Quick Ln",
        job_title: "Hang two doors",
        scheduled_start: "2027-03-03T13:00:00Z",
        scheduled_end: "2027-03-03T15:00:00Z",
      });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      const row = (
        await admin.query(
          `SELECT v.customer_notices_held, j.title, c.name FROM visits v JOIN jobs j ON j.id = v.job_id JOIN clients c ON c.id = j.client_id
            WHERE j.account_id = $1 AND j.title = 'Hang two doors'`,
          [accountA],
        )
      ).rows;
      expect(row).toEqual([{ customer_notices_held: true, title: "Hang two doors", name: "Quinn Quick" }]);
    });

    it("get_estimate, update_estimate (notes) and a refused stale edit", async () => {
      const e = await draft(clientA);
      const got = await call("get_estimate", { estimate_id: e.estimate_id });
      expect(got.body.estimate.id).toBe(e.estimate_id);
      const upd = await call("update_estimate", { estimate_id: e.estimate_id, updated_at: e.updated_at, internal_notes: "Check joists" });
      expect(upd.isError, JSON.stringify(upd.body)).toBe(false);
      expect((await admin.query("SELECT internal_notes, total_cents FROM estimates WHERE id = $1", [e.estimate_id])).rows[0]).toEqual({
        internal_notes: "Check joists",
        total_cents: 30000,
      });
      const stale = await call("update_estimate", { estimate_id: e.estimate_id, updated_at: e.updated_at, notes: "late" });
      expect(stale.isError).toBe(true);
      expectAttributed(await auditRows("estimate", e.estimate_id));
    });

    it("record_customer_decision approves a sent estimate and create_job_from_estimate makes then returns its job", async () => {
      const e = await draft(clientA);
      await admin.query("UPDATE estimates SET status = 'sent', sent_at = now() WHERE id = $1", [e.estimate_id]);
      const refused = await call("change_estimate_status", { estimate_id: randomUUID(), status: "expired" });
      expect(refused.isError).toBe(true);
      const ok = await call("record_customer_decision", { estimate_id: e.estimate_id, decision: "approved" });
      expect(ok.isError, JSON.stringify(ok.body)).toBe(false);
      expect((await admin.query("SELECT status FROM estimates WHERE id = $1", [e.estimate_id])).rows[0].status).toBe("approved");
      const job = await call("create_job_from_estimate", { estimate_id: e.estimate_id });
      expect(job.isError, JSON.stringify(job.body)).toBe(false);
      const again = await call("create_job_from_estimate", { estimate_id: e.estimate_id });
      expect(again.body.jobId ?? again.body.job_id).toBe(job.body.jobId ?? job.body.job_id);
    });

    it("set_estimate_travel waives travel on a draft with a reason", async () => {
      const e = await draft(clientA);
      const out = await call("set_estimate_travel", { estimate_id: e.estimate_id, charge_mode: "waive", override_reason: "Neighbor job, same street" });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      const row = (await admin.query("SELECT travel_charge_mode FROM estimates WHERE id = $1", [e.estimate_id])).rows[0];
      expect(row.travel_charge_mode).toBe("waive");
    });

    it("record_customer_decision drafts the deposit invoice but never sends it", async () => {
      const dee = await one("INSERT INTO clients (account_id, name, email) VALUES ($1, 'Dee Deposit', 'dee@a.example.test') RETURNING id", [accountA]);
      const e = await draft(dee);
      await admin.query(
        `UPDATE estimates SET deposit_required = true, deposit_type = 'fixed', deposit_fixed_cents = 10000, deposit_cents = 10000,
                status = 'sent', sent_at = now() WHERE id = $1`,
        [e.estimate_id],
      );
      const emailsBefore = delivery.emails.length;
      const textsBefore = delivery.texts;
      const out = await call("record_customer_decision", { estimate_id: e.estimate_id, decision: "approved" });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      expect(out.body.deposit_invoice_id).toMatch(UUID);
      // The route's auto-send was skipped for the connector (app users get "sent" or another outcome).
      expect(out.body.deposit_request).toBe("held");
      const inv = (await admin.query("SELECT status, sent_at FROM invoices WHERE id = $1", [out.body.deposit_invoice_id])).rows[0];
      expect(inv).toEqual({ status: "draft", sent_at: null });
      expect(delivery.emails.length).toBe(emailsBefore);
      expect(delivery.texts).toBe(textsBefore);
    });

    it("change_estimate_status expires a sent estimate", async () => {
      const e = await draft(clientA);
      await admin.query("UPDATE estimates SET status = 'sent', sent_at = now() WHERE id = $1", [e.estimate_id]);
      const out = await call("change_estimate_status", { estimate_id: e.estimate_id, status: "expired" });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      expect((await admin.query("SELECT status FROM estimates WHERE id = $1", [e.estimate_id])).rows[0].status).toBe("expired");
    });

    it("send_estimate files an approval, sends by email after the code, and marks it sent", async () => {
      const sal = await one("INSERT INTO clients (account_id, name, email) VALUES ($1, 'Sal Send', 'sal@a.example.test') RETURNING id", [accountA]);
      const e = await draft(sal);
      const early = await call("send_estimate", { estimate_id: e.estimate_id });
      expect(early.isError).toBe(true);
      expect(early.body.error).toMatch(/^Before you can send: Enter person-hours for "Deck boards"/);
      await completeBaseline(e.estimate_id);
      const req = await call("send_estimate", { estimate_id: e.estimate_id });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      expect(req.body.approval_id).toMatch(UUID);
      estimateSends.push(e.estimate_id);
      expect(delivery.emails.map((m) => m.to)).not.toContain("sal@a.example.test");
      const out = await call("approve_request", { approval_id: req.body.approval_id, code: codeFor(req.body.approval_id) });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      expect(out.body.approval, JSON.stringify(out.body)).toMatchObject({ status: "approved" });
      expect(delivery.emails.map((m) => m.to)).toContain("sal@a.example.test");
      expect((await admin.query("SELECT status FROM estimates WHERE id = $1", [e.estimate_id])).rows[0].status).toBe("sent");
    });

    it("a send_estimate whose recipient changes after the approval check is refused by the route under lock", async () => {
      const ria = await one("INSERT INTO clients (account_id, name, email) VALUES ($1, 'Ria Race', 'ria@a.example.test') RETURNING id", [accountA]);
      const e = await draft(ria);
      await completeBaseline(e.estimate_id);
      const req = await call("send_estimate", { estimate_id: e.estimate_id });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      estimateSends.push(e.estimate_id);
      const emailsBefore = delivery.emails.length;
      Object.assign(beforeRoute, {
        path: new RegExp(`^/api/v1/estimates/${e.estimate_id}/send$`),
        fn: async () => {
          await admin.query("UPDATE clients SET email = 'ria@b.example.test' WHERE id = $1", [ria]);
        },
      });
      const out = await call("approve_request", { approval_id: req.body.approval_id, code: codeFor(req.body.approval_id) });
      expect(out.body.approval).toMatchObject({ status: "failed", error: "It changed since the request; ask again" });
      expect(delivery.emails.length).toBe(emailsBefore);
      expect((await admin.query("SELECT status FROM estimates WHERE id = $1", [e.estimate_id])).rows[0].status).toBe("draft");
    });

    it("send_estimate refuses before filing when the customer cannot be reached", async () => {
      const mute = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Mo Mute') RETURNING id", [accountA]);
      const e = await draft(mute);
      const out = await call("send_estimate", { estimate_id: e.estimate_id });
      expect(out.isError).toBe(true);
      expect(out.body.error).toMatch(/no email or phone/);
    });

    it("delete_estimate deletes after approval; an edit after filing is refused", async () => {
      const e = await draft(clientA);
      const req = await call("delete_estimate", { estimate_id: e.estimate_id });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      const out = await call("approve_request", { approval_id: req.body.approval_id, code: codeFor(req.body.approval_id) });
      expect(out.body.approval, JSON.stringify(out.body)).toMatchObject({ status: "approved" });
      expect((await admin.query("SELECT count(*)::int AS n FROM estimates WHERE id = $1", [e.estimate_id])).rows[0].n).toBe(0);
      expectAttributed((await auditRows("estimate", e.estimate_id)).filter((a) => a.action === "delete"));

      const kept = await draft(clientA);
      const req2 = await call("delete_estimate", { estimate_id: kept.estimate_id });
      await admin.query("UPDATE estimates SET updated_at = now() + interval '1 second' WHERE id = $1", [kept.estimate_id]);
      const refused = await call("approve_request", { approval_id: req2.body.approval_id, code: codeFor(req2.body.approval_id) });
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toBe("It changed since the request; ask again");
      expect((await admin.query("SELECT count(*)::int AS n FROM estimates WHERE id = $1", [kept.estimate_id])).rows[0].n).toBe(1);
    });
  });

  describe("work orders, change orders and job money (TASK-271)", () => {
    const clearHourWindow = () =>
      admin.query("UPDATE approval_requests SET created_at = created_at - interval '2 hours' WHERE account_id = $1", [accountA]);
    beforeAll(clearHourWindow);
    afterAll(clearHourWindow);
    const approve = (approvalId: string) => call("approve_request", { approval_id: approvalId, code: codeFor(approvalId) });
    const count = async (table: string, id: string) =>
      (await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE id = $1`, [id])).rows[0].n as number;

    it("work orders: create, list, get, add checklist without losing done tasks, outcome, split, completion gate", async () => {
      const made = await call("create_work_order", {
        client_id: clientA, job_id: jobA, title: "Porch rebuild", scope: "Replace posts and boards",
        checklist: [{ label: "Set posts" }, { label: "Haul debris", required: false }],
        materials: [{ description: "PT 4x4", quantity: 4, unit_price_cents: 1500 }],
        ready: true,
      });
      expect(made.isError, JSON.stringify(made.body)).toBe(false);
      expect(made.body.status).toBe("ready");
      const wo = made.body.work_order_id as string;
      wos.push(wo);

      const listed = await call("list_work_orders", { job_id: jobA });
      const row = listed.body.work_orders.find((w: { id: string }) => w.id === wo);
      expect(row).toMatchObject({ title: "Porch rebuild", status: "ready", tasks: 2, open_tasks: 2, materials_total: { cents: 6000 } });

      const got = await call("get_work_order", { work_order_id: wo });
      expect(got.body.tasks.map((t: { label: string }) => t.label)).toEqual(["Set posts", "Haul debris"]);
      const posts = got.body.tasks[0].id as string;
      await admin.query("UPDATE work_order_tasks SET completed = true, completed_at = now(), status = 'done' WHERE id = $1", [posts]);

      const upd = await call("update_work_order", { work_order_id: wo, notes: "Gate code 1234", add_checklist: [{ label: "Photos" }] });
      expect(upd.isError, JSON.stringify(upd.body)).toBe(false);
      const tasks = (await admin.query(
        "SELECT id, label, completed FROM work_order_tasks WHERE work_order_id = $1 ORDER BY sort_order", [wo],
      )).rows;
      expect(tasks.map((t) => t.label)).toEqual(["Set posts", "Haul debris", "Photos"]);
      expect(tasks[0]).toMatchObject({ id: posts, completed: true });

      const outcome = await call("set_work_order_task_outcome", { work_order_id: wo, task_id: posts, outcome: "changed" });
      expect(outcome.isError, JSON.stringify(outcome.body)).toBe(false);
      expect((await admin.query("SELECT completion_outcome FROM work_order_tasks WHERE id = $1", [posts])).rows[0].completion_outcome).toBe("changed");

      const early = await call("complete_work_order", { work_order_id: wo });
      expect(early.isError).toBe(true);
      expect(early.body.error).toMatch(/at least one visit/);

      const split = await call("split_work_order", { work_order_id: wo, title: "Porch phase 2" });
      expect(split.isError, JSON.stringify(split.body)).toBe(false);
      expect(split.body).toMatchObject({ title: "Porch phase 2", status: "ready" });
      wos.push(split.body.work_order_id);

      expectAttributed(await auditRows("work_order", wo));
      expectAttributed(await auditRows("work_order", split.body.work_order_id));
    });

    it("delete_work_order: refused before filing while in use; deletes a cancelled one after approval; a stale request is refused", async () => {
      const busy = await call("delete_work_order", { work_order_id: wos[0] });
      expect(busy.isError).toBe(true);
      expect(busy.body.error).toMatch(/Only draft or cancelled/);

      const cancel = await call("update_work_order", { work_order_id: wos[1], status: "cancelled" });
      expect(cancel.body.changed).toEqual([{ field: "status", from: "ready", to: "cancelled" }]);
      const req = await call("delete_work_order", { work_order_id: wos[1] });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      const out = await approve(req.body.approval_id);
      expect(out.body.approval, JSON.stringify(out.body)).toMatchObject({ status: "approved" });
      expect(await count("work_orders", wos[1])).toBe(0);
      expectAttributed((await auditRows("work_order", wos[1])).filter((a) => a.action === "delete"));

      const loose = await call("create_work_order", { client_id: clientA, title: "Maybe gutters", ready: true });
      expect(loose.body).toMatchObject({ status: "draft", note: expect.stringMatching(/without a job/) });
      const req2 = await call("delete_work_order", { work_order_id: loose.body.work_order_id });
      await admin.query("UPDATE work_orders SET updated_at = now() + interval '1 second' WHERE id = $1", [loose.body.work_order_id]);
      const refused = await approve(req2.body.approval_id);
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toBe("It changed since the request; ask again");
      expect(await count("work_orders", loose.body.work_order_id)).toBe(1);
    });

    it("change orders: created on an approved estimate, edited, approved; refused when not approved or no longer a draft", async () => {
      const est = await one(
        "INSERT INTO estimates (account_id, client_id, job_id, status, created_by) VALUES ($1, $2, $3, 'approved', $4) RETURNING id",
        [accountA, clientA, jobA, ownerA],
      );
      const made = await call("create_change_order", {
        estimate_id: est, title: "Extra step", description: "Customer asked for a second step",
        line_items: [{ description: "Step", quantity: 2, unit_price_cents: 5000 }],
      });
      expect(made.isError, JSON.stringify(made.body)).toBe(false);
      expect(made.body).toMatchObject({ status: "draft", total: { cents: 10000 } });
      const co = made.body.change_order_id as string;

      const listed = await call("list_change_orders", { job_id: jobA });
      const row = listed.body.change_orders.find((c: { id: string }) => c.id === co);
      expect(row).toMatchObject({ estimate_id: est, total: { cents: 10000 }, line_items: [{ description: "Step", quantity: 2 }] });

      const upd = await call("update_change_order", {
        change_order_id: co, line_items: [{ description: "Step", quantity: 3, unit_price_cents: 5000 }], status: "approved",
      });
      expect(upd.isError, JSON.stringify(upd.body)).toBe(false);
      expect(upd.body.status).toBe("approved");
      const saved = (await admin.query("SELECT status, total_cents FROM change_orders WHERE id = $1", [co])).rows[0];
      expect(saved).toEqual({ status: "approved", total_cents: 15000 });

      const taxed = await call("create_change_order", {
        estimate_id: est, title: "Taxed extra", line_items: [{ description: "Rail", quantity: 1, unit_price_cents: 20000 }],
      });
      const retax = await call("update_change_order", { change_order_id: taxed.body.change_order_id, tax_rate: 10 });
      expect(retax.isError, JSON.stringify(retax.body)).toBe(false);
      expect((await admin.query("SELECT tax_cents, total_cents FROM change_orders WHERE id = $1", [taxed.body.change_order_id])).rows[0])
        .toEqual({ tax_cents: 2000, total_cents: 22000 });

      const late = await call("update_change_order", { change_order_id: co, title: "Too late" });
      expect(late.isError).toBe(true);
      expect(late.body.error).toMatch(/Only a draft/);

      const draftEst = await one("INSERT INTO estimates (account_id, client_id, status, created_by) VALUES ($1, $2, 'draft', $3) RETURNING id", [accountA, clientA, ownerA]);
      const refused = await call("create_change_order", { estimate_id: draftEst, title: "No", line_items: [{ description: "x", quantity: 1, unit_price_cents: 100 }] });
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toMatch(/approved estimates/);
      expectAttributed(await auditRows("change_order", co));
    });

    it("manage_job_materials adds, updates, lists and removes buy-list lines; link_expenses_to_job lists then links", async () => {
      const added = await call("manage_job_materials", { job_id: jobA, action: "add", name: "Deck screws", quantity: 2, unit_label: "boxes", supplier: "Home Depot" });
      expect(added.isError, JSON.stringify(added.body)).toBe(false);
      const line = added.body.added.id as string;
      const upd = await call("manage_job_materials", { job_id: jobA, action: "update", line_id: line, status: "purchased" });
      expect(upd.isError, JSON.stringify(upd.body)).toBe(false);
      const listed = await call("manage_job_materials", { job_id: jobA, action: "list" });
      expect(listed.body.lines.find((l: { id: string }) => l.id === line)).toMatchObject({ name: "Deck screws", status: "purchased", supplier: "Home Depot" });
      const removed = await call("manage_job_materials", { job_id: jobA, action: "remove", line_id: line });
      expect(removed.isError, JSON.stringify(removed.body)).toBe(false);
      expect(await count("job_material_lines", line)).toBe(0);

      const exp = await one(
        "INSERT INTO expenses (account_id, client_id, vendor_name, category, amount_cents, expense_date, created_by) VALUES ($1, $2, 'Lumber Co', 'materials', 4200, CURRENT_DATE, $3) RETURNING id",
        [accountA, clientA, ownerA],
      );
      const linkable = await call("link_expenses_to_job", { job_id: jobA });
      expect(linkable.body.linkable.map((e: { id: string }) => e.id)).toContain(exp);
      const linked = await call("link_expenses_to_job", { job_id: jobA, expense_ids: [exp] });
      expect(linked.isError, JSON.stringify(linked.body)).toBe(false);
      expect((await admin.query("SELECT job_id FROM expenses WHERE id = $1", [exp])).rows[0].job_id).toBe(jobA);
    });

    it("delete_job and delete_client: refused before filing when records hang off them; empty ones deleted after approval", async () => {
      const inUse = await call("delete_job", { job_id: jobA });
      expect(inUse.isError).toBe(true);
      const blank = await one("INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'Oops job', $3) RETURNING id", [accountA, clientA, ownerA]);
      const req = await call("delete_job", { job_id: blank });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      expect((await approve(req.body.approval_id)).body.approval).toMatchObject({ status: "approved" });
      expect(await count("jobs", blank)).toBe(0);
      expectAttributed((await auditRows("job", blank)).filter((a) => a.action === "delete"));

      const busy = await call("delete_client", { client_id: clientA });
      expect(busy.isError).toBe(true);
      expect(busy.body.error).toMatch(/still has .*job/);
      const dup = await one("INSERT INTO clients (account_id, name, phone) VALUES ($1, 'Dup Dan', '555-0100') RETURNING id", [accountA]);
      const req2 = await call("delete_client", { client_id: dup });
      expect(req2.isError, JSON.stringify(req2.body)).toBe(false);
      // A job filed against the customer after the tap makes it a different request.
      const late = await one("INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'Late job', $3) RETURNING id", [accountA, dup, ownerA]);
      const refused = await approve(req2.body.approval_id);
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toBe("It changed since the request; ask again");
      await admin.query("DELETE FROM jobs WHERE id = $1", [late]);
      const req3 = await call("delete_client", { client_id: dup });
      expect((await approve(req3.body.approval_id)).body.approval).toMatchObject({ status: "approved" });
      expect(await count("clients", dup)).toBe(0);
    });

    it("send_customer_report: refused before the invoice goes out; after the code it publishes and emails; a changed recipient is refused", async () => {
      const rae = await one("INSERT INTO clients (account_id, name, email) VALUES ($1, 'Rae Report', 'rae@a.example.test') RETURNING id", [accountA]);
      const job = await one("INSERT INTO jobs (account_id, client_id, title, status, created_by) VALUES ($1, $2, 'Porch boards', 'completed', $3) RETURNING id", [accountA, rae, ownerA]);
      const early = await call("send_customer_report", { job_id: job, channel: "email" });
      expect(early.isError).toBe(true);
      expect(early.body.error).toMatch(/Send the invoice first/);
      await admin.query(
        "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status, work_summary) VALUES ($1, $2, $3, $4, $5, 'standard', 'sent', 'Replaced rotten porch boards')",
        [accountA, rae, job, `INV-R-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const noText = await call("send_customer_report", { job_id: job, channel: "sms" });
      expect(noText.isError).toBe(true);
      expect(noText.body.error).toMatch(/hasn't agreed to texts/);

      const req = await call("send_customer_report", { job_id: job, channel: "email" });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      const filed = (await admin.query("SELECT summary_title AS title, summary_body AS body FROM approval_requests WHERE id = $1", [req.body.approval_id])).rows[0];
      expect(filed.title).toBe("Send job report: Porch boards");
      expect(filed.body).toMatch(/^To Rae Report \(rae@a\.example\.test\) by email · 0 photos · publishes the report page · "Replaced rotten porch boards"$/);
      expect(delivery.emails.map((m) => m.to)).not.toContain("rae@a.example.test");
      reportSends.push(job);
      const out = await approve(req.body.approval_id);
      expect(out.body.approval, JSON.stringify(out.body)).toMatchObject({ status: "approved" });
      expect(delivery.emails.map((m) => m.to)).toContain("rae@a.example.test");
      expect((await admin.query("SELECT status, summary FROM portal_job_updates WHERE job_id = $1", [job])).rows[0])
        .toEqual({ status: "published", summary: "Replaced rotten porch boards" });

      const rio = await one("INSERT INTO clients (account_id, name, email) VALUES ($1, 'Rio Race', 'rio@a.example.test') RETURNING id", [accountA]);
      const job2 = await one("INSERT INTO jobs (account_id, client_id, title, status, created_by) VALUES ($1, $2, 'Gutters', 'completed', $3) RETURNING id", [accountA, rio, ownerA]);
      await admin.query(
        "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status) VALUES ($1, $2, $3, $4, $5, 'standard', 'sent')",
        [accountA, rio, job2, `INV-R-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const req2 = await call("send_customer_report", { job_id: job2, channel: "email", summary: "Cleaned and re-pitched the gutters" });
      expect(req2.isError, JSON.stringify(req2.body)).toBe(false);
      reportSends.push(job2);
      const emailsBefore = delivery.emails.length;
      Object.assign(beforeRoute, {
        path: new RegExp(`^/api/v1/jobs/${job2}/customer-report$`),
        fn: async () => {
          await admin.query("UPDATE clients SET email = 'rio@b.example.test' WHERE id = $1", [rio]);
        },
      });
      const raced = await approve(req2.body.approval_id);
      expect(raced.body.approval).toMatchObject({ status: "failed", error: "It changed since the request; ask again" });
      expect(delivery.emails.length).toBe(emailsBefore);
      expect((await admin.query("SELECT count(*)::int AS n FROM portal_job_updates WHERE job_id = $1", [job2])).rows[0].n).toBe(0);
    });

    it("send_customer_report with the default text: a job title edited after the tap is refused, nothing sent", async () => {
      const kai = await one("INSERT INTO clients (account_id, name, email) VALUES ($1, 'Kai Default', 'kai@a.example.test') RETURNING id", [accountA]);
      const job = await one("INSERT INTO jobs (account_id, client_id, title, status, created_by) VALUES ($1, $2, 'Shed door', 'completed', $3) RETURNING id", [accountA, kai, ownerA]);
      await admin.query(
        "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status, work_summary) VALUES ($1, $2, $3, $4, $5, 'standard', 'sent', 'Rehung the shed door') RETURNING id",
        [accountA, kai, job, `INV-R-${randomUUID().slice(0, 6)}`, ownerA],
      );
      const req = await call("send_customer_report", { job_id: job, channel: "email" });
      expect(req.isError, JSON.stringify(req.body)).toBe(false);
      await admin.query("UPDATE jobs SET title = 'Shed door and frame' WHERE id = $1", [job]);
      const emailsBefore = delivery.emails.length;
      const out = await approve(req.body.approval_id);
      expect(out.isError).toBe(true);
      expect(out.body.error).toBe("It changed since the request; ask again");
      expect(delivery.emails.length).toBe(emailsBefore);
      expect((await admin.query("SELECT count(*)::int AS n FROM portal_job_updates WHERE job_id = $1", [job])).rows[0].n).toBe(0);
    });

    it("search_everything finds a customer by phone digits and a work order by title", async () => {
      await admin.query("UPDATE clients SET phone = '(603) 555-0142' WHERE id = $1", [clientA]);
      const byPhone = await call("search_everything", { query: "555-0142" });
      expect(byPhone.body.hits).toContainEqual(expect.objectContaining({ kind: "customer", id: clientA }));
      const byTitle = await call("search_everything", { query: "porch reb", kinds: ["work_order"] });
      expect(byTitle.isError, JSON.stringify(byTitle.body)).toBe(false);
      expect(byTitle.body.hits.map((h: { id: string }) => h.id)).toContain(wos[0]);
      expect(byTitle.body.hits.every((h: { kind: string }) => h.kind === "work_order")).toBe(true);
    });
  });

  describe("vehicle history and visit corrections (TASK-272)", () => {
    const fx: Record<string, string> = {};
    beforeAll(async () => {
      fx.client = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Vic Van') RETURNING id", [accountA]);
      fx.prop = await one(
        "INSERT INTO properties (account_id, client_id, address, latitude, longitude) VALUES ($1, $2, '12 Elm St', 42.8, -71.3) RETURNING id",
        [accountA, fx.client],
      );
      fx.irving = await one("INSERT INTO properties (account_id, client_id, address) VALUES ($1, $2, '49 Irving') RETURNING id", [accountA, fx.client]);
      fx.jobOld = await one("INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'Elm duplicate', $4) RETURNING id", [accountA, fx.client, fx.prop, ownerA]);
      fx.jobNew = await one("INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'Elm railings', $4) RETURNING id", [accountA, fx.client, fx.prop, ownerA]);
      fx.wo = await one("INSERT INTO work_orders (account_id, client_id, job_id, title, status, created_by) VALUES ($1, $2, $3, 'Elm plan', 'ready', $4) RETURNING id", [accountA, fx.client, fx.jobOld, ownerA]);
      fx.woNew = await one("INSERT INTO work_orders (account_id, client_id, job_id, title, status, created_by) VALUES ($1, $2, $3, 'Railings plan', 'ready', $4) RETURNING id", [accountA, fx.client, fx.jobNew, ownerA]);
      // Recorded wrong: no arrival, departure at 3 pm ET (the closeout tap), on the duplicate job.
      fx.visit = await one(
        `INSERT INTO visits (account_id, job_id, work_order_id, assigned_user_id, visit_type, status, scheduled_start, scheduled_end, completed_at)
         VALUES ($1, $2, $3, $4, 'standard', 'completed', '2026-11-20T14:00:00Z', '2026-11-20T17:00:00Z', '2026-11-20T20:00:00Z') RETURNING id`,
        [accountA, fx.jobOld, fx.wo, ownerA],
      );
      fx.invoice = await one(
        "INSERT INTO invoices (account_id, client_id, job_id, source_visit_id, invoice_number, created_by, invoice_kind, status) VALUES ($1, $2, $3, $4, $5, $6, 'standard', 'draft') RETURNING id",
        [accountA, fx.client, fx.jobOld, fx.visit, `INV-V-${randomUUID().slice(0, 6)}`, ownerA],
      );
      fx.entry = await one(
        `INSERT INTO activity_entries (account_id, activity_type, category, started_at, ended_at, entity_type, entity_id, labor_bucket)
         VALUES ($1, 'job_work', 'revenue', '2026-11-20T13:15:00Z', '2026-11-20T16:30:00Z', 'visit', $2, 'billable') RETURNING id`,
        [accountA, fx.visit],
      );
      await admin.query(
        `INSERT INTO location_segments (account_id, segment_date, kind, started_at, ended_at, place_label, zone, latitude, longitude, distance_meters, is_likely_noise)
         VALUES ($1, '2026-11-20', 'drive', '2026-11-20T12:40:00Z', '2026-11-20T13:08:00Z', NULL, NULL, NULL, NULL, 19312, false),
                ($1, '2026-11-20', 'stop', '2026-11-20T13:10:00Z', '2026-11-20T16:40:00Z', '12 Elm St', NULL, 42.80002, -71.30001, NULL, false),
                ($1, '2026-11-20', 'stop', '2026-11-20T17:00:00Z', '2026-11-20T18:00:00Z', 'Home', 'home', 42.9, -71.4, NULL, false),
                ($1, '2026-11-20', 'stop', '2026-11-20T19:00:00Z', '2026-11-20T19:02:00Z', '12 Elm St', NULL, 42.8, -71.3, NULL, true),
                ($1, '2026-11-20', 'stop', '2026-11-20T20:10:00Z', '2026-11-20T21:00:00Z', '49 Irving St, Derry, NH 03038, USA', NULL, 42.88, -71.32, NULL, false),
                ($1, '2026-11-21', 'stop', '2026-11-21T14:00:00Z', '2026-11-21T15:00:00Z', '12 Elm St', NULL, 42.8, -71.3, NULL, false)`,
        [accountA],
      );
    });

    it("get_vehicle_history finds the van's stop at the visit's property and suggests the real arrival and departure", async () => {
      const out = await call("get_vehicle_history", { visit_id: fx.visit });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      expect(out.body.from).toBe("2026-11-20");
      expect(out.body.hidden_private_segments).toBe(1);
      expect(out.body.timeline.map((t: { kind: string }) => t.kind)).toEqual(["drive", "stop", "stop"]);
      // No coordinates on file for 49 Irving: matched by house number and street.
      expect(out.body.timeline[2].near).toMatchObject({ property_id: fx.irving, matched_by: "address" });
      expect(out.body.timeline[0]).toMatchObject({ miles: 12, minutes: 28 });
      expect(out.body.timeline[1].near).toMatchObject({ property_id: fx.prop, client_name: "Vic Van", matched_by: "location", inside_geofence: true });
      expect(out.body.visit).toMatchObject({ recorded_arrived_at: null, recorded_departed_at: "2026-11-20T20:00:00.000Z" });
      expect(out.body.suggestion).toMatchObject({ found: true, arrived_at: "2026-11-20T13:10:00.000Z", departed_at: "2026-11-20T16:40:00.000Z", stops: 1 });
      expect(out.body.visits.map((v: { visit_id: string }) => v.visit_id)).toContain(fx.visit);
      // A wider range still suggests only from the visit's own day.
      const wide = await call("get_vehicle_history", { visit_id: fx.visit, date: "2026-11-20", to_date: "2026-11-21" });
      expect(wide.body.suggestion).toMatchObject({ arrived_at: "2026-11-20T13:10:00.000Z", departed_at: "2026-11-20T16:40:00.000Z", stops: 1 });
      const noisy = await call("get_vehicle_history", { date: "2026-11-20", include_noise: true, include_drives: false });
      expect(noisy.body.timeline.map((t: { kind: string }) => t.kind)).toEqual(["stop", "stop", "stop"]);
    });

    it("reassign_visit records the actual times and moves the visit to the right job; invoices, payments' source and time entries are untouched", async () => {
      const entryBefore = (await admin.query("SELECT entity_type, entity_id, started_at, ended_at FROM activity_entries WHERE id = $1", [fx.entry])).rows[0];
      const out = await call("reassign_visit", {
        visit_id: fx.visit, job_id: fx.jobNew,
        arrived_at: "2026-11-20T08:10:00-05:00", departed_at: "2026-11-20T11:40:00-05:00",
        reason: "Van stop 8:10-11:40 at 12 Elm St; visit was filed on the duplicate job",
      });
      expect(out.isError, JSON.stringify(out.body)).toBe(false);
      expect(out.body.changes).toEqual({
        job_id: { from: fx.jobOld, to: fx.jobNew },
        work_order_id: { from: fx.wo, to: fx.woNew },
        arrived_at: { from: null, to: "2026-11-20T13:10:00.000Z" },
        departed_at: { from: "2026-11-20T20:00:00.000Z", to: "2026-11-20T16:40:00.000Z" },
      });
      expect(out.body.left_unchanged).toMatchObject({ invoices: 1, invoices_other_job: 1, time_entries: 1 });
      expect(out.body.notes.join(" ")).toMatch(/invoice\(s\) made from this visit stay on their own job/);

      const v = (await admin.query("SELECT job_id, work_order_id, status, arrived_at, completed_at FROM visits WHERE id = $1", [fx.visit])).rows[0];
      expect(v).toMatchObject({ job_id: fx.jobNew, work_order_id: fx.woNew, status: "completed" });
      expect(v.arrived_at.toISOString()).toBe("2026-11-20T13:10:00.000Z");
      expect(v.completed_at.toISOString()).toBe("2026-11-20T16:40:00.000Z");
      const inv = (await admin.query("SELECT job_id, source_visit_id FROM invoices WHERE id = $1", [fx.invoice])).rows[0];
      expect(inv).toEqual({ job_id: fx.jobOld, source_visit_id: fx.visit });
      expect((await admin.query("SELECT entity_type, entity_id, started_at, ended_at FROM activity_entries WHERE id = $1", [fx.entry])).rows[0]).toEqual(entryBefore);

      const audit = (await auditRows("visit", fx.visit)).filter((r) => r.new_value?.action === "reassign");
      expectAttributed(audit);
      expect(audit[0].new_value.reason).toMatch(/duplicate job/);

      const again = await call("reassign_visit", { visit_id: fx.visit, job_id: fx.jobNew, reason: "same again" });
      expect(again.body).toMatchObject({ changes: {}, note: expect.stringMatching(/nothing changed/) });
    });

    it("reassign_visit refuses impossible corrections and changes nothing", async () => {
      const scheduled = await one(
        `INSERT INTO visits (account_id, job_id, visit_type, status, scheduled_start, scheduled_end)
         VALUES ($1, $2, 'sales_walkthrough', 'scheduled', now() + interval '1 day', now() + interval '1 day 2 hours') RETURNING id`,
        [accountA, fx.jobNew],
      );
      const noWo = await one("INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'No plan yet', $3) RETURNING id", [accountA, fx.client, ownerA]);
      const cases: Array<[Record<string, unknown>, RegExp]> = [
        [{ visit_id: fx.visit, arrived_at: "2026-11-20T12:00:00-05:00", departed_at: "2026-11-20T11:00:00-05:00" }, /Arrival must be before departure/],
        [{ visit_id: fx.visit, departed_at: "2099-01-01T00:00:00Z" }, /can't be in the future/],
        [{ visit_id: scheduled, arrived_at: "2026-11-20T08:00:00-05:00" }, /only a visit that was on site/],
        [{ visit_id: fx.visit, work_order_id: fx.wo }, /different job/],
        [{ visit_id: fx.visit, job_id: randomUUID() }, /Job not found/],
        [{ visit_id: fx.visit, job_id: noWo }, /has no work order/],
        [{ visit_id: fx.visit, work_order_id: null }, /must stay on a work order/],
        [{ visit_id: scheduled, work_order_id: fx.woNew }, /has no work order/],
      ];
      const before = (await admin.query("SELECT job_id, work_order_id, arrived_at, completed_at FROM visits WHERE id = $1", [fx.visit])).rows[0];
      for (const [args, message] of cases) {
        const out = await call("reassign_visit", { ...args, reason: "test refusal" });
        expect(out.isError, JSON.stringify(args)).toBe(true);
        expect(out.body.error).toMatch(message);
      }
      expect((await admin.query("SELECT job_id, work_order_id, arrived_at, completed_at FROM visits WHERE id = $1", [fx.visit])).rows[0]).toEqual(before);
    });
  });

  describe("texting customers (TASK-273)", () => {
    const clearHourWindow = () =>
      admin.query("UPDATE approval_requests SET created_at = created_at - interval '2 hours' WHERE account_id = $1", [accountA]);
    const approve = (approvalId: string) => call("approve_request", { approval_id: approvalId, code: codeFor(approvalId) });
    const fx: Record<string, string> = {};
    beforeAll(async () => {
      await clearHourWindow();
      delivery.gateway = true;
      delivery.smsOk = true;
      fx.texter = await one(
        "INSERT INTO clients (account_id, name, phone, sms_consent, sms_consent_source) VALUES ($1, 'Tess Texter', '+16035550142', true, 'portal') RETURNING id",
        [accountA],
      );
      fx.never = await one("INSERT INTO clients (account_id, name, phone) VALUES ($1, 'Nora Never', '+16035550143') RETURNING id", [accountA]);
      fx.stopped = await one(
        "INSERT INTO clients (account_id, name, phone, sms_consent, sms_consent_source, sms_consent_at) VALUES ($1, 'Stu Stopped', '+16035550144', false, 'sms_stop', now()) RETURNING id",
        [accountA],
      );
      fx.job = await one("INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'Tess gutters', $3) RETURNING id", [accountA, fx.texter, ownerA]);
      fx.invoice = await one(
        "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status, total_cents, paid_cents) VALUES ($1, $2, $3, $4, $5, 'standard', 'sent', 42500, 10000) RETURNING id",
        [accountA, fx.texter, fx.job, `INV-T-${randomUUID().slice(0, 6)}`, ownerA],
      );
      fx.job2 = await one("INSERT INTO jobs (account_id, client_id, title, created_by) VALUES ($1, $2, 'Tess fence', $3) RETURNING id", [accountA, fx.texter, ownerA]);
      fx.draft = await one(
        "INSERT INTO invoices (account_id, client_id, job_id, invoice_number, created_by, invoice_kind, status) VALUES ($1, $2, $3, $4, $5, 'standard', 'draft') RETURNING id",
        [accountA, fx.texter, fx.job2, `INV-D-${randomUUID().slice(0, 6)}`, ownerA],
      );
    });
    afterAll(async () => {
      delivery.gateway = false;
      delivery.smsOk = false;
      await clearHourWindow();
    });

    it("reply_to_customer: refused without consent or after STOP; the push shows the whole text; sends once approved", async () => {
      const never = await call("reply_to_customer", { client_id: fx.never, message: "Hi Nora" });
      expect(never.body.error).toMatch(/hasn't agreed to texts/);
      const stopped = await call("reply_to_customer", { client_id: fx.stopped, message: "Hi Stu" });
      expect(stopped.body.error).toMatch(/opted out of texts \(STOP\)/);
      const long = await call("reply_to_customer", { client_id: fx.texter, message: "x".repeat(400), ask_marketing_consent: true });
      expect(long.body.error).toMatch(/keep it under 480/);

      const message = "Hi Tess, we can be there Thursday between 8 and 10 to clear the gutters and check the downspouts. Does that work?";
      const req = await call("reply_to_customer", { client_id: fx.texter, message, job_id: fx.job });
      expect(req.body.status, JSON.stringify(req.body)).toBe("awaiting_approval");
      const push = [...pushed.calls].reverse().find((c) => c.input.approvalId === req.body.approval_id)!;
      expect(push.input.body).toContain(message);
      expect(push.input.body).toMatch(/^To Tess Texter \(603\) 555-0142: /);
      const sentBefore = delivery.texts;
      const done = await approve(req.body.approval_id);
      expect(done.isError, JSON.stringify(done.body)).toBe(false);
      expect(delivery.texts).toBe(sentBefore + 1);
      expect(delivery.lastText).toEqual({ phone: "+16035550142", message });
      textSends.push(fx.texter);
    });

    it("reply_to_customer: a STOP after the request is filed blocks the approved text", async () => {
      const req = await call("reply_to_customer", { client_id: fx.texter, message: "Quick question about the gate" });
      await admin.query("UPDATE clients SET sms_consent = false, sms_consent_source = 'sms_stop' WHERE id = $1", [fx.texter]);
      const sentBefore = delivery.texts;
      const refused = await approve(req.body.approval_id);
      expect(refused.isError).toBe(true);
      expect(refused.body.error).toMatch(/changed since the request|opted out/);
      expect(delivery.texts).toBe(sentBefore);
      await admin.query("UPDATE clients SET sms_consent = true, sms_consent_source = 'portal' WHERE id = $1", [fx.texter]);
    });

    it("reply_to_customer can ask for marketing consent; refused once they've agreed", async () => {
      const req = await call("reply_to_customer", { client_id: fx.texter, message: "Thanks for having us!", ask_marketing_consent: true });
      const push = [...pushed.calls].reverse().find((c) => c.input.approvalId === req.body.approval_id)!;
      expect(push.input.body).toMatch(/Thanks for having us! Want occasional offers .* Reply YES/);
      await call("deny_request", { approval_id: req.body.approval_id });
      await admin.query("UPDATE clients SET marketing_consent = true WHERE id = $1", [fx.texter]);
      const again = await call("reply_to_customer", { client_id: fx.texter, message: "Hi", ask_marketing_consent: true });
      expect(again.body.error).toMatch(/already agreed/);
      await admin.query("UPDATE clients SET marketing_consent = false WHERE id = $1", [fx.texter]);
    });

    it("send_billing_text: amount due and pay link in the push; refused for a draft; a payment after the request blocks it", async () => {
      const draft = await call("send_billing_text", { invoice_id: fx.draft });
      expect(draft.body.error).toMatch(/hasn't been sent yet/);

      const req = await call("send_billing_text", { invoice_id: fx.invoice, message: "Hi Tess, just a nudge on the gutter job." });
      expect(req.body.status, JSON.stringify(req.body)).toBe("awaiting_approval");
      const push = [...pushed.calls].reverse().find((c) => c.input.approvalId === req.body.approval_id)!;
      expect(push.input.body).toMatch(/Hi Tess, just a nudge on the gutter job\. Invoice INV-T-\w+: \$325\.00 due\. View and pay: \S+\/portal\/invoices\/[0-9a-f-]+ Reply STOP to opt out\./);
      const sentBefore = delivery.texts;
      const done = await approve(req.body.approval_id);
      expect(done.isError, JSON.stringify(done.body)).toBe(false);
      textSends.push(fx.texter);
      expect(delivery.texts).toBe(sentBefore + 1);
      const logged = (await admin.query("SELECT job_id FROM communications_log WHERE account_id = $1 AND client_id = $2 ORDER BY created_at DESC LIMIT 1", [accountA, fx.texter])).rows;
      expect(logged.length === 0 || logged[0].job_id === fx.job).toBe(true);

      const req2 = await call("send_billing_text", { invoice_id: fx.invoice });
      await admin.query("UPDATE invoices SET paid_cents = 42500, updated_at = now() + interval '1 second' WHERE id = $1", [fx.invoice]);
      const refused = await approve(req2.body.approval_id);
      expect(refused.isError).toBe(true);
      expect(delivery.texts).toBe(sentBefore + 1);
      const nothing = await call("send_billing_text", { invoice_id: fx.invoice });
      expect(nothing.body.error).toMatch(/Nothing is due/);
    });
  });

  describe("expense tools", () => {
    const ex: Record<string, string> = {};

    it("create_expense adds an expense through POST /api/v1/expenses", async () => {
      const r = await call("create_expense", {
        vendor_name: "Home Depot", category: "materials", amount_cents: 8412, expense_date: "2026-12-03", job_id: fx.jobWork, notes: "screws",
      });
      expect(r.isError).toBe(false);
      expect(r.body.expense).toMatchObject({
        id: expect.stringMatching(UUID), vendor_name: "Home Depot", category: "materials",
        amount: { cents: 8412, formatted: "$84.12" }, expense_date: "2026-12-03", job_id: fx.jobWork, job_title: "Deck",
      });
      ex.main = r.body.expense.id;
      expectAttributed(await auditRows("expense", ex.main));
    });

    it("get_expense and list_expenses read it back, with filters", async () => {
      const g = await call("get_expense", { expense_id: ex.main });
      expect(g.isError).toBe(false);
      expect(g.body.expense).toMatchObject({ id: ex.main, vendor_name: "Home Depot", amount: { cents: 8412 }, notes: "screws" });
      expect((await call("get_expense", { expense_id: randomUUID() })).isError).toBe(true);

      const l = await call("list_expenses", { job_id: fx.jobWork, category: "materials", since: "2026-12-01", limit: 10 });
      expect(l.isError).toBe(false);
      expect(l.body.expenses.map((e: { id: string }) => e.id)).toEqual([ex.main]);
      const none = await call("list_expenses", { since: "2026-12-04" });
      expect(none.body.expenses.map((e: { id: string }) => e.id)).not.toContain(ex.main);
      expect((await call("list_expenses", { category: "fuel", job_id: fx.jobWork })).body.expenses).toEqual([]);
    });

    it("update_expense edits through PATCH; an empty edit is refused", async () => {
      const r = await call("update_expense", { expense_id: ex.main, amount_cents: 9000, notes: null, billable: false });
      expect(r.isError).toBe(false);
      expect(r.body.expense).toMatchObject({ amount: { cents: 9000, formatted: "$90.00" }, notes: null });
      expect((await call("update_expense", { expense_id: ex.main })).isError).toBe(true);
      expect((await call("update_expense", { expense_id: ex.main, amount_cents: 8412 })).isError).toBe(false);
    });

    it("set_expense_lines replaces the receipt lines through PUT", async () => {
      const r = await call("set_expense_lines", {
        expense_id: ex.main,
        line_items: [{ name: "Deck screws", quantity: 2, unit_cost_cents: 3000 }, { name: "Brackets", unit_cost_cents: 2412 }],
      });
      expect(r.isError).toBe(false);
      expect(r.body.line_items).toHaveLength(2);
      expect(r.body.line_items[0]).toMatchObject({ name: "Deck screws", quantity: 2, unit_cost: { cents: 3000 } });
      const again = await call("set_expense_lines", { expense_id: ex.main, line_items: [{ name: "Only one", unit_cost_cents: 8412 }] });
      expect(again.body.line_items).toHaveLength(1);
      const n = (await admin.query("SELECT count(*) FROM expense_line_items WHERE expense_id = $1", [ex.main])).rows[0].count;
      expect(Number(n)).toBe(1);
    });

    it("delete_expense files an approval and leaves the expense; approving on the screen deletes it", async () => {
      const r = await call("delete_expense", { expense_id: ex.main });
      expect(r.isError).toBe(false);
      expect(r.body).toMatchObject({ status: "awaiting_approval", summary: "Delete expense $84.12" });
      const filed = (await admin.query(
        "SELECT risk, entity_type, entity_id, summary_body FROM approval_requests WHERE id = $1", [r.body.approval_id],
      )).rows[0];
      expect(filed).toEqual({
        risk: "delete", entity_type: "expense", entity_id: ex.main,
        summary_body: "Home Depot · 2026-12-03 · Deck · permanent",
      });
      expect((await admin.query("SELECT 1 FROM expenses WHERE id = $1", [ex.main])).rowCount).toBe(1);

      cookieSession.token = await createSession({ userId: ownerA, accountId: accountA, role: "owner" });
      cookieSession.once = true;
      const res = await APPROVE_POST(
        new NextRequest(`http://localhost/api/v1/approvals/${r.body.approval_id}/approve`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ via: "screen" }),
        }),
      );
      cookieSession.token = undefined;
      expect(res.status).toBe(200);
      expect((await res.json()).data).toMatchObject({ status: "approved", error: null });
      expect((await admin.query("SELECT 1 FROM expenses WHERE id = $1", [ex.main])).rowCount).toBe(0);
    });

    it("an expense edit landing after the approval check is refused by the DELETE route under its lock: nothing deleted", async () => {
      const created = await call("create_expense", {
        vendor_name: "Lowes", category: "materials", amount_cents: 1999, expense_date: "2026-12-04",
      });
      const id = created.body.expense.id;
      const r = await call("delete_expense", { expense_id: id });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
      Object.assign(beforeRoute, {
        path: new RegExp(`^/api/v1/expenses/${id}$`),
        fn: () => admin.query("UPDATE expenses SET amount_cents = 2999, updated_at = now() + interval '1 second' WHERE id = $1", [id]),
      });
      const out = await call("approve_request", { approval_id: r.body.approval_id, code: codeFor(r.body.approval_id) });
      expect(out.isError).toBe(false);
      expect(out.body.approval).toMatchObject({ status: "failed", error: "It changed since the request; ask again" });
      expect(internalCalls.filter((c) => c.method === "DELETE" && c.path === `/api/v1/expenses/${id}`)).toHaveLength(1);
      expect((await admin.query("SELECT amount_cents FROM expenses WHERE id = $1", [id])).rows).toEqual([{ amount_cents: 2999 }]);
    });

    it("delete_expense for a missing expense is refused and files nothing", async () => {
      const n = Number((await admin.query("SELECT count(*) FROM approval_requests WHERE account_id = $1", [accountA])).rows[0].count);
      const r = await call("delete_expense", { expense_id: randomUUID() });
      expect(r.isError).toBe(true);
      expect(r.body.error).toBe("Expense not found");
      expect(Number((await admin.query("SELECT count(*) FROM approval_requests WHERE account_id = $1", [accountA])).rows[0].count)).toBe(n);
    });

    it("dovetails-os still sees exactly its 27 tools; claude sees the expense tools", async () => {
      expect(await listToolNames("dovetails-os")).toHaveLength(27);
      expect(await listToolNames(CLIENT)).toEqual(
        expect.arrayContaining(["list_expenses", "get_expense", "create_expense", "update_expense", "set_expense_lines", "delete_expense"]),
      );
    });
  });

  it("every loopback call carried the caller's client name; the only sends were approved invoices, estimates, job reports and texts", () => {
    expect(internalCalls.length).toBeGreaterThan(8);
    const sends = internalCalls.filter((c) => /send|sms|email|portal|outbox|customer-report/.test(c.path) && !/\/sms$/.test(c.path));
    // TASK-273: two approved texts reached the texting route (a reply and a billing text);
    // the two whose customer or invoice changed after the request were refused before it.
    expect(internalCalls.filter((c) => /\/sms$/.test(c.path)).map((c) => c.path)).toEqual(textSends.map((id) => `/api/v1/clients/${id}/sms`));
    expect(textSends).toHaveLength(2);
    // inv.raced reached the route after approval and was refused there (409, nothing sent).
    expect(sends.map((c) => c.path)).toEqual([
      `/api/v1/invoices/${inv.sent}/send`, `/api/v1/invoices/${inv.raced}/send`, `/api/v1/invoices/${inv.logged}/send`,
      ...estimateSends.map((id) => `/api/v1/estimates/${id}/send`),
      ...reportSends.map((id) => `/api/v1/jobs/${id}/customer-report`),
    ]);
    expect(estimateSends).toHaveLength(2);
    for (const c of internalCalls) {
      expect(c.client).toBe(CLIENT);
      expect(c.path).toMatch(/^\/api\/v1\//);
    }
  });
});
