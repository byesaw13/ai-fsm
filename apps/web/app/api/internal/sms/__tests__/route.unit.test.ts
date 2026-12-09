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
});
