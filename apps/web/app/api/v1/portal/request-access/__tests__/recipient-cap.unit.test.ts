import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Audit fix D15: a sign-in link is sent to one email or phone at most 5 times
// an hour, whichever addresses the requests come from.

const mockQuery = vi.fn();
const mockSendEmail = vi.fn();
const mockSendSms = vi.fn();

vi.mock("@/lib/db", () => ({ query: (...args: unknown[]) => mockQuery(...args) }));
vi.mock("@/lib/email/mailer", () => ({
  sendEmail: (...args: unknown[]) => mockSendEmail(...args),
  appUrl: () => "https://app.example.com",
}));
vi.mock("@/lib/sms/gateway", () => ({
  isSmsGatewayConfigured: () => true,
  sendSmsViaGateway: (...args: unknown[]) => mockSendSms(...args),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { POST } from "../route";
import { _resetStore } from "@/lib/rate-limit";

const CLIENT = { id: "11111111-1111-1111-1111-111111111111", name: "Jane", can_text: true };

function request(body: object, ip: string) {
  return POST(
    new NextRequest("http://localhost/api/v1/portal/request-access", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": ip },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  _resetStore();
  mockQuery.mockReset().mockImplementation(async (sql: string) =>
    sql.includes("portal_magic_links") ? [{ token: "tok" }] : [CLIENT],
  );
  mockSendEmail.mockReset().mockResolvedValue(undefined);
  mockSendSms.mockReset().mockResolvedValue({ ok: true });
});

describe("POST /api/v1/portal/request-access recipient cap", () => {
  it("sends at most 5 emails an hour to one address from 6 different clients", async () => {
    for (let i = 0; i < 6; i++) {
      const res = await request({ email: "Jane@Example.com" }, `203.0.113.${i}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(mockSendEmail).toHaveBeenCalledTimes(5);
  });

  it("sends at most 5 texts an hour to one phone, however the number is written", async () => {
    const formats = ["(413) 555-0101", "413-555-0101", "+1 413 555 0101", "4135550101", "413.555.0101", "1-413-555-0101"];
    for (let i = 0; i < formats.length; i++) {
      expect((await request({ phone: formats[i] }, `198.51.100.${i}`)).status).toBe(200);
    }
    expect(mockSendSms).toHaveBeenCalledTimes(5);
  });

  it("caps each recipient separately", async () => {
    for (let i = 0; i < 5; i++) await request({ email: "a@example.com" }, `203.0.113.${i}`);
    await request({ email: "b@example.com" }, "203.0.113.50");
    expect(mockSendEmail).toHaveBeenCalledTimes(6);
  });
});

describe("POST /api/v1/portal/request-access email", () => {
  it("shows a client name containing markup as plain text", async () => {
    mockQuery.mockImplementation(async (sql: string) =>
      sql.includes("portal_magic_links") ? [{ token: "tok" }] : [{ ...CLIENT, name: `<img src=x onerror=alert(1)> Smith` }],
    );
    await request({ email: "jane@example.com" }, "203.0.113.90");
    const { html } = mockSendEmail.mock.calls[0][0] as { html: string };
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("Hi &lt;img, click below");
  });
});
