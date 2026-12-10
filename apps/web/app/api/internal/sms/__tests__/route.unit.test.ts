import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.SMS_INTERNAL_KEY = "test-key";
  return {
  logCommunication: vi.fn(),
  query: vi.fn(),
  queryOne: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({
  getPool: vi.fn(),
  query: m.query,
  queryOne: m.queryOne,
}));
vi.mock("@/lib/communications-log", () => ({ logCommunication: m.logCommunication, phoneEventLogged: async () => false }));
vi.mock("@/lib/sms/gateway", () => ({
  isSmsGatewayConfigured: () => false,
  sendSmsViaGateway: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/jobs/create-job", () => ({ createJob: vi.fn() }));


import { NextRequest } from "next/server";
import { POST } from "../route";
import { MARKETING_ASK } from "@/lib/sms/consent";

const inbound = (message: string, external_id: string) =>
  POST(
    new NextRequest("http://localhost/api/internal/sms", {
      method: "POST",
      headers: { "x-api-key": "test-key", "content-type": "application/json" },
      body: JSON.stringify({ phone: "+1 (603) 555-1234", message, external_id }),
    }),
  );
const sqlCalls = () => m.query.mock.calls.map((c) => String(c[0]));

describe("POST /api/internal/sms", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.query.mockResolvedValue([]);
    m.logCommunication.mockResolvedValue("log-1");
    m.queryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM accounts")) return { account_id: "acct", user_id: "user" };
      if (sql.includes("FROM communications_log")) return null; // not a duplicate
      return { id: "client-1", name: "Pat Lee", sms_consent: true, sms_consent_at: null };
    });
  });

  it("records the sender's 10 digits as the counterpart of an inbound text", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/internal/sms", {
        method: "POST",
        headers: { "x-api-key": "test-key", "content-type": "application/json" },
        body: JSON.stringify({ phone: "+1 (603) 555-1234", message: "STOP", external_id: "ext-1" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(m.logCommunication).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "sms",
        direction: "inbound",
        counterpartAddress: "6035551234",
      }),
    );
  });

  it("STOP also turns marketing off (TASK-273)", async () => {
    await inbound("STOP", "ext-stop");
    const stop = sqlCalls().find((q) => q.includes("sms_consent_source = 'sms_stop'"))!;
    expect(stop).toContain("marketing_consent = false");
  });

  it("YES right after our marketing question turns marketing on, and confirms nothing", async () => {
    m.queryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM accounts")) return { account_id: "acct", user_id: "user" };
      if (sql.includes("direction = 'outbound'")) return { body_preview: `Thanks for having us! ${MARKETING_ASK}` };
      if (sql.includes("FROM communications_log")) return null;
      return { id: "client-1", name: "Pat Lee", sms_consent: true, sms_consent_at: null };
    });
    const res = await inbound("Yes!", "ext-yes");
    expect((await res.json()).message_type).toBe("marketing_opt_in");
    expect(sqlCalls().some((q) => q.includes("marketing_consent = true") && q.includes("'sms_yes'"))).toBe(true);
    expect(sqlCalls().some((q) => q.includes("customer_confirmed_at"))).toBe(false);
  });

  it("YES without a pending marketing question never turns marketing on", async () => {
    await inbound("YES", "ext-yes2");
    expect(sqlCalls().some((q) => q.includes("marketing_consent = true"))).toBe(false);
  });
});
