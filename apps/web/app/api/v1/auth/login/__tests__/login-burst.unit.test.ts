import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Audit fix T4 (D11/D17): more than 20 failed logins on one account in an hour
// raises one owner alert (push + email + inbox) through an attention event. It
// never blocks a login.

const mockQuery = vi.fn();
const mockCompare = vi.fn();
const mockEmit = vi.fn();
const dbClient = { query: vi.fn(async () => ({ rows: [] })), release: vi.fn() };

vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  getPool: () => ({ connect: async () => dbClient }),
}));
vi.mock("bcryptjs", () => ({ compare: (...args: unknown[]) => mockCompare(...args) }));
vi.mock("@/lib/auth/session", () => ({
  createSession: vi.fn(async () => "session-token"),
  setSessionCookie: vi.fn(async () => undefined),
}));
vi.mock("@/lib/attention/emit", () => ({ emitAttentionEvent: (...args: unknown[]) => mockEmit(...args) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { POST } from "../route";
import { _resetStore } from "@/lib/rate-limit";

const USER = {
  id: "00000000-0000-0000-0000-000000000001",
  email: "owner@example.com",
  full_name: "Owner",
  role: "owner",
  account_id: "00000000-0000-0000-0000-000000000002",
  password_hash: "hash",
};

/** One wrong-password attempt from its own address, so the per-IP limit never applies. */
async function failFrom(i: number) {
  return POST(
    new NextRequest("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "172.30.10.2", "cf-connecting-ip": `203.0.113.${i}` },
      body: JSON.stringify({ email: USER.email, password: "wrong-password" }),
    }),
  );
}

beforeEach(() => {
  _resetStore();
  mockQuery.mockReset().mockResolvedValue([USER]);
  mockCompare.mockReset().mockResolvedValue(false);
  mockEmit.mockReset().mockResolvedValue("event-id");
  dbClient.query.mockClear();
});

describe("failed-login burst alert", () => {
  it("sends nothing for 20 failures, one alert on the 21st, none on the 22nd", async () => {
    for (let i = 1; i <= 20; i++) await failFrom(i);
    expect(mockEmit).not.toHaveBeenCalled();
    expect((await failFrom(21)).status).toBe(401);
    expect(mockEmit).toHaveBeenCalledTimes(1);
    await failFrom(22);
    expect(mockEmit).toHaveBeenCalledTimes(1);
  });

  it("emits auth.login_burst on the owner user, linking to settings", async () => {
    for (let i = 1; i <= 21; i++) await failFrom(i);
    const [, input] = mockEmit.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(input).toMatchObject({
      accountId: USER.account_id,
      type: "auth.login_burst",
      entityType: "user",
      entityId: USER.id,
      href: "/app/settings",
    });
    expect(String(input.dedupeKey)).toMatch(/^login-burst:/);
    expect(JSON.stringify(input)).not.toContain("wrong-password");
  });

  it("runs the event in its own transaction", async () => {
    for (let i = 1; i <= 21; i++) await failFrom(i);
    const sql = dbClient.query.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(sql).toEqual(["BEGIN", "COMMIT"]);
    expect(dbClient.release).toHaveBeenCalled();
  });

  it("still answers 401 when the alert fails", async () => {
    mockEmit.mockRejectedValue(new Error("db down"));
    for (let i = 1; i <= 20; i++) await failFrom(i);
    expect((await failFrom(21)).status).toBe(401);
  });

  it("sends one alert when two failures cross the threshold together", async () => {
    let release: () => void = () => undefined;
    mockEmit.mockImplementation(() => new Promise((r) => { release = () => r("event-id"); }));
    for (let i = 1; i <= 20; i++) await failFrom(i);
    const first = failFrom(21);
    const second = failFrom(22);
    await new Promise((r) => setTimeout(r, 10));
    release();
    await Promise.all([first, second]);
    expect(mockEmit).toHaveBeenCalledTimes(1);
  });
});
