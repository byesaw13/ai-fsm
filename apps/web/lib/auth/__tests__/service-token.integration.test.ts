import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL }),
}));
import { getPool, withDbSession } from "../../db";
import { appendAuditLog } from "../../db/audit";
import { resolveServiceSession } from "../service-token";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("service-token integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

describe.skipIf(!enabled)("service token as the restricted ai_fsm_web role", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const accountId = randomUUID();
  const ownerId = randomUUID();
  const email = `svc-${randomUUID()}@test.invalid`;
  const token = "integration-token-0123456789-0123456789";

  beforeAll(async () => {
    await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'Svc A')", [accountId]);
    await admin.query(
      `INSERT INTO users (id, account_id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, 'Svc owner', 'x', 'owner')`,
      [ownerId, accountId, email],
    );
    process.env.DOVETAILS_OS_SERVICE_TOKEN = token;
    process.env.DOVETAILS_MCP_USER_EMAIL = email.toUpperCase();
  });

  afterAll(async () => {
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [accountId]);
    await admin.query("DELETE FROM accounts WHERE id = $1", [accountId]);
    await admin.end();
    await getPool().end();
  });

  it("finds the owner under RLS and records client on audit rows with a uuid trace_id", async () => {
    const traceId = randomUUID();
    const session = await resolveServiceSession(
      new Request("http://x/api/v1/t", {
        headers: { authorization: `Bearer ${token}`, "x-mcp-client": "dovetails-os" },
      }),
      traceId,
    );
    expect(session).toMatchObject({ userId: ownerId, accountId, role: "owner", client: "dovetails-os", traceId });

    await withDbSession(session!, (c) =>
      appendAuditLog(c, {
        account_id: accountId,
        entity_type: "client",
        entity_id: randomUUID(),
        action: "insert",
        actor_id: ownerId,
        trace_id: session!.traceId,
      }),
    );
    const { rows } = await admin.query("SELECT client, trace_id FROM audit_log WHERE account_id = $1", [accountId]);
    expect(rows).toEqual([{ client: "dovetails-os", trace_id: traceId }]);
  });
});
