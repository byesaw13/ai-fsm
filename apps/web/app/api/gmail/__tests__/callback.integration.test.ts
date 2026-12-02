/**
 * Integration: /api/gmail/callback stores an encrypted refresh token for the
 * owner, refuses bad state / non-owners / the wrong mailbox.
 *
 * Tier 3. Skipped unless TEST_DATABASE_URL is set. Google is stubbed.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool } from "pg";

const RUN = !!process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://unused";
  process.env.AUTH_SECRET = "integration-auth-secret-at-least-32-chars!!";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "client-id";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "client-secret";
  process.env.MCP_PUBLIC_BASE_URL = "https://app.mydovetails.com";
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
});

const sessionRef = vi.hoisted(() => ({
  current: null as null | { userId: string; accountId: string; role: string },
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => sessionRef.current,
}));

import { GET } from "../callback/route";
import { signGmailState } from "@/lib/gmail/oauth";
import { decryptJson } from "@/lib/crypto";

const RAW_REFRESH = "1//raw-refresh-token-must-never-leak";

function stubGoogle(email: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({ access_token: "ya29.access", refresh_token: RAW_REFRESH }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ emailAddress: email }), { status: 200 });
    }),
  );
}

describe.skipIf(!RUN)("GET /api/gmail/callback", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let owner: { userId: string; accountId: string };
  const logSpy = vi.spyOn(console, "log");
  const errSpy = vi.spyOn(console, "error");

  const call = (state: string) =>
    GET(new NextRequest(`https://app.mydovetails.com/api/gmail/callback?code=abc&state=${encodeURIComponent(state)}`));
  const gmailRow = async () =>
    (await admin.query(`SELECT * FROM integration_settings WHERE provider = 'gmail'`)).rows[0];

  beforeAll(async () => {
    const { rows } = await admin.query(
      `SELECT id, account_id FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1`,
    );
    owner = { userId: rows[0].id, accountId: rows[0].account_id };
    await admin.query(`DELETE FROM integration_settings WHERE provider = 'gmail'`);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await admin.query(`DELETE FROM integration_settings WHERE provider = 'gmail'`);
  });
  afterAll(async () => {
    await admin.end();
  });

  it("rejects a bad state with 400 and stores nothing", async () => {
    sessionRef.current = { ...owner, role: "owner" };
    stubGoogle("nicolasgaron@mydovetails.com");
    const res = await call("forged");
    expect(res.status).toBe(400);
    expect(await gmailRow()).toBeUndefined();
  });

  it("rejects a non-owner with 403", async () => {
    sessionRef.current = { ...owner, role: "admin" };
    stubGoogle("nicolasgaron@mydovetails.com");
    const res = await call(signGmailState(owner.userId));
    expect(res.status).toBe(403);
    expect(await gmailRow()).toBeUndefined();
  });

  it("stores an encrypted refresh token and never leaks it", async () => {
    sessionRef.current = { ...owner, role: "owner" };
    stubGoogle("nicolasgaron@mydovetails.com");
    const res = await call(signGmailState(owner.userId));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("gmail=connected");

    const row = await gmailRow();
    expect(row.status).toBe("connected");
    expect(row.config).toMatchObject({ email: "nicolasgaron@mydovetails.com", connected_by: owner.userId });
    expect((row.secrets as Buffer).includes(Buffer.from(RAW_REFRESH))).toBe(false);
    expect(JSON.stringify(row)).not.toContain(RAW_REFRESH);
    expect(decryptJson<{ refresh_token: string }>(row.secrets).refresh_token).toBe(RAW_REFRESH);
    expect(res.headers.get("location")).not.toContain(RAW_REFRESH);
    expect(JSON.stringify([logSpy.mock.calls, errSpy.mock.calls])).not.toContain(RAW_REFRESH);
  });

  it("refuses a different Google account", async () => {
    sessionRef.current = { ...owner, role: "owner" };
    stubGoogle("someone.else@gmail.com");
    const res = await call(signGmailState(owner.userId));
    expect(decodeURIComponent(res.headers.get("location") ?? "")).toContain(
      "Connect nicolasgaron@mydovetails.com",
    );
    expect(await gmailRow()).toBeUndefined();
  });
});
