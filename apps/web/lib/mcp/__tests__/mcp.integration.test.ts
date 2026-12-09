/**
 * Integration tests for the /api/mcp front desk (TASK-261 step 2).
 *
 * Restored from the deleted services/mcp suite (0e17058a^) and pointed at the
 * Next route handler. Runs as the restricted ai_fsm_web role, so RLS is real.
 * An MCP SDK client talks to the route handler through an in-process fetch.
 *
 * Needs TEST_DATABASE_URL (seeding, superuser) and TEST_RUNTIME_DATABASE_URL
 * (ai_fsm_web); skipped when either is unset.
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

vi.mock("../../env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL }),
}));
// The real OAuth verifier is covered in oauth.integration.test.ts; here a
// double rejects every token (standing in for a revoked one) unless a test
// makes it return a session.
const { verifyAccessToken } = vi.hoisted(() => ({
  verifyAccessToken: vi.fn(async (_token: string, _traceId: string): Promise<AuthSession | null> => null),
}));
vi.mock("../access-token", () => ({ verifyAccessToken }));
// draft_estimate's model call is faked; everything around it (catalog reads, pricing) is real.
const { draftEstimate } = vi.hoisted(() => ({ draftEstimate: vi.fn() }));
vi.mock("../../estimates/ai-draft", () => ({ draftEstimate }));

import type { AuthSession } from "../../auth/middleware";
import { DELETE, GET, POST } from "../../../app/api/mcp/route";
import { getPool } from "../../db";
import { authenticateMcp } from "../auth";
import { withReadOnlySession } from "../server";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("mcp integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

const URL_MCP = "http://localhost/api/mcp";
const TOKEN = "mcp-integration-token-0123456789-abcdef";

const EXPECTED_TOOLS = [
  "add_note",
  "set_owner_adjustment",
  "book_visit",
  "create_draft_estimate",
  "draft_estimate",
  "events_since",
  "get_client_communications",
  "get_client_summary",
  "get_daily_operations_log",
  "get_invoice_status",
  "get_job_summary",
  "get_pricing_settings",
  "get_property_history",
  "get_recent_payments",
  "get_visit",
  "list_open_estimates",
  "list_unpaid_invoices",
  "list_visits",
  "notify_owner",
  "price_estimate",
  "search_clients",
  "search_job_outcomes",
  "search_materials_price_book",
  "search_price_book",
  "update_estimate_lines",
  "update_price_book_item",
  "update_pricing_setting",
];
const WRITE_TOOLS = new Set([
  "add_note", "set_owner_adjustment", "book_visit", "create_draft_estimate",
  "update_estimate_lines", "update_price_book_item", "update_pricing_setting",
]);

/** Route the SDK client's HTTP calls straight into the route handlers. */
const routeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const req = new Request(input, init);
  if (req.method === "POST") return POST(req);
  if (req.method === "GET") return GET(req);
  if (req.method === "DELETE") return DELETE(req);
  return new Response(null, { status: 405 });
};

async function connect(headers: Record<string, string>): Promise<Client> {
  const client = new Client({ name: "mcp-it", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(URL_MCP), {
    fetch: routeFetch,
    requestInit: { headers },
  });
  await client.connect(transport);
  return client;
}

function rpc(headers: Record<string, string>): Request {
  return new Request(URL_MCP, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

function textOf(result: unknown): unknown {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0].text);
}

describe.skipIf(!enabled)("/api/mcp as the restricted ai_fsm_web role", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const accountA = randomUUID();
  const accountB = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const emailA = `mcp-a-${randomUUID()}@test.invalid`;
  let kimA: string;
  let kimB: string;
  let propA: string;
  let visitWalk: string;
  let visitB: string;
  let poplarA: string;
  let poplarB: string;
  const auth = { authorization: `Bearer ${TOKEN}` };

  beforeAll(async () => {
    for (const [acct, owner, email] of [
      [accountA, ownerA, emailA],
      [accountB, ownerB, `mcp-b-${randomUUID()}@test.invalid`],
    ]) {
      await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'MCP IT')", [acct]);
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, 'MCP owner', 'x', 'owner')`,
        [owner, acct, email],
      );
    }
    kimA = (
      await admin.query<{ id: string }>(
        "INSERT INTO clients (account_id, name) VALUES ($1, 'Kim Alpha') RETURNING id",
        [accountA],
      )
    ).rows[0].id;
    kimB = (
      await admin.query<{ id: string }>(
        "INSERT INTO clients (account_id, name) VALUES ($1, 'Kim Beta') RETURNING id",
        [accountB],
      )
    ).rows[0].id;
    const one = async (sql: string, params: unknown[]) => (await admin.query<{ id: string }>(sql, params)).rows[0].id;
    propA = await one(
      "INSERT INTO properties (account_id, client_id, address, city) VALUES ($1, $2, '12 Elm St', 'Boston') RETURNING id",
      [accountA, kimA],
    );
    const jobA = await one(
      "INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'Kitchen refresh', $4) RETURNING id",
      [accountA, kimA, propA, ownerA],
    );
    visitWalk = await one(
      `INSERT INTO visits (account_id, job_id, visit_type, scheduled_start, scheduled_end)
       VALUES ($1, $2, 'sales_walkthrough', now(), now() + interval '1 hour') RETURNING id`,
      [accountA, jobA],
    );
    await admin.query(
      `INSERT INTO site_visit_assessments (visit_id, account_id, rooms, scope_notes, total_sqft)
       VALUES ($1, $2, $3::jsonb, 'Paint all rooms', 320)`,
      [visitWalk, accountA, JSON.stringify([{ name: "Kitchen", length_ft: 14, width_ft: 12, height_ft: 8 }])],
    );
    await admin.query(
      `INSERT INTO visit_checklist_items (account_id, visit_id, section, item_key, label, disposition)
       VALUES ($1, $2, 'safety', 'ppe', 'PPE on', 'ok')`,
      [accountA, visitWalk],
    );
    await admin.query(
      `INSERT INTO visit_media (account_id, visit_id, category, filename, original_name, mime_type, size_bytes, created_by)
       VALUES ($1, $2, 'assessment', 'abc.jpg', 'kitchen.jpg', 'image/jpeg', 1234, $3)`,
      [accountA, visitWalk, ownerA],
    );
    await admin.query(
      `INSERT INTO communications_log (account_id, client_id, channel, direction, outcome, body_preview, created_at)
       VALUES ($1, $2, 'sms', 'inbound', 'received', 'old text', now() - interval '2 days'),
              ($1, $2, 'sms', 'outbound', 'sent', 'new text', now()),
              ($3, $4, 'sms', 'outbound', 'sent', 'other account', now())`,
      [accountA, kimA, accountB, kimB],
    );
    const propB = await one(
      "INSERT INTO properties (account_id, client_id, address) VALUES ($1, $2, '99 Other Rd') RETURNING id",
      [accountB, kimB],
    );
    const jobB = await one(
      "INSERT INTO jobs (account_id, client_id, property_id, title, created_by) VALUES ($1, $2, $3, 'B job', $4) RETURNING id",
      [accountB, kimB, propB, ownerB],
    );
    visitB = await one(
      `INSERT INTO visits (account_id, job_id, visit_type, scheduled_start, scheduled_end)
       VALUES ($1, $2, 'sales_walkthrough', now(), now() + interval '1 hour') RETURNING id`,
      [accountB, jobB],
    );
    for (const [acct, name] of [[accountA, "Poplar board 1x6"], [accountB, "Poplar board B-only"]]) {
      const id = await one(
        "INSERT INTO materials_price_book (account_id, name, category, unit, unit_cost_cents) VALUES ($1, $2, 'lumber', 'each', 100) RETURNING id",
        [acct, name],
      );
      if (acct === accountA) poplarA = id;
      else poplarB = id;
      for (const [day, cents] of [["2026-01-01", 1111], ["2026-03-01", 1299]]) {
        await admin.query(
          `INSERT INTO price_observations (account_id, variant_id, kind, observed_on, unit_price_cents, store_family, source_ref, dedupe_key)
           VALUES ($1, $2, 'manual_check', $3, $4, 'other', 'it', $5)`,
          [acct, id, day, cents, `${id}-${day}`],
        );
      }
    }
    await admin.query(
      "INSERT INTO business_pricing_settings (account_id, labor_billing_cents_per_hour) VALUES ($1, 12345)",
      [accountA],
    );
    process.env.DOVETAILS_OS_SERVICE_TOKEN = TOKEN;
    process.env.DOVETAILS_MCP_USER_EMAIL = emailA;
  });

  afterAll(async () => {
    await admin.query("DELETE FROM communications_log WHERE account_id IN ($1, $2)", [accountA, accountB]);
    await admin.query("DELETE FROM accounts WHERE id IN ($1, $2)", [accountA, accountB]);
    await admin.end();
    await getPool().end();
  });

  it("rejects a request with no token: 401 pointing at the protected-resource metadata", async () => {
    const res = await POST(rpc({}));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="http://localhost/.well-known/oauth-protected-resource"',
    );
  });

  it("rejects a wrong token with 401", async () => {
    const res = await POST(rpc({ authorization: "Bearer not-the-service-token-0123456789-xyz" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("rejects GET and DELETE without a token too", async () => {
    expect((await GET(new Request(URL_MCP))).status).toBe(401);
    expect((await DELETE(new Request(URL_MCP, { method: "DELETE" }))).status).toBe(401);
  });

  it("rejects a revoked OAuth access token with 401", async () => {
    verifyAccessToken.mockClear();
    const res = await POST(rpc({ authorization: "Bearer revoked-oauth-access-token" }));
    expect(res.status).toBe(401);
    expect(verifyAccessToken).toHaveBeenCalledWith("revoked-oauth-access-token", expect.any(String));
  });

  it("rejects a verified session with role tech (401)", async () => {
    verifyAccessToken.mockResolvedValueOnce({
      userId: ownerA, accountId: accountA, role: "tech", traceId: randomUUID(), client: "claude",
    });
    expect((await POST(rpc({ authorization: "Bearer oauth-token-for-a-tech" }))).status).toBe(401);
  });

  it("rejects a verified session with no client name (401)", async () => {
    verifyAccessToken.mockResolvedValueOnce({
      userId: ownerA, accountId: accountA, role: "owner", traceId: randomUUID(),
    });
    expect((await POST(rpc({ authorization: "Bearer oauth-token-without-client" }))).status).toBe(401);
  });

  it("service token with an invalid x-mcp-client: 401, and the secret never reaches the OAuth verifier", async () => {
    verifyAccessToken.mockClear();
    const res = await POST(rpc({ ...auth, "x-mcp-client": "Not A Slug!" }));
    expect(res.status).toBe(401);
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it("service token with a misconfigured owner: 503 SERVICE_AUTH_MISCONFIGURED", async () => {
    const saved = process.env.DOVETAILS_MCP_USER_EMAIL;
    process.env.DOVETAILS_MCP_USER_EMAIL = `nobody-${randomUUID()}@test.invalid`;
    try {
      const res = await POST(rpc(auth));
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: { code: "SERVICE_AUTH_MISCONFIGURED" } });
    } finally {
      process.env.DOVETAILS_MCP_USER_EMAIL = saved;
    }
  });

  it("accepts the service token and defaults the client to dovetails-os", async () => {
    const result = await authenticateMcp(new Request(URL_MCP, { headers: auth }));
    expect(result).not.toBeInstanceOf(Response);
    const ok = result as Exclude<typeof result, Response>;
    expect(ok.client).toBe("dovetails-os");
    expect(ok.session).toMatchObject({ userId: ownerA, accountId: accountA, role: "owner", client: "dovetails-os" });
    expect(ok.session.traceId).toMatch(/^[0-9a-f-]{36}$/);

    const named = await authenticateMcp(
      new Request(URL_MCP, { headers: { ...auth, "x-mcp-client": "dovetails-os" } }),
    );
    expect((named as Exclude<typeof named, Response>).client).toBe("dovetails-os");
  });

  it("service token claiming another client (claude): 401, never reaches the OAuth verifier", async () => {
    verifyAccessToken.mockClear();
    const res = await POST(rpc({ ...auth, "x-mcp-client": "claude" }));
    expect(res.status).toBe(401);
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it("service token with x-mcp-client dovetails-os lists exactly the 27 DovetailsOS tools", async () => {
    const client = await connect({ ...auth, "x-mcp-client": "dovetails-os" });
    try {
      expect((await client.listTools()).tools).toHaveLength(27);
    } finally {
      await client.close();
    }
  });

  it("lists the 19 read tools (readOnlyHint), 7 write tools (destructiveHint) and notify_owner", async () => {
    const client = await connect(auth);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
      for (const t of tools) {
        if (t.name === "notify_owner") expect(t.annotations).toMatchObject({ destructiveHint: false, idempotentHint: false });
        else if (WRITE_TOOLS.has(t.name)) expect(t.annotations?.destructiveHint).toBe(true);
        else expect(t.annotations?.readOnlyHint).toBe(true);
      }
    } finally {
      await client.close();
    }
  });

  it("search_clients only returns the owner's account (RLS)", async () => {
    const client = await connect(auth);
    try {
      const result = await client.callTool({ name: "search_clients", arguments: { query: "Kim" } });
      expect(result.isError).toBeFalsy();
      const body = textOf(result) as { count: number; clients: Array<{ id: string; name: string }> };
      expect(body.clients).toEqual([{ id: kimA, name: "Kim Alpha", email: null, phone: null }]);
      expect(body.clients.map((c) => c.id)).not.toContain(kimB);
    } finally {
      await client.close();
    }
  });

  it("returns another account's client as a not-found tool error", async () => {
    const client = await connect(auth);
    try {
      const result = await client.callTool({ name: "get_client_summary", arguments: { client_id: kimB } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toEqual({ error: `No customer found with id ${kimB}`, code: "TOOL_ERROR" });
    } finally {
      await client.close();
    }
  });

  async function call(name: string, args: Record<string, unknown>) {
    const client = await connect(auth);
    try {
      const result = await client.callTool({ name, arguments: args });
      return { isError: !!result.isError, body: textOf(result) as any };
    } finally {
      await client.close();
    }
  }

  it("get_property_history returns the property's jobs and visits, and hides other accounts", async () => {
    const ok = await call("get_property_history", { property_id: propA });
    expect(ok.isError).toBe(false);
    expect(ok.body.properties[0]).toMatchObject({ id: propA, address: "12 Elm St", client_name: "Kim Alpha" });
    expect(ok.body.properties[0].jobs.map((j: any) => j.title)).toEqual(["Kitchen refresh"]);
    expect(ok.body.properties[0].visits.map((v: any) => v.visit_type)).toEqual(["sales_walkthrough"]);
    const byClient = await call("get_property_history", { client_id: kimA });
    expect(byClient.body.count).toBe(1);
    const other = await call("get_property_history", { client_id: kimB });
    expect(other.body.count).toBe(0);
  });

  it("list_visits filters by type and never shows another account's visits", async () => {
    const all = await call("list_visits", { visit_type: "sales_walkthrough" });
    expect(all.body.visits.map((v: any) => v.id)).toEqual([visitWalk]);
    expect(all.body.visits[0]).toMatchObject({ has_assessment: true, client_name: "Kim Alpha" });
    expect((await call("list_visits", { visit_type: "punch_list" })).body.count).toBe(0);
  });

  it("get_visit on a sales_walkthrough returns rooms with dimensions, checklist and media references", async () => {
    const { isError, body } = await call("get_visit", { visit_id: visitWalk });
    expect(isError).toBe(false);
    expect(body.visit.visit_type).toBe("sales_walkthrough");
    expect(body.assessment.rooms).toEqual([{ name: "Kitchen", length_ft: 14, width_ft: 12, height_ft: 8 }]);
    expect(body.assessment.total_sqft).toBe(320);
    expect(body.assessment.photo_count).toBe(1);
    expect(body.checklist_items).toMatchObject([{ section: "safety", label: "PPE on", disposition: "ok" }]);
    expect(body.media).toMatchObject([{ category: "assessment", filename: "abc.jpg", mime_type: "image/jpeg" }]);
    expect(JSON.stringify(body.media)).not.toMatch(/base64|data:/);
  });

  it("get_daily_operations_log buckets a 21:00 America/New_York visit on its own day, not the next UTC day", async () => {
    const job = (
      await admin.query<{ id: string }>(
        "SELECT id FROM jobs WHERE account_id = $1 AND title = 'Kitchen refresh'",
        [accountA],
      )
    ).rows[0].id;
    // 2031-07-15 21:00 EDT == 2031-07-16 01:00 UTC.
    const evening = (
      await admin.query<{ id: string }>(
        `INSERT INTO visits (account_id, job_id, visit_type, scheduled_start, scheduled_end)
         VALUES ($1, $2, 'sales_walkthrough', '2031-07-15 21:00 America/New_York', '2031-07-15 22:00 America/New_York')
         RETURNING id`,
        [accountA, job],
      )
    ).rows[0].id;
    const ids = async (date: string) => {
      const { isError, body } = await call("get_daily_operations_log", { date });
      expect(isError).toBe(false);
      return (body.visits.entries as Array<{ id: string }>).map((v) => v.id);
    };
    expect(await ids("2031-07-15")).toContain(evening);
    expect(await ids("2031-07-16")).not.toContain(evening);
  });

  it("get_visit on another account's visit is a not-found tool error", async () => {
    const r = await call("get_visit", { visit_id: visitB });
    expect(r.isError).toBe(true);
    expect(r.body).toEqual({ error: `No visit found with id ${visitB}`, code: "TOOL_ERROR" });
  });

  it("search_price_book finds shared services with cents", async () => {
    const r = await call("search_price_book", { query: "accent wall", limit: 5 });
    expect(r.body.count).toBeGreaterThan(0);
    expect(r.body.services[0]).toMatchObject({ code: "5001", name: "Accent wall painting" });
    expect(typeof r.body.services[0].price_min.cents).toBe("number");
  });

  it("draft_estimate reads the shared catalog in the read-only session and prices the model's pick", async () => {
    draftEstimate.mockImplementationOnce(async (_d: string, priceBook: Array<{ id: string; code: string; name: string; category: string; default_price_cents: number; unit_type: string; add_on_price_cents: number | null }>) => {
      const pb = priceBook.find((p) => p.code === "5001")!;
      return {
        services: [{
          service_code: pb.code, service_id: pb.id, service_name: pb.name, service_category: pb.category,
          base_price_cents: pb.default_price_cents, unit_type: pb.unit_type, add_on_price_cents: pb.add_on_price_cents,
          scope_values: {}, complexity_factor_keys: [], trade_detected: "painting", detection_reasons: [],
        }],
        notes: "", confidence: "medium", confidence_notes: "", schedule_notes: "", proposal_summary: "Accent wall",
        estimated_measurements: [], specified_materials: [],
        guardrails: { trip_count: "one_trip", difficult_access: false, old_house_risk: false, requires_drying_or_curing: false, coordination_required: false, finish_expectation: "clean" },
      };
    });
    const r = await call("draft_estimate", { description: "Paint one accent wall in the living room" });
    expect(r.isError).toBe(false);
    expect(draftEstimate).toHaveBeenCalledTimes(1);
    expect(r.body.services[0]).toMatchObject({ code: "5001", name: "Accent wall painting" });
    expect(r.body.total.cents).toBeGreaterThan(0);
  });

  it("draft_estimate prices General repair — hourly (1018) at this account's billing rate", async () => {
    draftEstimate.mockImplementationOnce(async (_d: string, priceBook: Array<{ id: string; code: string; name: string; category: string; default_price_cents: number; unit_type: string }>) => {
      const pb = priceBook.find((p) => p.code === "1018")!;
      expect(pb.unit_type).toBe("per_hour");
      return {
        services: [{
          service_code: pb.code, service_id: pb.id, service_name: pb.name, service_category: pb.category,
          base_price_cents: pb.default_price_cents, unit_type: pb.unit_type, add_on_price_cents: null,
          scope_values: { hours: 1.1 }, complexity_factor_keys: [], trade_detected: "general_repairs", detection_reasons: [],
        }],
        notes: "", confidence: "medium", confidence_notes: "", schedule_notes: "", proposal_summary: "Gazebo roof patch",
        estimated_measurements: [], specified_materials: [],
        guardrails: { trip_count: "one_trip", difficult_access: false, old_house_risk: false, requires_drying_or_curing: false, coordination_required: false, finish_expectation: "clean" },
      };
    });
    const r = await call("draft_estimate", { description: "Patch a small section of gazebo roof" });
    expect(r.isError).toBe(false);
    // 1.1 h rounds up to 1.25 h at the stored $123.45/h (get_pricing_settings above).
    expect(r.body.services[0]).toMatchObject({ code: "1018", price: { cents: 15431 }, labor_hours_typical: 1.25, materials: { cents: 0 } });
  });

  it("search_materials_price_book returns poplar with its latest observation, only for this account", async () => {
    const r = await call("search_materials_price_book", { query: "poplar" });
    expect(r.body.items.map((i: any) => i.id)).toEqual([poplarA]);
    expect(r.body.items[0].latest_observation).toMatchObject({
      unit_price: { cents: 1299 },
      observed_on: expect.stringContaining("2026-03-01"),
    });
    expect(r.body.items.map((i: any) => i.id)).not.toContain(poplarB);
  });

  it("get_pricing_settings returns this account's stored rates in cents", async () => {
    const r = await call("get_pricing_settings", {});
    expect(r.isError).toBe(false);
    expect(r.body.is_default).toBe(false);
    expect(r.body.labor_billing_per_hour.cents).toBe(12345);
  });

  it("get_client_communications is newest first, and other accounts' customers are not found", async () => {
    const r = await call("get_client_communications", { client_id: kimA });
    expect(r.body.communications.map((c: any) => c.body_preview)).toEqual(["new text", "old text"]);
    const other = await call("get_client_communications", { client_id: kimB });
    expect(other.isError).toBe(true);
    expect(other.body).toEqual({ error: `No customer found with id ${kimB}`, code: "TOOL_ERROR" });
  });

  it("events_since: inbound email, person-sent email and missed call appear; automated email is left out", async () => {
    await admin.query(
      `INSERT INTO communications_log (account_id, client_id, channel, direction, outcome, body_preview, initiated_by,
                                       counterpart_address, thread_ref, recipient_address, created_at)
       VALUES ($1, NULL, 'email', 'inbound', 'received', 'ev-email-in', NULL, 'lead@example.com', 'thr-1', 'nick@mydovetails.com', now() - interval '1 minute'),
              ($1, $2, 'email', 'outbound', 'sent', 'ev-email-out', $3, 'kim@example.com', 'thr-2', 'kim@example.com', now() - interval '1 minute'),
              ($1, $2, 'email', 'outbound', 'sent', 'ev-email-auto', NULL, 'kim@example.com', NULL, 'kim@example.com', now() - interval '1 minute'),
              ($1, $2, 'phone', 'inbound', 'missed', 'ev-call-missed', NULL, '6035551234', NULL, NULL, now() - interval '1 minute'),
              ($1, $2, 'email', 'outbound', 'sent', 'ev-email-template', $3, 'kim@example.com', NULL, 'kim@example.com', now() - interval '1 minute'),
              ($1, $2, 'email', 'inbound', 'received', 'ev-inbound-init', $3, 'kim@example.com', 'thr-3', 'nick@mydovetails.com', now() - interval '1 minute'),
              ($1, $2, 'sms', 'outbound', 'sent', 'ev-text-out', $3, '6035559999', NULL, NULL, now() - interval '1 minute')`,
      [accountA, kimA, ownerA],
    );
    await admin.query(
      `INSERT INTO communications_log (account_id, client_id, channel, direction, outcome, body_preview, initiated_by,
                                       counterpart_address, is_automated, created_at)
       VALUES ($1, $2, 'sms', 'outbound', 'sent', 'ev-text-template', $3, '6035559999', true, now() - interval '1 minute')`,
      [accountA, kimA, ownerA],
    );
    // Fixture rows stand for messages written a minute ago: events_since pages on logged_at.
    await admin.query(
      `UPDATE communications_log SET logged_at = created_at WHERE account_id = $1 AND body_preview LIKE 'ev-%'`,
      [accountA],
    );
    const r = await call("events_since", { from_start: true, limit: 200 });
    const mine = r.body.events.filter((e: any) => String(e.summary).includes("ev-"));
    expect(mine.map((e: any) => e.summary.replace(/^.*: /, "")).sort()).toEqual(
      ["ev-call-missed", "ev-email-in", "ev-email-out", "ev-inbound-init", "ev-text-out", "ev-text-template"],
    );
    // A templated text with initiated_by set is listed but never counts as Nick answering.
    expect(mine.find((e: any) => e.summary.includes("ev-text-template")).comm).toMatchObject({ direction: "outbound", byPerson: false });
    const byKind = Object.fromEntries(
      mine.filter((e: any) => !/ev-inbound-init|ev-text-template/.test(e.summary)).map((e: any) => [e.kind, e]),
    );
    const inboundInit = mine.find((e: any) => e.summary.includes("ev-inbound-init"));
    expect(inboundInit.comm).toMatchObject({ direction: "inbound", byPerson: false });
    expect(byKind.email_in.comm).toMatchObject({ channel: "email", direction: "inbound", byPerson: false, counterpart: "lead@example.com", threadRef: "thr-1", recipient: "nick@mydovetails.com", clientId: null });
    expect(byKind.email_out.comm).toMatchObject({ byPerson: true, clientId: kimA });
    expect(byKind.call_in.comm).toMatchObject({ channel: "phone", outcome: "missed", counterpart: "6035551234" });
    expect(byKind.text_out.comm).toMatchObject({ channel: "sms", direction: "outbound", byPerson: true });
  });

  it("search_job_outcomes: estimate 4h vs tracked 6h, materials, exclusions, filters, other account hidden", async () => {
    const one = async (sql: string, params: unknown[]) => (await admin.query<{ id: string }>(sql, params)).rows[0].id;
    const cust = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Outcome Customer') RETURNING id", [accountA]);
    const job = await one(
      `INSERT INTO jobs (account_id, client_id, title, description, job_type, status, created_by)
       VALUES ($1, $2, 'Deck railing 50%_off', 'Scrape and stain', 'painting', 'completed', $3) RETURNING id`,
      [accountA, cust, ownerA],
    );
    const other = await one(
      `INSERT INTO jobs (account_id, client_id, title, job_type, status, created_by)
       VALUES ($1, $2, 'Fix gate latch', 'repair', 'in_progress', $3) RETURNING id`,
      [accountA, cust, ownerA],
    );
    const custB = await one("INSERT INTO clients (account_id, name) VALUES ($1, 'Outcome B') RETURNING id", [accountB]);
    const jobB = await one(
      `INSERT INTO jobs (account_id, client_id, title, job_type, status, created_by)
       VALUES ($1, $2, 'Deck railing B', 'painting', 'completed', $3) RETURNING id`,
      [accountB, custB, ownerB],
    );
    const est = await one(
      `INSERT INTO estimates (account_id, client_id, job_id, status, total_cents, internal_material_cost_cents, created_by)
       VALUES ($1, $2, $3, 'approved', 90000, 20000, $4) RETURNING id`,
      [accountA, cust, job, ownerA],
    );
    const opt = await one("INSERT INTO estimate_options (estimate_id, label) VALUES ($1, 'Better') RETURNING id", [est]);
    await admin.query(
      `INSERT INTO estimate_line_items (estimate_id, description, quantity, unit_price_cents, total_cents, line_item_type, hours_low, hours_high, option_id)
       VALUES ($1, 'Stain railing', 1, 50000, 50000, 'labor', 3, 5, NULL),
              ($1, 'Option: rebuild posts', 1, 99000, 99000, 'labor', 10, 10, $2),
              ($1, 'Stain, 2 gal', 1, 20000, 20000, 'materials', NULL, NULL, NULL)`,
      [est, opt],
    );
    const site = await one(
      `INSERT INTO visits (account_id, job_id, visit_type, scheduled_start, scheduled_end)
       VALUES ($1, $2, 'site_visit', now(), now() + interval '1 hour') RETURNING id`,
      [accountA, job],
    );
    const entry = (start: string, hours: number, extra: { entity?: [string, string]; bucket?: string; voided?: boolean }) =>
      admin.query(
        `INSERT INTO activity_entries (account_id, activity_type, category, started_at, ended_at, entity_type, entity_id, labor_bucket, voided_at)
         VALUES ($1, 'job_work', 'revenue', $2::timestamptz, $2::timestamptz + make_interval(hours => $3), $4, $5, $6, $7)`,
        [accountA, start, hours, extra.entity?.[0] ?? "job", extra.entity?.[1] ?? job, extra.bucket ?? "billable",
          extra.voided ? new Date() : null],
      );
    await entry("2026-01-05T13:00:00Z", 4, {});
    await entry("2026-01-06T13:00:00Z", 2, {});
    await entry("2026-01-07T13:00:00Z", 3, { voided: true });
    await entry("2026-01-08T13:00:00Z", 1, { bucket: "overhead" });
    await entry("2026-01-09T13:00:00Z", 2, { entity: ["visit", site] });
    await admin.query(
      `INSERT INTO expenses (account_id, job_id, vendor_name, category, amount_cents, expense_date, created_by)
       VALUES ($1, $2, 'Paint store', 'materials', 25000, '2026-01-05', $3),
              ($1, $2, 'Gas', 'fuel', 4000, '2026-01-05', $3)`,
      [accountA, job, ownerA],
    );

    const all = await call("search_job_outcomes", { keywords: ["railing"] });
    expect(all.isError).toBe(false);
    expect(all.body.jobs.map((j: any) => j.job_id)).toEqual([job]);
    expect(all.body.jobs.map((j: any) => j.job_id)).not.toContain(jobB);
    expect(all.body.jobs[0]).toMatchObject({
      title: "Deck railing 50%_off",
      job_type: "painting",
      status: "completed",
      estimate_id: est,
      estimate_total: { cents: 90000 },
      estimated_labor_hours: 4,
      actual_labor_hours: 6,
      estimated_material: { cents: 20000 },
      actual_material: { cents: 25000 },
      labor_hours_source: "line_item_hours",
      material_source: "internal_material_cost",
    });
    expect(all.body.jobs[0].completed_at).not.toBeNull();

    // estimate lines are searched too; wildcards in keywords are literal
    expect((await call("search_job_outcomes", { keywords: ["stain, 2"] })).body.jobs.map((j: any) => j.job_id)).toEqual([job]);
    expect((await call("search_job_outcomes", { keywords: ["50%_off"] })).body.jobs).toHaveLength(1);
    expect((await call("search_job_outcomes", { keywords: ["deck%off"] })).body.jobs).toHaveLength(0);
    expect((await call("search_job_outcomes", { keywords: ["railing"], job_type: "repair" })).body.jobs).toHaveLength(0);

    const repair = await call("search_job_outcomes", { job_type: "repair" });
    expect(repair.body.jobs).toEqual([
      expect.objectContaining({
        job_id: other, completed_at: null, estimate_id: null, estimate_total: null,
        estimated_labor_hours: null, actual_labor_hours: null, labor_hours_source: "none", material_source: "none",
      }),
    ]);
    const since = await call("search_job_outcomes", { completed_since: "2000-01-01" });
    expect(since.body.jobs.map((j: any) => j.job_id)).toEqual([job]);
    expect((await call("search_job_outcomes", { completed_since: "2999-01-01" })).body.jobs).toEqual([]);
  });

  it("RLS hides other accounts even without an account_id predicate", async () => {
    const session = { userId: ownerA, accountId: accountA, role: "owner" as const, traceId: randomUUID() };
    const rows = await withReadOnlySession(session, (exec) =>
      exec.query<{ id: string }>("SELECT id FROM clients WHERE name LIKE 'Kim %'"),
    );
    expect(rows.rows.map((r) => r.id)).toEqual([kimA]);
  });

  it("rejects writes inside the tool session (read-only transaction)", async () => {
    const session = { userId: ownerA, accountId: accountA, role: "owner" as const, traceId: randomUUID() };
    await expect(
      withReadOnlySession(session, (exec) =>
        exec.query("INSERT INTO clients (account_id, name) VALUES ($1, 'should-not-write')", [accountA]),
      ),
    ).rejects.toThrow(/read-only transaction/);
    const { rows } = await admin.query("SELECT 1 FROM clients WHERE name = 'should-not-write'");
    expect(rows).toHaveLength(0);
  });
});
