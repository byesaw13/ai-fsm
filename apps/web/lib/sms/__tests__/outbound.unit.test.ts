import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.fn();
const mockQueryOne = vi.fn();
const mockLogCommunication = vi.fn();

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  queryOne: (...args: unknown[]) => mockQueryOne(...args),
}));

vi.mock("@/lib/communications-log", () => ({
  logCommunication: (...args: unknown[]) => mockLogCommunication(...args),
}));

describe("logOutboundSms", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes outbound sms via logCommunication", async () => {
    mockLogCommunication.mockResolvedValue("comm-1");
    const { logOutboundSms } = await import("../outbound");
    const id = await logOutboundSms({
      accountId: "acct",
      clientId: "client",
      jobId: "job",
      bodyPreview: "Hello",
      outcome: "sent",
      externalId: "msg-1",
      initiatedBy: "user-1",
      phone: "+1 (603) 555-1234",
    });
    expect(id).toBe("comm-1");
    expect(mockLogCommunication).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "sms",
        direction: "outbound",
        outcome: "sent",
        bodyPreview: "Hello",
        externalId: "msg-1",
        counterpartAddress: "6035551234",
      })
    );
  });
});

describe("logOutboundSms automated flag", () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes isAutomated through, default false", async () => {
    mockLogCommunication.mockResolvedValue("comm-2");
    const { logOutboundSms } = await import("../outbound");
    await logOutboundSms({ accountId: "a", clientId: null, bodyPreview: "x", outcome: "sent", isAutomated: true });
    await logOutboundSms({ accountId: "a", clientId: null, bodyPreview: "x", outcome: "sent" });
    expect(mockLogCommunication.mock.calls[0][0].isAutomated).toBe(true);
    expect(mockLogCommunication.mock.calls[1][0].isAutomated).toBe(false);
  });
});

describe("updateOutboundSmsOutcome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns true when a row was updated", async () => {
    mockQuery.mockResolvedValue([{ id: "comm-1" }]);
    const { updateOutboundSmsOutcome } = await import("../outbound");
    const ok = await updateOutboundSmsOutcome("acct", "msg-1", "delivered");
    expect(ok).toBe(true);
    expect(mockQuery.mock.calls[0][0]).toMatch(/UPDATE communications_log/i);
  });

  it("returns false when no row matched", async () => {
    mockQuery.mockResolvedValue([]);
    const { updateOutboundSmsOutcome } = await import("../outbound");
    expect(await updateOutboundSmsOutcome("acct", "missing", "failed")).toBe(false);
  });
});
