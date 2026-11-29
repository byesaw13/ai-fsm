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
  "get_client_summary",
  "get_daily_operations_log",
  "get_invoice_status",
  "get_job_summary",
  "get_recent_payments",
  "list_open_estimates",
  "list_unpaid_invoices",
  "search_clients",
];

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
    process.env.DOVETAILS_OS_SERVICE_TOKEN = TOKEN;
    process.env.DOVETAILS_MCP_USER_EMAIL = emailA;
  });

  afterAll(async () => {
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
      new Request(URL_MCP, { headers: { ...auth, "x-mcp-client": "claude-code" } }),
    );
    expect((named as Exclude<typeof named, Response>).client).toBe("claude-code");
  });

  it("lists the 8 read tools, each readOnlyHint: true", async () => {
    const client = await connect(auth);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(EXPECTED_TOOLS);
      for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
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
      expect(textOf(result)).toEqual({ error: `No customer found with id ${kimB}` });
    } finally {
      await client.close();
    }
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
