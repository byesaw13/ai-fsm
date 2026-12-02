import { describe, expect, it, beforeEach, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    AUTH_SECRET: "unit-test-auth-secret-at-least-32-characters!!",
    GOOGLE_OAUTH_CLIENT_ID: "client-id",
    GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
    MCP_PUBLIC_BASE_URL: "https://app.mydovetails.com",
  }),
}));

import {
  authUrl,
  gmailRedirectUri,
  signGmailState,
  verifyGmailState,
} from "../oauth";

describe("gmail oauth", () => {
  beforeEach(() => vi.useRealTimers());

  it("authUrl asks for exactly the readonly scope, offline, consent, hinted mailbox", () => {
    const u = new URL(authUrl("st", "https://app.mydovetails.com/api/gmail/callback"));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("login_hint")).toBe("nicolasgaron@mydovetails.com");
    expect(u.searchParams.get("state")).toBe("st");
    expect(u.searchParams.get("redirect_uri")).toBe("https://app.mydovetails.com/api/gmail/callback");
  });

  it("derives the redirect URI from the public base URL", () => {
    expect(gmailRedirectUri(new Request("http://internal:3000/x"))).toBe(
      "https://app.mydovetails.com/api/gmail/callback",
    );
  });

  it("state is bound to the user and expires", () => {
    const state = signGmailState("user-1");
    expect(verifyGmailState("user-1", state)).toBe(true);
    expect(verifyGmailState("user-2", state)).toBe(false);
    expect(verifyGmailState("user-1", "garbage")).toBe(false);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    expect(verifyGmailState("user-1", state)).toBe(false);
  });
});
