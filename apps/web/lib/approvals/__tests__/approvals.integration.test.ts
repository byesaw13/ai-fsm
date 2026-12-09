/**
 * Integration test for the approval library (TASK-267). A fake risky tool
 * stands in for real ones (injected by mocking findWriteTool); its run records
 * calls. Push sending is stubbed: the approval code is only visible in the push.
 * Runs as the restricted ai_fsm_web role.
 *
 * Needs TEST_DATABASE_URL (seeding) and TEST_RUNTIME_DATABASE_URL (ai_fsm_web).
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, WriteToolModule } from "../../mcp/tools/types";

vi.mock("../../env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL, AUTH_SECRET: "x".repeat(32) }),
}));
const pushed = vi.hoisted(() => ({ calls: [] as Array<{ accountId: string; userIds: string[]; input: any }> }));
vi.mock("../../push/send", () => ({
  sendPushToUsers: async (accountId: string, userIds: string[], input: unknown) => {
    pushed.calls.push({ accountId, userIds, input });
    return userIds.length;
  },
}));

const fake = vi.hoisted(() => ({
  revision: "rev-1" as string | null,
  summarizeError: null as Error | null,
  runError: null as Error | null,
  runs: [] as Array<{ tool: string; ctx: any; input: unknown }>,
  tools: {} as Record<string, unknown>,
}));
vi.mock("../../mcp/tools", () => ({
  findWriteTool: (name: string) => fake.tools[name],
}));

import { ToolUserError } from "../../mcp/tools/types";
import { createApprovalRequest, denyApproval, getApproval, listApprovals } from "../requests";
import { approveAndExecute } from "../execute";
import { getPool } from "../../db";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("approvals integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

function fakeTool(name: string, risk: "customer_send" | "pricing"): WriteToolModule {
  return {
    kind: "write",
    name,
    title: name,
    description: "fake risky tool",
    inputShape: {},
    annotations: {},
    routes: [],
    risk,
    async summarize(_ctx: Session, input: unknown) {
      if (fake.summarizeError) throw fake.summarizeError;
      return { title: "Send estimate to Pat", body: `Estimate for ${(input as { who: string }).who}`, entity_type: "estimate", entity_id: null };
    },
    async readRevision() {
      return fake.revision;
    },
    async run(ctx: Session, input: unknown) {
      fake.runs.push({ tool: name, ctx: { ...ctx }, input });
      if (fake.runError) throw fake.runError;
      return { ok: true, input };
    },
  };
}
const sendTool = fakeTool("fake_send", "customer_send");
const priceTool = fakeTool("fake_price", "pricing");
fake.tools = { fake_send: sendTool, fake_price: priceTool };

describe.skipIf(!enabled)("approval library (ai_fsm_web role)", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const account = randomUUID();
  const owner = randomUUID();
  const owner2 = randomUUID();
  const tech = randomUUID();
  const requester = (): Session => ({ userId: owner, accountId: account, role: "owner", traceId: randomUUID(), client: "claude" });
  const approver = (): Session => ({ userId: owner2, accountId: account, role: "owner", traceId: randomUUID() });

  /** File a request and return its id and the code from the push. */
  async function file(tool: WriteToolModule = sendTool, input: unknown = { who: "Pat" }) {
    const before = pushed.calls.length;
    const r = await createApprovalRequest(requester(), tool, input);
    const push = pushed.calls[before];
    const code = /Code (\d{6})$/.exec(push.input.body)![1];
    return { id: r.approval_id, code, created: r };
  }

  beforeAll(async () => {
    await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'Approvals IT')", [account]);
    for (const [id, role] of [[owner, "owner"], [owner2, "owner"], [tech, "tech"]]) {
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role) VALUES ($1, $2, $3, 'U', 'x', $4)`,
        [id, account, `appr-${randomUUID()}@test.invalid`, role],
      );
    }
  });

  beforeEach(() => {
    pushed.calls.length = 0;
    fake.runs.length = 0;
    fake.revision = "rev-1";
    fake.summarizeError = null;
    fake.runError = null;
  });

  afterAll(async () => {
    await admin.query("DELETE FROM audit_log WHERE account_id = $1", [account]);
    await admin.query("DELETE FROM accounts WHERE id = $1", [account]);
    await admin.end();
    await getPool().end();
  });

  it("files a request: row, audit, owner push with the code; raw code not stored", async () => {
    const { id, code, created } = await file();
    expect(created).toMatchObject({ approval_id: id, status: "awaiting_approval", summary: "Send estimate to Pat" });
    expect(pushed.calls).toHaveLength(1);
    expect([...pushed.calls[0].userIds].sort()).toEqual([owner, owner2].sort());
    expect(pushed.calls[0].input).toEqual({
      title: "Approve? Send estimate to Pat",
      body: `Estimate for Pat · claude · Code ${code}`,
      url: `/app/approvals/${id}`,
      tag: `approval-${id}`,
      approvalId: id,
    });
    const { rows } = await admin.query("SELECT * FROM approval_requests WHERE id = $1", [id]);
    expect(rows[0]).toMatchObject({ status: "pending", revision: "rev-1", requested_by_client: "claude", requested_by_user: owner, risk: "customer_send" });
    expect(rows[0].code_hash).not.toContain(code);
    const audit = await admin.query("SELECT action FROM audit_log WHERE entity_type = 'approval_request' AND entity_id = $1", [id]);
    expect(audit.rows.map((r) => r.action)).toEqual(["insert"]);
    const row = await getApproval(approver(), id);
    expect(row).not.toHaveProperty("code_hash");
    expect((await listApprovals(approver(), "pending")).map((r) => r.id)).toContain(id);
  });

  it("a 200-character summary body still ends the push with the code, within 180 chars", async () => {
    const { code } = await file(sendTool, { who: "x".repeat(200) });
    const body: string = pushed.calls[0].input.body;
    expect(body.length).toBeLessThanOrEqual(180);
    expect(body).toMatch(/Code \d{6}$/);
    expect(body.endsWith(` · claude · Code ${code}`)).toBe(true);
    expect(body).toContain("…");
  });

  it("approve via screen runs the tool once", async () => {
    const { id } = await file();
    const row = await approveAndExecute(approver(), id, "screen");
    expect(row.status).toBe("approved");
    expect(row.decided_via).toBe("screen");
    expect(row.result).toEqual({ ok: true, input: { who: "Pat" } });
    expect(fake.runs).toHaveLength(1);
    const ctx = fake.runs[0].ctx;
    expect(ctx).toMatchObject({ client: "claude", accountId: account, userId: owner2, role: "owner", allowCustomerSend: true });
    expect(pushed.calls.at(-1)!.input.title).toBe("Done: Send estimate to Pat");
    const audit = await admin.query("SELECT action FROM audit_log WHERE entity_type = 'approval_request' AND entity_id = $1 ORDER BY created_at", [id]);
    expect(audit.rows.map((r) => r.action)).toEqual(["insert", "update"]);
  });

  it("a pricing tool runs without allowCustomerSend", async () => {
    const { id } = await file(priceTool);
    await approveAndExecute(approver(), id, "notification");
    expect(fake.runs).toHaveLength(1);
    expect(fake.runs[0].ctx.allowCustomerSend).toBeUndefined();
  });

  it("approve twice → second throws \"already approved\", run called once", async () => {
    const { id } = await file();
    await approveAndExecute(approver(), id, "screen");
    await expect(approveAndExecute(approver(), id, "notification")).rejects.toThrow("This request is already approved");
    expect(fake.runs).toHaveLength(1);
  });

  it("approve and screen-approve racing (Promise.all) → tool runs exactly once", async () => {
    const { id, code } = await file();
    // Hold the row lock so all three approvals reach their decision step
    // together; without SELECT … FOR UPDATE each would read "pending" and run.
    const holder = await admin.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT 1 FROM approval_requests WHERE id = $1 FOR UPDATE", [id]);
    const racing = Promise.allSettled([
      approveAndExecute(approver(), id, "chat_code", code),
      approveAndExecute(approver(), id, "screen"),
      approveAndExecute(approver(), id, "notification"),
    ]);
    await new Promise((r) => setTimeout(r, 300));
    await holder.query("COMMIT");
    holder.release();
    const results = await racing;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) {
      expect((r as PromiseRejectedResult).reason.message).toBe("This request is already approved");
    }
    expect(fake.runs).toHaveLength(1);
  });

  it("chat_code wrong ×5 → locked; screen approve still works", async () => {
    const { id, code } = await file();
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 4; i++) {
      await expect(approveAndExecute(approver(), id, "chat_code", wrong)).rejects.toThrow(/^Wrong code$/);
    }
    await expect(approveAndExecute(approver(), id, "chat_code", wrong)).rejects.toThrow("Too many wrong codes; approve it in Dovetails");
    const { rows } = await admin.query("SELECT status, failed_code_attempts FROM approval_requests WHERE id = $1", [id]);
    expect(rows[0]).toEqual({ status: "locked", failed_code_attempts: 5 });
    // The right code no longer works through chat once locked.
    await expect(approveAndExecute(approver(), id, "chat_code", code)).rejects.toThrow("Too many wrong codes; approve it in Dovetails");
    expect(fake.runs).toHaveLength(0);
    const row = await approveAndExecute(approver(), id, "screen");
    expect(row.status).toBe("approved");
    expect(fake.runs).toHaveLength(1);
  });

  it("chat_code reused after approval → \"already approved\"", async () => {
    const { id, code } = await file();
    expect((await approveAndExecute(approver(), id, "chat_code", code)).status).toBe("approved");
    await expect(approveAndExecute(approver(), id, "chat_code", code)).rejects.toThrow("This request is already approved");
    expect(fake.runs).toHaveLength(1);
  });

  it("code of request A on request B → Wrong code", async () => {
    const a = await file();
    const b = await file();
    if (a.code === b.code) return; // 1-in-a-million collision; nothing to prove
    await expect(approveAndExecute(approver(), b.id, "chat_code", a.code)).rejects.toThrow(/^Wrong code$/);
    expect(fake.runs).toHaveLength(0);
    const { rows } = await admin.query("SELECT status, failed_code_attempts FROM approval_requests WHERE id = $1", [b.id]);
    expect(rows[0]).toEqual({ status: "pending", failed_code_attempts: 1 });
  });

  it("chat_code without a code → Wrong code", async () => {
    const { id } = await file();
    await expect(approveAndExecute(approver(), id, "chat_code")).rejects.toThrow(/^Wrong code$/);
    expect(fake.runs).toHaveLength(0);
  });

  it("expired → \"This request expired; ask again\", run not called", async () => {
    const { id, code } = await file();
    await admin.query("UPDATE approval_requests SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);
    await expect(approveAndExecute(approver(), id, "chat_code", code)).rejects.toThrow("This request expired; ask again");
    expect(fake.runs).toHaveLength(0);
    expect((await getApproval(approver(), id)).status).toBe("expired");
    await expect(approveAndExecute(approver(), id, "screen")).rejects.toThrow("This request is already expired");
  });

  it("revision changed → status failed, run not called", async () => {
    const { id } = await file();
    fake.revision = "rev-2";
    await expect(approveAndExecute(approver(), id, "screen")).rejects.toThrow("It changed since the request; ask again");
    expect(fake.runs).toHaveLength(0);
    const row = await getApproval(approver(), id);
    expect(row.status).toBe("failed");
    expect(row.error).toBe("It changed since the request; ask again");
  });

  it("tool run throws ToolUserError(\"No email on file\") → status failed, error stored", async () => {
    const { id } = await file();
    fake.runError = new ToolUserError("No email on file");
    const row = await approveAndExecute(approver(), id, "screen");
    expect(row.status).toBe("failed");
    expect(row.error).toBe("No email on file");
    expect(fake.runs).toHaveLength(1);
    expect((await getApproval(approver(), id)).status).toBe("failed");
    const push = pushed.calls.at(-1)!.input;
    expect(push.title.length).toBeLessThanOrEqual(80);
    expect(`${push.title} ${push.body ?? ""}`).toContain("No email on file");
    expect(push.title).toMatch(/^Couldn't send estimate to Pat/);
    const audit = await admin.query("SELECT action, new_value FROM audit_log WHERE entity_type = 'approval_request' AND entity_id = $1 ORDER BY created_at", [id]);
    expect(audit.rows.at(-1).new_value).toMatchObject({ status: "failed", error: "No email on file" });
  });

  it("an unexpected run error is stored without its internals", async () => {
    const { id } = await file();
    fake.runError = new Error("connect ECONNREFUSED 127.0.0.1:5432 secret-detail");
    const row = await approveAndExecute(approver(), id, "screen");
    expect(row.status).toBe("failed");
    expect(row.error).not.toContain("secret-detail");
  });

  it("summarize throws → no row inserted", async () => {
    fake.summarizeError = new ToolUserError("Estimate not found");
    const before = (await admin.query("SELECT count(*)::int AS n FROM approval_requests WHERE account_id = $1", [account])).rows[0].n;
    await expect(createApprovalRequest(requester(), sendTool, { who: "Pat" })).rejects.toThrow("Estimate not found");
    const after = (await admin.query("SELECT count(*)::int AS n FROM approval_requests WHERE account_id = $1", [account])).rows[0].n;
    expect(after).toBe(before);
    expect(pushed.calls).toHaveLength(0);
  });

  it("deny → status denied, run not called", async () => {
    const { id, code } = await file();
    const row = await denyApproval(approver(), id, "notification");
    expect(row).toMatchObject({ status: "denied", decided_via: "notification" });
    await expect(approveAndExecute(approver(), id, "chat_code", code)).rejects.toThrow("This request is already denied");
    expect(fake.runs).toHaveLength(0);
    await expect(denyApproval(approver(), id, "screen")).rejects.toThrow("This request is already denied");
  });

  it("refuses a non-owner and another account's session", async () => {
    const { id } = await file();
    const techSession: Session = { userId: tech, accountId: account, role: "tech", traceId: randomUUID() };
    await expect(approveAndExecute(techSession, id, "screen")).rejects.toBeInstanceOf(ToolUserError);
    await expect(denyApproval(techSession, id, "screen")).rejects.toBeInstanceOf(ToolUserError);
    const other: Session = { userId: owner2, accountId: randomUUID(), role: "owner", traceId: randomUUID() };
    await expect(approveAndExecute(other, id, "screen")).rejects.toThrow("Approval request not found");
    await expect(getApproval(approver(), "not-a-uuid")).rejects.toThrow("Approval request not found");
    expect(fake.runs).toHaveLength(0);
  });
});
