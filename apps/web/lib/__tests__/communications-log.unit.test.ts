import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.fn();

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}));

import { logCommunication } from "../communications-log";

describe("logCommunication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps communication fields to insert parameters", async () => {
    mockQuery.mockResolvedValueOnce([]);

    await logCommunication({
      accountId: "account-1",
      channel: "email",
      direction: "outbound",
      outcome: "sent",
      clientId: "client-1",
      bookingRequestId: "booking-1",
      jobId: "job-1",
      visitId: "visit-1",
      bodyPreview: "Preview text",
      initiatedBy: "user-1",
      externalId: "provider-1",
      counterpartAddress: "pat@example.test",
      threadRef: "thread-1",
      recipientAddress: "jobs@example.test",
    });

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain("INSERT INTO communications_log");
    expect(mockQuery.mock.calls[0][1]).toEqual([
      "account-1",
      "email",
      "outbound",
      "sent",
      "client-1",
      "booking-1",
      "job-1",
      "visit-1",
      "Preview text",
      "user-1",
      "provider-1",
      null,
      null,
      "pat@example.test",
      "thread-1",
      "jobs@example.test",
      false,
    ]);
  });

  it("defaults optional ids and metadata to null", async () => {
    mockQuery.mockResolvedValueOnce([]);

    await logCommunication({
      accountId: "account-1",
      channel: "phone",
      direction: "outbound",
      outcome: "left_voicemail",
    });

    expect(mockQuery.mock.calls[0][1]).toEqual([
      "account-1",
      "phone",
      "outbound",
      "left_voicemail",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      false,
    ]);
  });

  it("marks a templated or system send as automated", async () => {
    mockQuery.mockResolvedValueOnce([{ id: "log-2" }]);
    await logCommunication({
      accountId: "account-1",
      channel: "sms",
      direction: "outbound",
      outcome: "sent",
      initiatedBy: "user-1",
      isAutomated: true,
    });
    expect(mockQuery.mock.calls[0][0]).toContain("is_automated");
    expect((mockQuery.mock.calls[0][1] as unknown[])[16]).toBe(true);
  });

  it("leaves logged_at to its default (the write time)", async () => {
    mockQuery.mockResolvedValueOnce([]);
    await logCommunication({ accountId: "a", channel: "sms", direction: "inbound", outcome: "received" });
    expect(mockQuery.mock.calls[0][0]).not.toContain("logged_at");
  });

  it("records a call's duration and when it happened", async () => {
    mockQuery.mockResolvedValueOnce([{ id: "log-1" }]);
    const at = new Date("2026-11-27T15:00:00Z");

    const id = await logCommunication({
      accountId: "account-1",
      channel: "phone",
      direction: "inbound",
      outcome: "answered",
      durationSeconds: 240,
      occurredAt: at,
    });

    expect(id).toBe("log-1");
    const params = mockQuery.mock.calls[0][1] as unknown[];
    expect(params.slice(11, 13)).toEqual([240, at]);
    expect(mockQuery.mock.calls[0][0]).toContain("COALESCE($13, now())");
  });
});
