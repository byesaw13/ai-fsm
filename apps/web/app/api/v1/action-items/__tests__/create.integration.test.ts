/**
 * Integration tests for POST /api/v1/action-items (commitments, TASK-267).
 * Runs as the restricted ai_fsm_web role. Needs TEST_DATABASE_URL (seeding) and
 * TEST_RUNTIME_DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import { POST } from "../route";
import { createSession } from "../../../../../lib/auth/session";
import { getPool } from "../../../../../lib/db";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) throw new Error("action-items integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");

describe.skipIf(!enabled)("POST /api/v1/action-items (ai_fsm_web role)", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const account = randomUUID();
  const owner = randomUUID();
  let clientId: string;

  const post = (body: unknown) =>
    POST(new NextRequest("http://localhost/api/v1/action-items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));

  beforeAll(async () => {
    await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'Commitments IT')", [account]);
    await admin.query(
      `INSERT INTO users (id, account_id, email, full_name, password_hash, role) VALUES ($1, $2, $3, 'O', 'x', 'owner')`,
      [owner, account, `commit-${randomUUID()}@test.invalid`],
    );
    clientId = (await admin.query<{ id: string }>(
      "INSERT INTO clients (account_id, name) VALUES ($1, 'Sarah') RETURNING id", [account])).rows[0].id;
    cookieSession.token = await createSession({ userId: owner, accountId: account, role: "owner" });
  });

  afterAll(async () => {
    await getPool().end();
    await admin.end();
  });

  it("POST with only a title returns 201 with entity_type none", async () => {
    const res = await post({ title: "  Call Sarah back  " });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(data).toMatchObject({ title: "Call Sarah back", entity_type: "none", entity_id: null, action_type: "commitment" });
    const audit = await admin.query(
      "SELECT action FROM audit_log WHERE account_id = $1 AND entity_type = 'action_item' AND entity_id = $2",
      [account, data.id],
    );
    expect(audit.rows).toEqual([{ action: "insert" }]);
  });

  it("entity_type client without entity_id returns 400", async () => {
    const res = await post({ title: "x", entity_type: "client" });
    expect(res.status).toBe(400);
  });

  it("entity_type none with an entity_id returns 400", async () => {
    const res = await post({ title: "x", entity_type: "none", entity_id: randomUUID() });
    expect(res.status).toBe(400);
  });

  it("rejects a bad title, non-UUID entity_id, bad due_at and long notes", async () => {
    expect((await post({ title: "   " })).status).toBe(400);
    expect((await post({ title: "a".repeat(201) })).status).toBe(400);
    expect((await post({ title: "x", entity_type: "client", entity_id: "nope" })).status).toBe(400);
    expect((await post({ title: "x", due_at: "thursday" })).status).toBe(400);
    expect((await post({ title: "x", notes: "n".repeat(2001) })).status).toBe(400);
  });

  it("stores due_at, notes and an entity, and allows two open commitments on one entity", async () => {
    const body = { title: "Send photos", entity_type: "client", entity_id: clientId, due_at: "2026-12-10T15:00:00Z", notes: "she prefers text" };
    const a = await post(body);
    const b = await post({ ...body, title: "Send quote" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const { data } = await a.json();
    expect(data).toMatchObject({ entity_type: "client", entity_id: clientId, notes: "she prefers text" });
    expect(new Date(data.due_at).toISOString()).toBe("2026-12-10T15:00:00.000Z");
  });
});
