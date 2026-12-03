import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Audit 2026-12-02 (H): the login limit keyed on the client-controlled first
// X-Forwarded-For value and counted successful logins too.

const mockQuery = vi.fn();
const mockCompare = vi.fn();

vi.mock("@/lib/db", () => ({ query: (...args: unknown[]) => mockQuery(...args) }));
vi.mock("bcryptjs", () => ({ compare: (...args: unknown[]) => mockCompare(...args) }));
vi.mock("@/lib/auth/session", () => ({
  createSession: vi.fn(async () => "session-token"),
  setSessionCookie: vi.fn(async () => undefined),
}));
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

function attempt(headers: Record<string, string>, password = "wrong-password") {
  return POST(
    new NextRequest("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email: USER.email, password }),
    }),
  );
}

beforeEach(() => {
  _resetStore();
  mockQuery.mockReset().mockResolvedValue([USER]);
  mockCompare.mockReset().mockImplementation(async (password: string) => password === "right-password");
  delete process.env.E2E_DISABLE_LOGIN_RATE_LIMIT;
});

describe("POST /api/v1/auth/login rate limit", () => {
  it("blocks the 6th failed attempt from one client", async () => {
    const peer = { "x-real-ip": "192.168.40.50" };
    for (let i = 0; i < 5; i++) expect((await attempt(peer)).status).toBe(401);
    expect((await attempt(peer)).status).toBe(429);
  });

  it("blocks rotating forged X-Forwarded-For / CF-Connecting-IP from an untrusted peer", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await attempt({
        "x-real-ip": "192.168.40.50",
        "x-forwarded-for": `1.2.3.${i}`,
        "cf-connecting-ip": `5.6.7.${i}`,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("keys tunnel visitors separately by CF-Connecting-IP", async () => {
    for (let i = 0; i < 5; i++) {
      await attempt({ "x-real-ip": "172.30.10.2", "cf-connecting-ip": "203.0.113.7" });
    }
    expect((await attempt({ "x-real-ip": "172.30.10.2", "cf-connecting-ip": "203.0.113.7" })).status).toBe(429);
    expect((await attempt({ "x-real-ip": "172.30.10.2", "cf-connecting-ip": "198.51.100.9" })).status).toBe(401);
  });

  it("does not count successful logins", async () => {
    const peer = { "x-real-ip": "192.168.40.51" };
    for (let i = 0; i < 8; i++) expect((await attempt(peer, "right-password")).status).toBe(200);
    expect((await attempt(peer)).status).toBe(401);
  });

  it("counts an unknown email as a failure", async () => {
    mockQuery.mockResolvedValue([]);
    const peer = { "x-real-ip": "192.168.40.52" };
    for (let i = 0; i < 5; i++) expect((await attempt(peer)).status).toBe(401);
    expect((await attempt(peer)).status).toBe(429);
  });

  it("blocks parallel guesses past the limit while the password checks are in flight", async () => {
    mockCompare.mockImplementation(() => new Promise((r) => setTimeout(() => r(false), 20)));
    const peer = { "x-real-ip": "192.168.40.53" };
    const statuses = (await Promise.all(Array.from({ length: 10 }, () => attempt(peer)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
  });
});
