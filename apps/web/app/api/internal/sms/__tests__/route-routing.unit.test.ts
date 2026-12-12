import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.SMS_INTERNAL_KEY = "test-key";
  return {
    logCommunication: vi.fn(),
    phoneEventLogged: vi.fn(),
    query: vi.fn(),
    queryOne: vi.fn(),
    fileSms: vi.fn(),
    classifySms: vi.fn(),
    getClientContext: vi.fn(),
    getNumberContext: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({ getPool: vi.fn(), query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/communications-log", () => ({
  logCommunication: m.logCommunication,
  phoneEventLogged: m.phoneEventLogged,
}));
vi.mock("@/lib/sms/gateway", () => ({ isSmsGatewayConfigured: () => false, sendSmsViaGateway: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/sms/lead", () => ({ fileSms: m.fileSms }));
vi.mock("@/lib/sms/classify", () => ({ classifySms: m.classifySms }));
vi.mock("@/lib/sms/context", () => ({ getClientContext: m.getClientContext, getNumberContext: m.getNumberContext }));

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
  fit: "accept",
  fit_reason: "Small repair",
};

const FILED = {
  clientId: "client-1",
  clientName: "Karen",
  isNewClient: false,
  job: null as { id: string; title: string } | null,
  requestId: null as string | null,
  requestCreated: false,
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

describe("POST /api/internal/sms filing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.query.mockResolvedValue([]);
    m.logCommunication.mockResolvedValue("log-1");
    m.phoneEventLogged.mockResolvedValue(false);
    m.fileSms.mockResolvedValue({ ...FILED, job: { id: "open-job", title: "Insulation repair, Kendall Pond" } });
    m.getNumberContext.mockResolvedValue({ openEstimates: [], recentJobs: [], recentMessages: [] });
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

  it("adds a new-inquiry text to the customer's open job instead of making a lead", async () => {
    const res = await post({ external_id: "ext-1" });
    const json = await res.json();
    expect(m.fileSms).toHaveBeenCalledWith(expect.objectContaining({ makeLead: true }));
    expect(json.job_id).toBe("open-job");
    expect(json.request_id).toBeNull();
    expect(json.notification.body).toContain("Added to open job: Insulation repair, Kendall Pond");
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining("SET client_id"), ["log-1", "client-1", "open-job", null]);
  });

  it("makes a lead, not a job, when the customer has nothing open (TASK-275)", async () => {
    m.fileSms.mockResolvedValue({ ...FILED, requestId: "req-1", requestCreated: true });
    const json = await (await post({ external_id: "ext-2" })).json();
    expect(json.job_id).toBeNull();
    expect(json.request_id).toBe("req-1");
    expect(json.notification.body).toContain("New lead — review the request");
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining("booking_request_id"), ["log-1", "client-1", null, "req-1"]);
  });

  it("files a second inquiry on the open request instead of another lead", async () => {
    m.fileSms.mockResolvedValue({ ...FILED, requestId: "req-1", requestCreated: false });
    const json = await (await post({ external_id: "ext-2b" })).json();
    expect(json.request_id).toBe("req-1");
    expect(json.notification.body).toContain("Added to open request");
  });

  it("never makes a lead from a low-confidence new inquiry", async () => {
    m.classifySms.mockResolvedValue({ ...AI, confidence: "low" });
    m.fileSms.mockResolvedValue({ ...FILED });
    const json = await (await post({ external_id: "ext-3" })).json();
    expect(m.fileSms).toHaveBeenCalledWith(expect.objectContaining({ makeLead: false }));
    expect(json.needs_review).toBe(true);
    expect(json.request_id).toBeNull();
    expect(json.notification.body).toContain("Needs review (low confidence)");
  });

  it("does not make a lead for a question, even a confident one", async () => {
    m.classifySms.mockResolvedValue({ ...AI, message_type: "question" });
    await post({ external_id: "ext-3b" });
    expect(m.fileSms).toHaveBeenCalledWith(expect.objectContaining({ makeLead: false }));
  });

  it("files a low-confidence text on the open job", async () => {
    m.classifySms.mockResolvedValue({ ...AI, message_type: "other_business", confidence: "low" });
    const json = await (await post({ external_id: "ext-4" })).json();
    expect(json.job_id).toBe("open-job");
    expect(json.needs_review).toBe(true);
  });

  it("does not make a client from an unclear first text from an unknown number", async () => {
    m.queryOne.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM accounts")) return { account_id: "acct", user_id: "user" };
      return null;
    });
    m.classifySms.mockResolvedValue({ ...AI, message_type: "question", confidence: "low" });
    const json = await (await post({ external_id: "ext-5" })).json();
    expect(m.fileSms).not.toHaveBeenCalled();
    expect(m.getNumberContext).toHaveBeenCalledWith("acct", "6035551234");
    expect(json.client_id).toBeNull();
    expect(json.needs_review).toBe(true);
    expect(json.notification.body).toContain("Unknown number, unclear text");
  });

  it("still logs the text and flags it when filing fails", async () => {
    m.fileSms.mockRejectedValue(new Error("db down"));
    const json = await (await post({ external_id: "ext-6" })).json();
    expect(m.logCommunication).toHaveBeenCalled();
    expect(json.needs_review).toBe(true);
    expect(json.notification.body).toContain("Could not file this text");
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
