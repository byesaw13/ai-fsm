import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.SMS_INTERNAL_KEY = "test-key";
  return {
    logCommunication: vi.fn(),
    phoneEventLogged: vi.fn(),
    query: vi.fn(),
    queryOne: vi.fn(),
    createJob: vi.fn(),
    classifySms: vi.fn(),
    getClientContext: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({ getPool: vi.fn(), query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/communications-log", () => ({
  logCommunication: m.logCommunication,
  phoneEventLogged: m.phoneEventLogged,
}));
vi.mock("@/lib/sms/gateway", () => ({ isSmsGatewayConfigured: () => false, sendSmsViaGateway: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/jobs/create-job", () => ({ createJob: m.createJob }));
vi.mock("@/lib/sms/classify", () => ({ classifySms: m.classifySms }));
vi.mock("@/lib/sms/context", () => ({ getClientContext: m.getClientContext }));

import { NextRequest } from "next/server";
import { POST } from "../route";

const AI = {
  is_business: true,
  message_type: "new_inquiry",
  confidence: "high",
  customer_name: null,
  job_title: "Insulate exposed pipes",
  job_type: "repair",
  description: "Pipes need insulation",
  urgency: "this_week",
  reply: "Thanks! Nick @ Dovetails",
  target_estimate_id: null,
};

function post(body: Record<string, unknown>) {
  return POST(
    new NextRequest("http://localhost/api/internal/sms", {
      method: "POST",
      headers: { "x-api-key": "test-key", "content-type": "application/json" },
      body: JSON.stringify({ phone: "+1 (603) 555-1234", message: "Hey Nick, it's me again", ...body }),
    }),
  );
}

describe("POST /api/internal/sms job routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.query.mockResolvedValue([]);
    m.logCommunication.mockResolvedValue("log-1");
    m.phoneEventLogged.mockResolvedValue(false);
    m.createJob.mockResolvedValue({ id: "new-job" });
    m.queryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM accounts")) return { account_id: "acct", user_id: "user" };
      if (sql.includes("FROM communications_log")) return null;
      if (sql.includes("FROM clients")) return { id: "client-1", name: "Karen", sms_consent: true, sms_consent_at: null };
      return null;
    });
    m.getClientContext.mockResolvedValue({
      openEstimates: [],
      recentJobs: [{ id: "open-job", title: "Insulation repair, Kendall Pond", status: "draft" }],
      recentMessages: [],
    });
    m.classifySms.mockResolvedValue({ ...AI });
  });

  it("adds a new-inquiry text to the customer's open job instead of making another draft", async () => {
    const res = await post({ external_id: "ext-1" });
    const json = await res.json();
    expect(m.createJob).not.toHaveBeenCalled();
    expect(json.job_id).toBe("open-job");
    expect(json.notification.body).toContain("Added to open job: Insulation repair, Kendall Pond");
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining("SET job_id"), ["open-job", "log-1"]);
  });

  it("still creates a draft job when the customer has no open job", async () => {
    m.getClientContext.mockResolvedValue({
      openEstimates: [],
      recentJobs: [{ id: "old", title: "Washer install", status: "completed" }],
      recentMessages: [],
    });
    const json = await (await post({ external_id: "ext-2" })).json();
    expect(m.createJob).toHaveBeenCalledTimes(1);
    expect(json.job_id).toBe("new-job");
  });

  it("never creates a job from a low-confidence guess", async () => {
    m.getClientContext.mockResolvedValue({ openEstimates: [], recentJobs: [], recentMessages: [] });
    m.classifySms.mockResolvedValue({ ...AI, message_type: "other_business", confidence: "low" });
    const json = await (await post({ external_id: "ext-3" })).json();
    expect(m.createJob).not.toHaveBeenCalled();
    expect(json.job_id).toBeNull();
    expect(json.needs_review).toBe(true);
  });

  it("files a low-confidence text on the open job", async () => {
    m.classifySms.mockResolvedValue({ ...AI, message_type: "other_business", confidence: "low" });
    const json = await (await post({ external_id: "ext-4" })).json();
    expect(m.createJob).not.toHaveBeenCalled();
    expect(json.job_id).toBe("open-job");
  });

  it("skips a text re-sent from a new phone install before classifying it", async () => {
    m.phoneEventLogged.mockResolvedValue(true);
    const json = await (
      await post({ external_id: "phone-sms-in:new-device:sms:17:1796163918454" })
    ).json();
    expect(json).toEqual({ duplicate: true });
    expect(m.phoneEventLogged).toHaveBeenCalledWith(
      "acct",
      "phone-sms-in:new-device:sms:17:1796163918454",
      "6035551234",
    );
    expect(m.classifySms).not.toHaveBeenCalled();
    expect(m.logCommunication).not.toHaveBeenCalled();
  });

  it("records an inbound phone text at the time it was sent", async () => {
    await post({ external_id: "phone-sms-in:dev:sms:17:1796163918454" });
    expect(m.logCommunication).toHaveBeenCalledWith(
      expect.objectContaining({ occurredAt: new Date(1796163918454) }),
    );
  });
});
