import { describe, expect, it } from "vitest";
import { allowlistedPostLoginNext } from "../../../auth/post-login-destination";
import { canonicalRedirectUri, clientNames, redirectUriMatches, redirectUriProblem, validateRedirectUris } from "../client-metadata";
import { consentCsrfToken, pkceS256, randomSecret, verifyConsentCsrfToken } from "../crypto";
import { resourceAllowed } from "../authorize";

describe("redirect URI registration", () => {
  it.each([
    ["https://claude.ai/api/mcp/auth_callback", null],
    ["https://chatgpt.com/connector_platform_oauth_redirect", null],
    ["http://localhost:33418/callback", null],
    ["http://127.0.0.1/cb", null],
    ["http://[::1]:8080/cb", null],
  ])("accepts %s", (uri, expected) => {
    expect(redirectUriProblem(uri)).toBe(expected);
  });

  it.each([
    "http://evil.example/cb",
    "http://localhost.evil.example/cb",
    "javascript:alert(1)",
    "cursor://callback",
    "https://claude.ai/cb#frag",
    "https://user:pw@claude.ai/cb",
    `https://claude.ai/${"a".repeat(2001)}`,
    "not a url",
  ])("rejects %s", (uri) => {
    expect(redirectUriProblem(uri)).not.toBeNull();
  });

  it("accepts several callback URLs but bounds the list at 10 and de-duplicates", () => {
    expect(validateRedirectUris([])).toMatchObject({ ok: false });
    expect(validateRedirectUris(Array.from({ length: 6 }, (_, i) => `https://a.example/${i}`))).toMatchObject({ ok: true });
    expect(validateRedirectUris(Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`))).toMatchObject({ ok: false });
    expect(validateRedirectUris(["https://a.example/x", "https://a.example/x"])).toEqual({
      ok: true,
      uris: ["https://a.example/x"],
    });
  });
});

describe("redirect URI matching", () => {
  const registered = ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1:4000/cb?x=1"];
  it("is exact for https", () => {
    expect(redirectUriMatches(registered, "https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(redirectUriMatches(registered, "https://claude.ai/api/mcp/auth_callback/")).toBe(false);
    expect(redirectUriMatches(registered, "https://claude.ai/api/mcp/auth_callback?x=1")).toBe(false);
    expect(redirectUriMatches(registered, "https://claude.ai:443/api/mcp/auth_callback.evil")).toBe(false);
  });
  it("lets the port vary, and treats loopback hosts as the same host", () => {
    expect(redirectUriMatches(registered, "http://127.0.0.1:5555/cb?x=1")).toBe(true);
    expect(redirectUriMatches(registered, "http://127.0.0.1:5555/cb")).toBe(false);
    expect(redirectUriMatches(registered, "http://localhost:4000/cb?x=1")).toBe(true);
    expect(redirectUriMatches(registered, "http://[::1]:4000/cb?x=1")).toBe(true);
    expect(redirectUriMatches(registered, "https://127.0.0.1:4000/cb?x=1")).toBe(false);
    expect(redirectUriMatches(registered, "http://user@localhost:4000/cb?x=1")).toBe(false);
    expect(redirectUriMatches(registered, "http://localhost:4000/cb?x=1#fragment")).toBe(false);
    expect(canonicalRedirectUri(registered, "http://127.0.0.1:4000/cb?x=1")).toBe("http://127.0.0.1:4000/cb?x=1");
    expect(canonicalRedirectUri(registered, "http://localhost:5555/cb?x=1")).toBe("http://127.0.0.1:5555/cb?x=1");
    expect(canonicalRedirectUri(["http://localhost:1/cb"], "http://127.0.0.1:9/cb")).toBe("http://localhost:9/cb");
    expect(canonicalRedirectUri(["http://[::1]:1/cb"], "http://127.0.0.1:9/cb")).toBe("http://[::1]:9/cb");
    const both = ["http://127.0.0.1:4000/cb", "http://[::1]:4000/cb"];
    expect(canonicalRedirectUri(both, "http://[::1]:5555/cb")).toBe("http://[::1]:5555/cb");
    expect(canonicalRedirectUri(both, "http://127.0.0.1:5555/cb")).toBe("http://127.0.0.1:5555/cb");
    expect(canonicalRedirectUri(both, "http://localhost:5555/cb")).toBe("http://127.0.0.1:5555/cb");
  });
});

describe("client names", () => {
  it("derives the audit slug", () => {
    expect(clientNames("Claude", "https://claude.ai/cb")).toEqual({ ok: true, name: "Claude", slug: "claude" });
    expect(clientNames("ChatGPT", "https://chatgpt.com/cb")).toMatchObject({ slug: "chatgpt" });
    expect(clientNames(undefined, "https://claude.ai/cb")).toMatchObject({ name: "claude.ai", slug: "claude-ai" });
    expect(clientNames("  Bad\u0000‮ name  ", "https://a.example/cb")).toMatchObject({ name: "Bad name" });
    expect(clientNames("日本", "https://a.example/cb")).toMatchObject({ slug: "oauth-app" });
  });
  it("rejects long, empty and reserved names", () => {
    expect(clientNames("x".repeat(65), "https://a.example/cb")).toMatchObject({ ok: false });
    expect(clientNames("\u0000", "https://a.example/cb")).toMatchObject({ ok: false });
    expect(clientNames("DoveTails-OS", "https://a.example/cb")).toMatchObject({ ok: false });
    expect(clientNames(42, "https://a.example/cb")).toMatchObject({ ok: false });
  });
});

describe("PKCE and secrets", () => {
  it("matches an independent S256 computation (openssl dgst -sha256 | base64url)", () => {
    expect(pkceS256("dBjftJeZ4CVP-mJ92ZhCB3nsyEO6UEHiHRaD7FGEhj8")).toBe("BGyBA_Rr8YXdfArN48h7HCWuAzSBEhR1Tx27xv--jos");
  });
  it("makes 256-bit base64url secrets", () => {
    const s = randomSecret();
    expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(s, "base64url")).toHaveLength(32);
    expect(randomSecret()).not.toBe(s);
  });
});

describe("consent CSRF token", () => {
  const secret = "s".repeat(40);
  const binding = ["client", "https://claude.ai/cb", "challenge", "state", "resource"];
  it("verifies only for the same user, request and secret, within 15 minutes", () => {
    const now = 1_800_000_000;
    const token = consentCsrfToken(secret, "user-1", binding, now);
    expect(verifyConsentCsrfToken(secret, "user-1", binding, token, now + 60)).toBe(true);
    expect(verifyConsentCsrfToken(secret, "user-2", binding, token, now)).toBe(false);
    expect(verifyConsentCsrfToken(secret, "user-1", [...binding.slice(0, 4), "other"], token, now)).toBe(false);
    expect(verifyConsentCsrfToken("t".repeat(40), "user-1", binding, token, now)).toBe(false);
    expect(verifyConsentCsrfToken(secret, "user-1", binding, token, now + 16 * 60)).toBe(false);
    expect(verifyConsentCsrfToken(secret, "user-1", binding, "", now)).toBe(false);
  });
});

describe("resource parameter", () => {
  const base = "https://fsm.example.test";
  it("accepts this server's MCP URL or a parent of it", () => {
    expect(resourceAllowed("https://fsm.example.test/api/mcp", base)).toBe(true);
    expect(resourceAllowed("https://fsm.example.test/api/mcp/", base)).toBe(true);
    expect(resourceAllowed("https://fsm.example.test", base)).toBe(true);
  });
  it("rejects other origins and other paths", () => {
    expect(resourceAllowed("https://evil.example/api/mcp", base)).toBe(false);
    expect(resourceAllowed("https://fsm.example.test/api/other", base)).toBe(false);
    expect(resourceAllowed("not a url", base)).toBe(false);
  });
});

describe("login next allowlist", () => {
  it("allows the same-origin OAuth authorize path with its query", () => {
    const next = "/api/oauth/authorize?client_id=abc&state=x";
    expect(allowlistedPostLoginNext(next)).toBe(next);
  });
  it.each([
    "/api/oauth/authorize",
    "//evil.example/api/oauth/authorize?x=1",
    "https://evil.example/api/oauth/authorize?x=1",
    "/api/oauth/authorize/../../evil?x",
    "/\\evil.example/api/oauth/authorize?x",
    "/api/oauth/authorizeX?x=1",
  ])("rejects %s", (next) => {
    expect(allowlistedPostLoginNext(next)).toBeNull();
  });
});
