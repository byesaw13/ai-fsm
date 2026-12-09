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
const cookieSession = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "fsm_session" && cookieSession.token ? { value: cookieSession.token } : undefined),
  }),
  headers: async () => new Headers(),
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

import { POST as MCP_POST } from "../../../app/api/mcp/route";
import { POST as ESTIMATES_POST } from "../../../app/api/v1/estimates/route";
import { GET as ESTIMATE_GET, PATCH as ESTIMATE_PATCH } from "../../../app/api/v1/estimates/[id]/route";
import { POST as VISITS_POST } from "../../../app/api/v1/jobs/[id]/visits/route";
import { POST as BULK_VISITS_POST } from "../../../app/api/v1/jobs/[id]/visits/bulk/route";
import { PATCH as PRICING_PATCH } from "../../../app/api/v1/pricing/settings/route";
import { PATCH as PRICE_BOOK_PATCH } from "../../../app/api/v1/price-book/[id]/route";
import { POST as ACTION_ITEMS_POST } from "../../../app/api/v1/action-items/route";
import { POST as NOTES_POST } from "../../../app/api/v1/properties/[id]/notes/route";
import { GET as APPROVALS_GET } from "../../../app/api/v1/approvals/route";
import { GET as APPROVAL_GET } from "../../../app/api/v1/approvals/[id]/route";
import { POST as APPROVE_POST } from "../../../app/api/v1/approvals/[id]/approve/route";
import { POST as DENY_POST } from "../../../app/api/v1/approvals/[id]/deny/route";
import { POST as RELEASE_NOTICES_POST } from "../../../app/api/v1/visits/[id]/release-notices/route";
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
  ["POST", /^\/api\/v1\/jobs\/[^/]+\/visits$/, VISITS_POST],
  ["PATCH", /^\/api\/v1\/pricing\/settings$/, PRICING_PATCH],
  ["PATCH", /^\/api\/v1\/price-book\/[^/]+$/, PRICE_BOOK_PATCH],
  ["POST", /^\/api\/v1\/properties\/[^/]+\/notes$/, NOTES_POST],
  ["POST", /^\/api\/v1\/action-items$/, ACTION_ITEMS_POST],
  ["GET", /^\/api\/v1\/approvals$/, APPROVALS_GET],
  ["GET", /^\/api\/v1\/approvals\/[^/]+$/, APPROVAL_GET],
  ["POST", /^\/api\/v1\/approvals\/[^/]+\/approve$/, APPROVE_POST],
  ["POST", /^\/api\/v1\/approvals\/[^/]+\/deny$/, DENY_POST],
];

/** Every loopback request a write tool made (method, path, client header). */
const internalCalls: Array<{ method: string; path: string; client: string | null }> = [];

/** When set, the next loopback call answers this 5xx instead of running the route. */
const loopbackFault = { status: 0 };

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
  internalCalls.push({ method: req.method, path: req.nextUrl.pathname, client: req.headers.get("x-mcp-client") });
  const route = ROUTES.find(([m, re]) => m === req.method && re.test(req.nextUrl.pathname));
  if (!route) return Response.json({ error: { message: "no such route in test" } }, { status: 404 });
  return route[2](req);
}

/** The MCP client's HTTP calls go straight into the /api/mcp handler. */
const mcpFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  MCP_POST(new Request(input, init));

async function connect(clientName: string) {
  const client = new Client({ name: "write-it", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_MCP), {
      fetch: mcpFetch,
      requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-mcp-client": clientName } },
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
    for (const t of ["communications_log", "audit_log", "workflow_events", "attention_events", "property_notes"]) {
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

  it("every loopback call carried the caller's client name and none reached a send path", () => {
    expect(internalCalls.length).toBeGreaterThan(8);
    for (const c of internalCalls) {
      expect(c.client).toBe(CLIENT);
      expect(c.path).toMatch(/^\/api\/v1\//);
      expect(c.path).not.toMatch(/send|sms|email|portal|outbox/);
    }
  });
});
