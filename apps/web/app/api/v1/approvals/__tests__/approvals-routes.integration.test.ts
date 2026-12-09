/**
 * Integration tests for the /api/v1/approvals routes (TASK-267). A fake risky
 * tool stands in for real ones (findWriteTool is mocked); push sending is
 * stubbed because the approval code is only visible in the push. The MCP
 * loopback call is simulated with the internal-secret header + x-mcp-client,
 * as in write-tools.integration.test.ts. Runs as the restricted ai_fsm_web role.
 *
 * Needs TEST_DATABASE_URL (seeding) and TEST_RUNTIME_DATABASE_URL (ai_fsm_web).
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, WriteToolModule } from "../../../../../lib/mcp/tools/types";

vi.mock("../../../../../lib/env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL, AUTH_SECRET: "x".repeat(32) }),
}));
const cookieSession = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "fsm_session" && cookieSession.token ? { value: cookieSession.token } : undefined),
  }),
  headers: async () => new Headers(),
}));
const pushed = vi.hoisted(() => ({ calls: [] as Array<{ input: any }> }));
vi.mock("../../../../../lib/push/send", () => ({
  sendPushToUsers: async (_a: string, userIds: string[], input: unknown) => {
    pushed.calls.push({ input });
    return userIds.length;
  },
}));
const fake = vi.hoisted(() => ({ runs: 0, tools: {} as Record<string, unknown> }));
vi.mock("../../../../../lib/mcp/tools", () => ({
  findWriteTool: (name: string) => fake.tools[name],
}));

import { GET as LIST } from "../route";
import { GET as GET_ONE } from "../[id]/route";
import { POST as APPROVE } from "../[id]/approve/route";
import { POST as DENY } from "../[id]/deny/route";
import { createApprovalRequest } from "../../../../../lib/approvals/requests";
import { createSession } from "../../../../../lib/auth/session";
import { INTERNAL_SECRET_HEADER, internalApiSecret } from "../../../../../lib/auth/service-token";
import { getPool } from "../../../../../lib/db";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("approvals routes integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

const fakeTool: WriteToolModule = {
  kind: "write",
  name: "fake_send",
  title: "fake_send",
  description: "fake risky tool",
  inputShape: {},
  annotations: {},
  routes: [],
  risk: "customer_send",
  async summarize() {
    return { title: "Send estimate to Pat", body: "Estimate for Pat", entity_type: "estimate", entity_id: null };
  },
  async readRevision() {
    return "rev-1";
  },
  async run() {
    fake.runs++;
    return { ok: true };
  },
};
fake.tools = { fake_send: fakeTool };

const CLIENT = "test-client";

describe.skipIf(!enabled)("approvals routes (ai_fsm_web role)", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const account = randomUUID();
  const owner = randomUUID();
  const adminUser = randomUUID();
  const ownerEmail = `appr-routes-${randomUUID()}@test.invalid`;
  const savedEnv = { ...process.env };

  const requester = (): Session => ({ userId: owner, accountId: account, role: "owner", traceId: randomUUID(), client: "claude" });

  async function file() {
    const before = pushed.calls.length;
    const r = await createApprovalRequest(requester(), fakeTool, { who: "Pat" });
    const code = /Code (\d{6})$/.exec(pushed.calls[before].input.body)![1];
    return { id: r.approval_id, code };
  }

  const ownerCookie = async () => {
    cookieSession.token = await createSession({ userId: owner, accountId: account, role: "owner" });
  };
  const loopbackHeaders = () => ({ [INTERNAL_SECRET_HEADER]: internalApiSecret(), "x-mcp-client": CLIENT });
  const req = (path: string, method: string, headers: Record<string, string> = {}, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const approve = (id: string, body: unknown, headers: Record<string, string> = {}) =>
    APPROVE(req(`/api/v1/approvals/${id}/approve`, "POST", headers, body));
  const deny = (id: string, body: unknown, headers: Record<string, string> = {}) =>
    DENY(req(`/api/v1/approvals/${id}/deny`, "POST", headers, body));

  beforeAll(async () => {
    await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'Approvals Routes IT')", [account]);
    for (const [id, role, email] of [[owner, "owner", ownerEmail], [adminUser, "admin", `appr-admin-${randomUUID()}@test.invalid`]]) {
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role) VALUES ($1, $2, $3, 'U', 'x', $4)`,
        [id, account, email, role],
      );
    }
    process.env.DOVETAILS_MCP_USER_EMAIL = ownerEmail;
  });

  beforeEach(async () => {
    pushed.calls.length = 0;
    fake.runs = 0;
    await ownerCookie();
  });

  afterAll(async () => {
    process.env = savedEnv;
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [account]);
    await admin.query("DELETE FROM accounts WHERE id = $1", [account]);
    await admin.end();
    await getPool().end();
  });

  it("MCP loopback approve without code → 400", async () => {
    cookieSession.token = undefined;
    const { id } = await file();
    const res = await approve(id, { via: "chat_code" }, loopbackHeaders());
    expect(res.status).toBe(400);
    expect(fake.runs).toBe(0);
    // A loopback call cannot claim the screen either.
    const res2 = await approve(id, { via: "screen" }, loopbackHeaders());
    expect(res2.status).toBe(400);
    expect(fake.runs).toBe(0);
  });

  it("MCP loopback approve with the correct code → 200 approved via chat_code", async () => {
    cookieSession.token = undefined;
    const { id, code } = await file();
    const res = await approve(id, { via: "chat_code", code }, loopbackHeaders());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ id, status: "approved", decided_via: "chat_code" });
    expect(fake.runs).toBe(1);
  });

  it("MCP loopback wrong code → 400; second approve → 409", async () => {
    cookieSession.token = undefined;
    const { id, code } = await file();
    const wrong = await approve(id, { via: "chat_code", code: code === "000000" ? "111111" : "000000" }, loopbackHeaders());
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error.message).toBe("Wrong code");
    expect((await approve(id, { via: "chat_code", code }, loopbackHeaders())).status).toBe(200);
    const again = await approve(id, { via: "chat_code", code }, loopbackHeaders());
    expect(again.status).toBe(409);
  });

  it("cookie session approve via screen → 200 and status approved", async () => {
    const { id } = await file();
    const res = await approve(id, { via: "screen" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ id, status: "approved", decided_via: "screen" });
    expect(fake.runs).toBe(1);
  });

  it("cookie session via notification → 200", async () => {
    const { id } = await file();
    const res = await approve(id, { via: "notification" });
    expect(res.status).toBe(200);
    expect((await res.json()).data.decided_via).toBe("notification");
  });

  it("cookie session via chat_code → 400", async () => {
    const { id, code } = await file();
    const res = await approve(id, { via: "chat_code", code });
    expect(res.status).toBe(400);
    expect(fake.runs).toBe(0);
  });

  it("admin role → 403", async () => {
    const { id } = await file();
    cookieSession.token = await createSession({ userId: adminUser, accountId: account, role: "admin" });
    expect((await approve(id, { via: "screen" })).status).toBe(403);
    expect((await deny(id, { via: "screen" })).status).toBe(403);
    expect((await LIST(req("/api/v1/approvals", "GET"))).status).toBe(403);
    expect(fake.runs).toBe(0);
  });

  it("unknown or malformed id → 404", async () => {
    expect((await approve(randomUUID(), { via: "screen" })).status).toBe(404);
    expect((await approve("not-a-uuid", { via: "screen" })).status).toBe(404);
    expect((await GET_ONE(req(`/api/v1/approvals/${randomUUID()}`, "GET"))).status).toBe(404);
  });

  it("deny: cookie via screen and MCP loopback without a code", async () => {
    const a = await file();
    const res = await deny(a.id, { via: "screen" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ status: "denied", decided_via: "screen" });
    expect((await deny(a.id, { via: "screen" })).status).toBe(409);

    const b = await file();
    cookieSession.token = undefined;
    const res2 = await deny(b.id, {}, loopbackHeaders());
    expect(res2.status).toBe(200);
    expect((await res2.json()).data).toMatchObject({ status: "denied", decided_via: "chat_code" });
    expect(fake.runs).toBe(0);
  });

  it("GET list returns pending newest first", async () => {
    const older = await file();
    await admin.query("UPDATE approval_requests SET created_at = now() - interval '1 hour' WHERE id = $1", [older.id]);
    const newer = await file();
    const res = await LIST(req("/api/v1/approvals?status=pending", "GET"));
    expect(res.status).toBe(200);
    const ids = ((await res.json()).data as Array<{ id: string }>).map((r) => r.id);
    expect(ids.indexOf(newer.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
    const one = await GET_ONE(req(`/api/v1/approvals/${newer.id}`, "GET"));
    expect((await one.json()).data).toMatchObject({ id: newer.id, status: "pending" });
  });

  it("an expired pending row lists and gets as expired, and is absent from ?status=pending", async () => {
    const { id } = await file();
    await admin.query("UPDATE approval_requests SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);
    const pending = ((await (await LIST(req("/api/v1/approvals?status=pending", "GET"))).json()).data as Array<{ id: string }>).map((r) => r.id);
    expect(pending).not.toContain(id);
    const all = (await (await LIST(req("/api/v1/approvals", "GET"))).json()).data as Array<{ id: string; status: string }>;
    expect(all.find((r) => r.id === id)?.status).toBe("expired");
    const expired = ((await (await LIST(req("/api/v1/approvals?status=expired", "GET"))).json()).data as Array<{ id: string }>).map((r) => r.id);
    expect(expired).toContain(id);
    const one = await GET_ONE(req(`/api/v1/approvals/${id}`, "GET"));
    expect((await one.json()).data.status).toBe("expired");
    // The same truth reaches approve: refused, not run.
    const res = await approve(id, { via: "screen" });
    expect(res.status).toBe(409);
    expect(fake.runs).toBe(0);
  });
});
