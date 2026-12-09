/**
 * Integration test for notify_owner (TASK-263). Calls /api/mcp as an MCP client
 * with the service token (DovetailsOS) or a faked OAuth token (other apps). Push sending is stubbed (no real web-push); the stub
 * records which user ids the tool targeted, so the test proves owner-only
 * recipients. Runs as the restricted ai_fsm_web role.
 *
 * Needs TEST_DATABASE_URL (seeding) and TEST_RUNTIME_DATABASE_URL (ai_fsm_web).
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

vi.mock("../../env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL, AUTH_SECRET: "x".repeat(32) }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
const pushed = vi.hoisted(() => ({ calls: [] as Array<{ accountId: string; userIds: string[]; input: unknown }> }));
vi.mock("../../push/send", () => ({
  sendPushToUsers: async (accountId: string, userIds: string[], input: unknown) => {
    pushed.calls.push({ accountId, userIds, input });
    return userIds.length;
  },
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

import { POST as MCP_POST } from "../../../app/api/mcp/route";
import { getPool } from "../../db";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("notify-owner integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

const URL_MCP = "http://localhost/api/mcp";
const TOKEN = "notify-owner-integration-token-0123456789";
const mcpFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  MCP_POST(new Request(input, init));

/** Auth headers for `client`: the service token for DovetailsOS, a (faked) OAuth token for any other app. */
function authFor(client?: string): Record<string, string> {
  if (!client || client === "dovetails-os") return { authorization: `Bearer ${TOKEN}` };
  return { authorization: `Bearer test-oauth:${client}` };
}

async function call(args: Record<string, unknown>, client?: string) {
  const headers = authFor(client);
  const c = new Client({ name: "notify-it", version: "0.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(URL_MCP), { fetch: mcpFetch, requestInit: { headers } }));
  try {
    const result = await c.callTool({ name: "notify_owner", arguments: args });
    const text = (result.content as Array<{ text: string }>)[0].text;
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: text };
    }
    return { isError: !!result.isError, body };
  } finally {
    await c.close();
  }
}

describe.skipIf(!enabled)("notify_owner (ai_fsm_web role)", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const account = randomUUID();
  const owner = randomUUID();
  const owner2 = randomUUID();
  const adminUser = randomUUID();
  const tech = randomUUID();
  const email = `notify-${randomUUID()}@test.invalid`;
  const savedEnv = { ...process.env };
  const good = { title: "Quote due", body: "Pat's porch quote is due tomorrow.", message_id: randomUUID() };

  beforeAll(async () => {
    await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'Notify IT')", [account]);
    for (const [id, role, em] of [
      [owner, "owner", email],
      [owner2, "owner", `o2-${randomUUID()}@test.invalid`],
      [adminUser, "admin", `a-${randomUUID()}@test.invalid`],
      [tech, "tech", `t-${randomUUID()}@test.invalid`],
    ]) {
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role) VALUES ($1, $2, $3, 'U', 'x', $4)`,
        [id, account, em, role],
      );
    }
    process.env.DOVETAILS_OS_SERVICE_TOKEN = TOKEN;
    process.env.DOVETAILS_MCP_USER_EMAIL = email;
  });

  beforeEach(() => {
    pushed.calls.length = 0;
  });

  afterAll(async () => {
    process.env = savedEnv;
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [account]);
    await admin.query("DELETE FROM accounts WHERE id = $1", [account]);
    await admin.end();
    await getPool().end();
  });

  it("reaches owner users only, not admins or techs", async () => {
    const r = await call(good);
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ sent: 2 });
    expect(pushed.calls).toHaveLength(1);
    expect(pushed.calls[0].accountId).toBe(account);
    expect([...pushed.calls[0].userIds].sort()).toEqual([owner, owner2].sort());
    expect(pushed.calls[0].input).toEqual({ title: good.title, body: good.body, url: `/os?m=${good.message_id}` });
  });

  it("writes an owner_push audit row attributed to dovetails-os", async () => {
    await call(good);
    const { rows } = await admin.query(
      `SELECT client, actor_id, new_value FROM audit_log WHERE account_id = $1 AND entity_type = 'owner_push'`,
      [account],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.client).toBe("dovetails-os");
      expect(row.actor_id).toBe(owner);
      expect(row.new_value).toEqual({ title: good.title, owners: 2 });
    }
  });

  it("rejects a title over 60 characters and sends nothing", async () => {
    const r = await call({ ...good, title: "x".repeat(61) });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/Invalid arguments/);
    expect(pushed.calls).toHaveLength(0);
  });

  it("rejects a body over 180 characters, a bad message_id and an empty body", async () => {
    expect((await call({ ...good, body: "x".repeat(181) })).isError).toBe(true);
    expect((await call({ ...good, message_id: "not-a-uuid" })).isError).toBe(true);
    expect((await call({ title: good.title })).isError).toBe(true);
    expect(pushed.calls).toHaveLength(0);
  });

  it("claude client can notify, and the audit row client is claude", async () => {
    const r = await call({ title: good.title, body: good.body, url: "/jobs" }, "claude");
    expect(r.isError).toBe(false);
    expect(r.body.sent).toBeGreaterThanOrEqual(0);
    expect(pushed.calls).toHaveLength(1);
    expect(pushed.calls[0].input).toEqual({ title: good.title, body: good.body, url: "/jobs" });
    const { rows } = await admin.query(
      `SELECT client FROM audit_log WHERE account_id = $1 AND entity_type = 'owner_push' AND client = 'claude'`,
      [account],
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("url not starting with / is invalid arguments", async () => {
    const r = await call({ title: good.title, body: good.body, url: "https://evil.example" }, "claude");
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/Invalid arguments/);
    expect(pushed.calls).toHaveLength(0);
  });

  it("url '//evil.example' is invalid arguments", async () => {
    const r = await call({ title: good.title, body: good.body, url: "//evil.example" }, "claude");
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/Invalid arguments/);
    expect(pushed.calls).toHaveLength(0);
  });

  it.each([["/\\evil.example"], ["/\t/evil.example"], ["/\n/evil.example"]])("url %j is invalid arguments", async (url) => {
    const r = await call({ title: good.title, body: good.body, url }, "claude");
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/Invalid arguments/);
    expect(pushed.calls).toHaveLength(0);
  });

  it("no message_id and no url taps '/'; message_id wins over url", async () => {
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [account]); // stay under the 3-per-10-minutes cap
    await call({ title: good.title, body: good.body }, "claude");
    expect((pushed.calls[0].input as { url: string }).url).toBe("/");
    await call({ ...good, url: "/jobs" }, "claude");
    expect((pushed.calls[1].input as { url: string }).url).toBe(`/os?m=${good.message_id}`);
  });

  it("refuses a title starting with \"Approve?\" (any case): reserved for real approval requests", async () => {
    const pushes = async () =>
      (await admin.query(
        "SELECT count(*)::int AS n FROM audit_log WHERE account_id = $1 AND entity_type = 'owner_push'",
        [account],
      )).rows[0].n;
    const before = await pushes();
    for (const title of ["Approve? Send invoice 1042", "approve? x", "  APPROVE?x"]) {
      const r = await call({ ...good, title }, "claude");
      expect(r.isError).toBe(true);
      expect(r.body.error).toBe("That title is reserved for real approval requests.");
    }
    expect(pushed.calls).toHaveLength(0);
    expect(await pushes()).toBe(before);
  });

  it("chatgpt client does not see notify_owner, with no push and no audit row", async () => {
    const before = (await admin.query("SELECT count(*)::int AS n FROM audit_log WHERE account_id = $1 AND entity_type = 'owner_push'", [account])).rows[0].n;
    const r = await call(good, "chatgpt");
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/notify_owner/) /* not listed for this client */;
    expect(pushed.calls).toHaveLength(0);
    const after = (await admin.query("SELECT count(*)::int AS n FROM audit_log WHERE account_id = $1 AND entity_type = 'owner_push'", [account])).rows[0].n;
    expect(after).toBe(before);
  });

  it("caps at 3 per 10 minutes", async () => {
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [account]);
    for (let i = 0; i < 3; i++) expect((await call(good)).isError).toBe(false);
    pushed.calls.length = 0;
    const r = await call(good);
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/3 per 10 minutes/);
    expect(pushed.calls).toHaveLength(0);
  });

  it("caps at 24 per day", async () => {
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [account]);
    for (let i = 0; i < 24; i++) {
      await admin.query(
        `INSERT INTO audit_log (account_id, entity_type, entity_id, action, actor_id, client, created_at)
         VALUES ($1, 'owner_push', $2, 'insert', $3, 'dovetails-os', now() - interval '2 hours')`,
        [account, randomUUID(), owner],
      );
    }
    const r = await call(good);
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/24 per day/);
    expect(pushed.calls).toHaveLength(0);
  });

  it("is listed for dovetails-os and claude but not chatgpt", async () => {
    const list = async (client?: string) => {
      const headers = authFor(client);
      const c = new Client({ name: "list-it", version: "0.0.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(URL_MCP), { fetch: mcpFetch, requestInit: { headers } }));
      try {
        return (await c.listTools()).tools.map((t) => t.name);
      } finally {
        await c.close();
      }
    };
    expect(await list()).toContain("notify_owner");
    expect(await list("claude")).toContain("notify_owner");
    expect(await list("chatgpt")).not.toContain("notify_owner");
  });
});
