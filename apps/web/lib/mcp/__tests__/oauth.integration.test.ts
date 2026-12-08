/**
 * Integration tests for MCP OAuth 2.1 sign-in (TASK-261 step 3).
 *
 * The route handlers run as the restricted ai_fsm_web role (NOBYPASSRLS), so
 * the SECURITY DEFINER functions and RLS policies of migration 225 are real.
 * The happy path drives the MCP SDK's own OAuth client (discovery, dynamic
 * registration, PKCE, token exchange) against the handlers through an
 * in-process fetch; the consent step is a browser POST with the owner cookie.
 *
 * Needs TEST_DATABASE_URL (seeding, superuser) and TEST_RUNTIME_DATABASE_URL
 * (ai_fsm_web); skipped when either is unset.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

const BASE = "https://fsm.example.test";
vi.mock("../../env", () => ({
  getEnv: () => ({
    DATABASE_URL: process.env.TEST_RUNTIME_DATABASE_URL,
    AUTH_SECRET: "oauth-integration-secret-0123456789-abcdefghij",
    MCP_PUBLIC_BASE_URL: "https://fsm.example.test",
  }),
}));

import { POST as mcpPost } from "../../../app/api/mcp/route";
import { GET as protectedResource } from "../../../app/.well-known/oauth-protected-resource/route";
import { GET as protectedResourceSuffixed } from "../../../app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as authServer } from "../../../app/.well-known/oauth-authorization-server/route";
import { POST as register } from "../../../app/api/oauth/register/route";
import { GET as authorizeGet, POST as authorizePost } from "../../../app/api/oauth/authorize/route";
import { POST as token } from "../../../app/api/oauth/token/route";
import { POST as revoke } from "../../../app/api/oauth/revoke/route";
import { allowlistedPostLoginNext } from "../../auth/post-login-destination";
import { createSession } from "../../auth/session";
import { getPool } from "../../db";
import { _resetStore } from "../../rate-limit";
import { authenticateMcp } from "../auth";
import { revokeConnectedApp } from "../oauth/store";

const enabled = !!process.env.TEST_DATABASE_URL && !!process.env.TEST_RUNTIME_DATABASE_URL;
if (process.env.CI && !enabled) {
  throw new Error("oauth integration requires TEST_DATABASE_URL and TEST_RUNTIME_DATABASE_URL");
}

const MCP_URL = `${BASE}/api/mcp`;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

/** Route HTTP calls straight into the handlers, as Next would. */
const routeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const req = new Request(input, init);
  const { pathname } = new URL(req.url);
  const get = req.method === "GET";
  if (pathname === "/.well-known/oauth-protected-resource" && get) return protectedResource(req);
  if (pathname === "/.well-known/oauth-protected-resource/api/mcp" && get) return protectedResourceSuffixed(req);
  if (pathname === "/.well-known/oauth-authorization-server" && get) return authServer(req);
  if (pathname === "/api/oauth/register" && req.method === "POST") return register(req);
  if (pathname === "/api/oauth/token" && req.method === "POST") return token(req);
  if (pathname === "/api/oauth/revoke" && req.method === "POST") return revoke(req);
  if (pathname === "/api/mcp" && req.method === "POST") return mcpPost(req);
  return new Response("not found", { status: 404 });
};

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function form(fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  };
}

async function registerClient(meta: Record<string, unknown>): Promise<Response> {
  return register(
    new Request(`${BASE}/api/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(meta),
    }),
  );
}

async function registerPublic(name = "Claude", redirect = CALLBACK): Promise<string> {
  const res = await registerClient({
    client_name: name,
    redirect_uris: [redirect],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}): string {
  const url = new URL(`${BASE}/api/oauth/authorize`);
  const params: Record<string, string> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-123",
    resource: MCP_URL,
    ...extra,
  };
  for (const [k, v] of Object.entries(params)) if (v !== "") url.searchParams.set(k, v);
  return url.toString();
}

/** The consent form's hidden fields, as a browser would submit them. */
function consentFields(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    fields[m[1]] = m[2].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  }
  return fields;
}

async function consent(cookie: string, url: string, decision = "approve"): Promise<Response> {
  const page = await authorizeGet(new Request(url, { headers: { cookie } }));
  expect(page.status).toBe(200);
  const fields = consentFields(await page.text());
  return authorizePost(
    new Request(`${BASE}/api/oauth/authorize`, form({ ...fields, decision }, { cookie, origin: BASE })),
  );
}

async function approve(cookie: string, clientId: string, challenge: string): Promise<string> {
  const res = await consent(cookie, authorizeUrl(clientId, challenge));
  expect(res.status).toBe(303);
  const location = new URL(res.headers.get("location")!);
  expect(location.origin + location.pathname).toBe(CALLBACK);
  expect(location.searchParams.get("state")).toBe("st-123");
  expect(location.searchParams.get("iss")).toBe(BASE);
  return location.searchParams.get("code")!;
}

async function exchange(fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
  return token(new Request(`${BASE}/api/oauth/token`, form(fields, headers)));
}

async function codeTokens(clientId: string, code: string, verifier: string): Promise<Response> {
  return exchange({
    grant_type: "authorization_code",
    code,
    redirect_uri: CALLBACK,
    code_verifier: verifier,
    client_id: clientId,
    resource: MCP_URL,
  });
}

async function issueTokens(cookie: string, name = "Claude"): Promise<{ clientId: string; access: string; refresh: string }> {
  const clientId = await registerPublic(name);
  const { verifier, challenge } = pkce();
  const code = await approve(cookie, clientId, challenge);
  const res = await codeTokens(clientId, code, verifier);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { access_token: string; refresh_token: string };
  return { clientId, access: body.access_token, refresh: body.refresh_token };
}

function listTools(bearer: string): Request {
  return new Request(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

/** In-memory OAuth client state, as a connector app would keep it. */
class MemoryProvider implements OAuthClientProvider {
  info?: OAuthClientInformationMixed;
  saved?: OAuthTokens;
  verifier = "";
  authorizationUrl?: URL;
  get redirectUrl() {
    return CALLBACK;
  }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Claude",
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    };
  }
  state() {
    return "st-123";
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    return this.verifier;
  }
}

describe.skipIf(!enabled)("MCP OAuth as the restricted ai_fsm_web role", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const runtime = new Pool({ connectionString: process.env.TEST_RUNTIME_DATABASE_URL });
  const accountA = randomUUID();
  const accountB = randomUUID();
  const ownerA = randomUUID();
  const techA = randomUUID();
  const ownerB = randomUUID();
  const adminA = randomUUID();
  let ownerCookie = "";
  let adminCookie = "";
  let techCookie = "";
  let ownerBCookie = "";

  beforeAll(async () => {
    for (const acct of [accountA, accountB]) {
      await admin.query("INSERT INTO accounts (id, name) VALUES ($1, 'OAuth IT')", [acct]);
    }
    for (const [id, acct, role] of [
      [ownerA, accountA, "owner"],
      [techA, accountA, "tech"],
      [ownerB, accountB, "owner"],
      [adminA, accountA, "admin"],
    ]) {
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, 'OAuth user', 'x', $4)`,
        [id, acct, `oauth-${id}@test.invalid`, role],
      );
    }
    const cookie = async (userId: string, accountId: string, role: "owner" | "admin" | "tech") =>
      `fsm_session=${await createSession({ userId, accountId, role })}`;
    ownerCookie = await cookie(ownerA, accountA, "owner");
    techCookie = await cookie(techA, accountA, "tech");
    ownerBCookie = await cookie(ownerB, accountB, "owner");
    adminCookie = await cookie(adminA, accountA, "admin");
  });

  /** Call mcp_oauth_issue_code directly as ai_fsm_web inside a user's session context. */
  async function issueCodeAs(userId: string, role: string, clientId: string, redirectUri = CALLBACK): Promise<boolean> {
    const db = await runtime.connect();
    try {
      await db.query("BEGIN");
      await db.query(
        `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_account_id', $2, true),
                set_config('app.current_role', $3, true)`,
        [userId, accountA, role],
      );
      const { rows } = await db.query(
        "SELECT mcp_oauth_issue_code($1, $2, $3, $4, $5, 'mcp', 60) AS ok",
        [clientId, createHash("sha256").update(randomUUID()).digest("hex"), redirectUri, pkce().challenge, MCP_URL],
      );
      await db.query("ROLLBACK");
      return rows[0].ok;
    } finally {
      db.release();
    }
  }

  beforeEach(() => _resetStore());

  afterAll(async () => {
    await admin.query("DELETE FROM accounts WHERE id IN ($1, $2)", [accountA, accountB]);
    await admin.query("DELETE FROM mcp_oauth_clients WHERE account_id IS NULL AND created_at > now() - interval '1 hour'");
    await admin.end();
    await runtime.end();
    await getPool().end();
  });

  describe("metadata", () => {
    it("serves RFC 9728 and RFC 8414 metadata from MCP_PUBLIC_BASE_URL, ignoring forwarded headers", async () => {
      const spoof = { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http", host: "evil.example" };
      for (const handler of [protectedResource, protectedResourceSuffixed]) {
        const res = await handler(new Request("http://internal:3000/.well-known/oauth-protected-resource", { headers: spoof }));
        expect(await res.json()).toMatchObject({
          resource: MCP_URL,
          authorization_servers: [BASE],
          bearer_methods_supported: ["header"],
        });
      }
      const as = await (await authServer(new Request("http://internal:3000/x", { headers: spoof }))).json();
      expect(as).toMatchObject({
        issuer: BASE,
        authorization_endpoint: `${BASE}/api/oauth/authorize`,
        token_endpoint: `${BASE}/api/oauth/token`,
        registration_endpoint: `${BASE}/api/oauth/register`,
        revocation_endpoint: `${BASE}/api/oauth/revoke`,
        code_challenge_methods_supported: ["S256"],
        response_types_supported: ["code"],
      });

      const res401 = await mcpPost(new Request("http://internal:3000/api/mcp", { method: "POST", headers: spoof }));
      expect(res401.status).toBe(401);
      expect(res401.headers.get("www-authenticate")).toBe(
        `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource"`,
      );
    });
  });

  describe("full flow", () => {
    it("ChatGPT registers, gets owner consent, exchanges a code and lists tools", async () => {
      const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
      const clientId = await registerPublic("ChatGPT", callback);
      const { verifier, challenge } = pkce();
      const approved = await consent(ownerCookie, authorizeUrl(clientId, challenge, { redirect_uri: callback }));
      expect(approved.status).toBe(303);
      const location = new URL(approved.headers.get("location")!);
      expect(location.origin + location.pathname).toBe(callback);
      expect(location.searchParams.get("iss")).toBe(BASE);
      const exchanged = await exchange({
        grant_type: "authorization_code",
        code: location.searchParams.get("code")!,
        redirect_uri: callback,
        code_verifier: verifier,
        client_id: clientId,
        resource: MCP_URL,
      });
      expect(exchanged.status).toBe(200);
      const { access_token } = (await exchanged.json()) as { access_token: string };
      expect((await mcpPost(listTools(access_token))).status).toBe(200);
    });

    it("SDK client: discovery → registration → consent → PKCE token → tools/list", async () => {
      const provider = new MemoryProvider();
      expect(await auth(provider, { serverUrl: MCP_URL, fetchFn: routeFetch })).toBe("REDIRECT");
      const authUrl = provider.authorizationUrl!;
      expect(authUrl.origin + authUrl.pathname).toBe(`${BASE}/api/oauth/authorize`);
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authUrl.searchParams.get("resource")).toBe(MCP_URL);

      const page = await authorizeGet(new Request(authUrl, { headers: { cookie: ownerCookie } }));
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain("Connect Claude to Dovetails?");
      expect(html).toContain("claude.ai");
      expect(page.headers.get("content-security-policy")).toContain("form-action 'self' https://claude.ai");
      expect(page.headers.get("x-frame-options")).toBe("DENY");

      const approved = await authorizePost(
        new Request(
          `${BASE}/api/oauth/authorize`,
          form({ ...consentFields(html), decision: "approve" }, { cookie: ownerCookie, origin: BASE }),
        ),
      );
      expect(approved.status).toBe(303);
      const code = new URL(approved.headers.get("location")!).searchParams.get("code")!;
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);

      expect(
        await auth(provider, { serverUrl: MCP_URL, authorizationCode: code, fetchFn: routeFetch }),
      ).toBe("AUTHORIZED");
      expect(provider.saved).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "mcp" });
      expect(provider.saved!.refresh_token).toBeTruthy();

      const client = new Client({ name: "oauth-it", version: "0.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(MCP_URL), { fetch: routeFetch, authProvider: provider }),
      );
      try {
        const { tools } = await client.listTools();
        expect(tools.length).toBe(26); // 19 read + 7 write; notify_owner is for the dovetails-os client only
      } finally {
        await client.close();
      }

      const who = await authenticateMcp(listTools(provider.saved!.access_token));
      expect(who).not.toBeInstanceOf(Response);
      const ok = who as Exclude<typeof who, Response>;
      expect(ok.client).toBe("claude");
      expect(ok.session).toMatchObject({ userId: ownerA, accountId: accountA, role: "owner", client: "claude" });

      const clientId = (provider.info as { client_id: string }).client_id;
      const row = await admin.query(
        "SELECT account_id, approved_at, last_used_at FROM mcp_oauth_clients WHERE id = $1",
        [clientId],
      );
      expect(row.rows[0].account_id).toBe(accountA);
      expect(row.rows[0].last_used_at).not.toBeNull();
      const audit = await admin.query(
        "SELECT actor_id FROM audit_log WHERE entity_type = 'mcp_oauth_client' AND entity_id = $1",
        [clientId],
      );
      expect(audit.rows).toEqual([{ actor_id: ownerA }]);
    });

    it("stores only SHA-256 hashes of codes and tokens", async () => {
      const { clientId, access, refresh } = await issueTokens(ownerCookie);
      const { rows } = await admin.query<{ token_hash: string }>(
        "SELECT token_hash FROM mcp_oauth_tokens WHERE client_id = $1",
        [clientId],
      );
      const sha = (v: string) => createHash("sha256").update(v).digest("hex");
      expect(rows.map((r) => r.token_hash).sort()).toEqual([sha(access), sha(refresh)].sort());
    });
  });

  describe("token endpoint", () => {
    it("wrong code_verifier → invalid_grant, and the code is burned", async () => {
      const clientId = await registerPublic();
      const { verifier, challenge } = pkce();
      const code = await approve(ownerCookie, clientId, challenge);
      const wrong = await codeTokens(clientId, code, pkce().verifier);
      expect(wrong.status).toBe(400);
      expect(await wrong.json()).toMatchObject({ error: "invalid_grant" });
      const retry = await codeTokens(clientId, code, verifier);
      expect(await retry.json()).toMatchObject({ error: "invalid_grant" });
    });

    it("code reused → invalid_grant, and tokens from the first use are revoked", async () => {
      const clientId = await registerPublic();
      const { verifier, challenge } = pkce();
      const code = await approve(ownerCookie, clientId, challenge);
      const first = await codeTokens(clientId, code, verifier);
      expect(first.status).toBe(200);
      const { access_token } = (await first.json()) as { access_token: string };
      expect((await mcpPost(listTools(access_token))).status).toBe(200);

      const second = await codeTokens(clientId, code, verifier);
      expect(second.status).toBe(400);
      expect(await second.json()).toMatchObject({ error: "invalid_grant" });
      expect((await mcpPost(listTools(access_token))).status).toBe(401);
    });

    it("rejects a code bound to another client or redirect_uri", async () => {
      const clientId = await registerPublic();
      const other = await registerPublic("Other app");
      const { verifier, challenge } = pkce();
      const code = await approve(ownerCookie, clientId, challenge);
      const res = await codeTokens(other, code, verifier);
      expect(await res.json()).toMatchObject({ error: "invalid_grant" });
    });

    it("rejects an expired code", async () => {
      const clientId = await registerPublic();
      const { verifier, challenge } = pkce();
      const code = await approve(ownerCookie, clientId, challenge);
      await admin.query("UPDATE mcp_oauth_codes SET expires_at = now() - interval '1 second' WHERE client_id = $1", [clientId]);
      expect(await (await codeTokens(clientId, code, verifier)).json()).toMatchObject({ error: "invalid_grant" });
    });

    it("rejects a foreign resource with invalid_target", async () => {
      const clientId = await registerPublic();
      const res = await exchange({
        grant_type: "authorization_code",
        code: "x".repeat(43),
        redirect_uri: CALLBACK,
        code_verifier: pkce().verifier,
        client_id: clientId,
        resource: "https://evil.example/api/mcp",
      });
      expect(await res.json()).toMatchObject({ error: "invalid_target" });
    });

    it("refresh rotates; reusing the old refresh token revokes the chain", async () => {
      const { clientId, refresh } = await issueTokens(ownerCookie);
      const rotated = await exchange({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(rotated.status).toBe(200);
      const next = (await rotated.json()) as { access_token: string; refresh_token: string };
      expect(next.refresh_token).not.toBe(refresh);
      expect((await mcpPost(listTools(next.access_token))).status).toBe(200);

      const reuse = await exchange({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(await reuse.json()).toMatchObject({ error: "invalid_grant" });
      expect((await mcpPost(listTools(next.access_token))).status).toBe(401);
      const later = await exchange({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: clientId });
      expect(await later.json()).toMatchObject({ error: "invalid_grant" });
    });

    it("expired access token → 401", async () => {
      const { clientId, access } = await issueTokens(ownerCookie);
      expect((await mcpPost(listTools(access))).status).toBe(200);
      await admin.query(
        "UPDATE mcp_oauth_tokens SET expires_at = now() - interval '1 second' WHERE client_id = $1 AND kind = 'access'",
        [clientId],
      );
      const res = await mcpPost(listTools(access));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    });

    it("a token stops working once its approver is demoted from owner, and cannot refresh", async () => {
      const demoted = randomUUID();
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, 'Soon admin', 'x', 'owner')`,
        [demoted, accountA, `oauth-${demoted}@test.invalid`],
      );
      const cookie = `fsm_session=${await createSession({ userId: demoted, accountId: accountA, role: "owner" })}`;
      const { clientId, access, refresh } = await issueTokens(cookie);
      expect((await mcpPost(listTools(access))).status).toBe(200);
      await admin.query("UPDATE users SET role = 'admin' WHERE id = $1", [demoted]);
      expect((await mcpPost(listTools(access))).status).toBe(401);
      const refreshed = await exchange({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(await refreshed.json()).toMatchObject({ error: "invalid_grant" });
    });

    it("the app can revoke its own token (RFC 7009)", async () => {
      const { clientId, access, refresh } = await issueTokens(ownerCookie);
      const res = await revoke(new Request(`${BASE}/api/oauth/revoke`, form({ token: refresh, client_id: clientId })));
      expect(res.status).toBe(200);
      expect((await mcpPost(listTools(access))).status).toBe(401);
    });

    it("confidential client: the secret is required (client_secret_basic default)", async () => {
      const res = await registerClient({ client_name: "ChatGPT", redirect_uris: [CALLBACK] });
      expect(res.status).toBe(201);
      const reg = (await res.json()) as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
      expect(reg.token_endpoint_auth_method).toBe("client_secret_basic");
      expect(reg.client_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const { verifier, challenge } = pkce();
      const code = await approve(ownerCookie, reg.client_id, challenge);
      const fields = { grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: verifier };
      const noSecret = await exchange({ ...fields, client_id: reg.client_id });
      expect(noSecret.status).toBe(401);
      expect(await noSecret.json()).toMatchObject({ error: "invalid_client" });
      const basic = Buffer.from(`${reg.client_id}:${reg.client_secret}`).toString("base64");
      const ok = await exchange(fields, { authorization: `Basic ${basic}` });
      expect(ok.status).toBe(200);
      const { access_token } = (await ok.json()) as { access_token: string };
      const who = (await authenticateMcp(listTools(access_token))) as { client: string };
      expect(who.client).toBe("chatgpt");
    });
  });

  describe("revoke from Settings", () => {
    it("revoked client → 401 on the next call, refresh fails, authorize refuses", async () => {
      const { clientId, access, refresh } = await issueTokens(ownerCookie);
      expect((await mcpPost(listTools(access))).status).toBe(200);

      const revoked = await revokeConnectedApp(
        { userId: ownerA, accountId: accountA, role: "owner", traceId: randomUUID() },
        clientId,
      );
      expect(revoked).toBe(true);
      expect((await mcpPost(listTools(access))).status).toBe(401);
      const refreshed = await exchange({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
      expect(refreshed.status).toBe(401);
      const page = await authorizeGet(new Request(authorizeUrl(clientId, pkce().challenge), { headers: { cookie: ownerCookie } }));
      expect(page.status).toBe(400);
      expect(page.headers.get("location")).toBeNull();
    });

    it("another account cannot revoke the app (RLS)", async () => {
      const { clientId, access } = await issueTokens(ownerCookie);
      const revoked = await revokeConnectedApp(
        { userId: ownerB, accountId: accountB, role: "owner", traceId: randomUUID() },
        clientId,
      );
      expect(revoked).toBe(false);
      expect((await mcpPost(listTools(access))).status).toBe(200);
    });
  });

  describe("authorize endpoint", () => {
    it("without an owner session → redirect to /login, which hands back to authorize", async () => {
      const clientId = await registerPublic();
      const url = authorizeUrl(clientId, pkce().challenge);
      const res = await authorizeGet(new Request(url));
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get("location")!);
      expect(location.origin + location.pathname).toBe(`${BASE}/login`);
      const next = location.searchParams.get("next")!;
      expect(next).toBe(new URL(url).pathname + new URL(url).search);
      expect(allowlistedPostLoginNext(next)).toBe(next);
    });

    it("a tech user's session → 403", async () => {
      const clientId = await registerPublic();
      const res = await authorizeGet(new Request(authorizeUrl(clientId, pkce().challenge), { headers: { cookie: techCookie } }));
      expect(res.status).toBe(403);
    });

    it("an admin cannot approve: 403 on the page and on the POST, and the DB refuses too", async () => {
      const clientId = await registerPublic();
      const url = authorizeUrl(clientId, pkce().challenge);
      expect((await authorizeGet(new Request(url, { headers: { cookie: adminCookie } }))).status).toBe(403);
      const page = await authorizeGet(new Request(url, { headers: { cookie: ownerCookie } }));
      const fields = consentFields(await page.text());
      const post = await authorizePost(
        new Request(`${BASE}/api/oauth/authorize`, form({ ...fields, decision: "approve" }, { cookie: adminCookie, origin: BASE })),
      );
      expect(post.status).toBe(403);
      const db = await issueCodeAs(adminA, "admin", clientId);
      expect(db).toBe(false);
    });

    it("an unapproved app with a bad request gets the error page, never a redirect (no open redirector)", async () => {
      const evil = await registerPublic("Evil", "https://evil.example/x");
      const url = new URL(`${BASE}/api/oauth/authorize`);
      url.searchParams.set("client_id", evil);
      url.searchParams.set("redirect_uri", "https://evil.example/x");
      url.searchParams.set("response_type", "token");
      for (const cookie of [undefined, ownerCookie]) {
        const res = await authorizeGet(new Request(url, cookie ? { headers: { cookie } } : {}));
        expect(res.status).toBe(400);
        expect(res.headers.get("location")).toBeNull();
      }
    });

    it("an owner of another account cannot approve an app claimed by account A", async () => {
      const { clientId } = await issueTokens(ownerCookie);
      const res = await authorizeGet(
        new Request(authorizeUrl(clientId, pkce().challenge), { headers: { cookie: ownerBCookie } }),
      );
      expect(res.status).toBe(403);
    });

    it("an unregistered redirect_uri → 400 page, never a redirect", async () => {
      const clientId = await registerPublic();
      const res = await authorizeGet(
        new Request(authorizeUrl(clientId, pkce().challenge, { redirect_uri: "https://evil.example/cb" }), {
          headers: { cookie: ownerCookie },
        }),
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    });

    it("requires PKCE S256: plain or missing → invalid_request back to an approved app", async () => {
      const { clientId } = await issueTokens(ownerCookie);
      const { challenge } = pkce();
      for (const extra of [{ code_challenge_method: "plain" }, { code_challenge: "" }, { code_challenge_method: "" }]) {
        const res = await authorizeGet(new Request(authorizeUrl(clientId, challenge, extra), { headers: { cookie: ownerCookie } }));
        expect(res.status).toBe(302);
        const location = new URL(res.headers.get("location")!);
        expect(location.origin + location.pathname).toBe(CALLBACK);
        expect(location.searchParams.get("error")).toBe("invalid_request");
        expect(location.searchParams.get("code")).toBeNull();
      }
    });

    it("a foreign resource → invalid_target", async () => {
      const { clientId } = await issueTokens(ownerCookie);
      const res = await authorizeGet(
        new Request(authorizeUrl(clientId, pkce().challenge, { resource: "https://other.example/mcp" }), {
          headers: { cookie: ownerCookie },
        }),
      );
      expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");
    });

    it("consent POST needs a valid CSRF token bound to the user, and a same-origin Origin", async () => {
      const clientId = await registerPublic();
      const page = await authorizeGet(new Request(authorizeUrl(clientId, pkce().challenge), { headers: { cookie: ownerCookie } }));
      const fields = consentFields(await page.text());
      const post = (f: Record<string, string>, headers: Record<string, string>) =>
        authorizePost(new Request(`${BASE}/api/oauth/authorize`, form({ ...f, decision: "approve" }, headers)));

      expect((await post({ ...fields, csrf_token: "" }, { cookie: ownerCookie, origin: BASE })).status).toBe(403);
      expect((await post(fields, { cookie: ownerCookie, origin: "https://evil.example" })).status).toBe(403);
      expect((await post(fields, { cookie: ownerCookie, "sec-fetch-site": "cross-site" })).status).toBe(403);
      expect((await post(fields, { cookie: ownerCookie, "sec-fetch-site": "same-site" })).status).toBe(403);
      // Origin: null is accepted only with Sec-Fetch-Site: same-origin.
      expect((await post(fields, { cookie: ownerCookie, origin: "null" })).status).toBe(403);
      expect((await post(fields, { cookie: ownerCookie, origin: "null", "sec-fetch-site": "cross-site" })).status).toBe(403);
      expect(
        (await post({ ...fields, csrf_token: "" }, { cookie: ownerCookie, origin: "null", "sec-fetch-site": "same-origin" })).status,
      ).toBe(403);
      // Another owner of the same account replaying this owner's token: bound to the user.
      const owner2 = randomUUID();
      await admin.query(
        `INSERT INTO users (id, account_id, email, full_name, password_hash, role) VALUES ($1, $2, $3, 'O2', 'x', 'owner')`,
        [owner2, accountA, `oauth-${owner2}@test.invalid`],
      );
      const owner2Cookie = `fsm_session=${await createSession({ userId: owner2, accountId: accountA, role: "owner" })}`;
      expect((await post(fields, { cookie: owner2Cookie, origin: BASE })).status).toBe(403);
      // Tampered request: different challenge under the same token.
      expect((await post({ ...fields, code_challenge: pkce().challenge }, { cookie: ownerCookie, origin: BASE })).status).toBe(403);
      // No session at all.
      expect((await post(fields, { origin: BASE })).status).toBe(401);
      // The genuine submission still works.
      expect((await post(fields, { cookie: ownerCookie, origin: BASE, "sec-fetch-site": "same-origin" })).status).toBe(303);
    });

    it("a browser that sends Origin: null with Sec-Fetch-Site: same-origin can still approve", async () => {
      const clientId = await registerPublic();
      const page = await authorizeGet(new Request(authorizeUrl(clientId, pkce().challenge), { headers: { cookie: ownerCookie } }));
      expect(page.headers.get("referrer-policy")).toBe("same-origin");
      const fields = consentFields(await page.text());
      const res = await authorizePost(
        new Request(
          `${BASE}/api/oauth/authorize`,
          form({ ...fields, decision: "approve" }, { cookie: ownerCookie, origin: "null", "sec-fetch-site": "same-origin" }),
        ),
      );
      expect(res.status).toBe(303);
      expect(new URL(res.headers.get("location")!).searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("Cancel → access_denied back to the app", async () => {
      const clientId = await registerPublic();
      const res = await consent(ownerCookie, authorizeUrl(clientId, pkce().challenge), "deny");
      expect(res.status).toBe(303);
      const location = new URL(res.headers.get("location")!);
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(location.searchParams.get("code")).toBeNull();
    });
  });

  describe("registration", () => {
    it("accepts ChatGPT's multiple HTTPS callbacks", async () => {
      const callbacks = Array.from({ length: 6 }, (_, index) => `https://chatgpt.com/connector/oauth/test-${index}`);
      const res = await registerClient({
        client_name: "ChatGPT",
        redirect_uris: callbacks,
        token_endpoint_auth_method: "none",
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ redirect_uris: callbacks });
    });

    it.each([
      ["a non-loopback http redirect", { redirect_uris: ["http://evil.example/cb"] }, "invalid_redirect_uri"],
      ["a fragment", { redirect_uris: ["https://claude.ai/cb#x"] }, "invalid_redirect_uri"],
      ["eleven redirect URIs", { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`) }, "invalid_client_metadata"],
      ["a 65-character name", { client_name: "x".repeat(65), redirect_uris: [CALLBACK] }, "invalid_client_metadata"],
      ["the reserved service name", { client_name: "Dovetails OS", redirect_uris: [CALLBACK] }, "invalid_client_metadata"],
      ["an implicit grant", { redirect_uris: [CALLBACK], grant_types: ["implicit"] }, "invalid_client_metadata"],
    ])("rejects %s", async (_label, meta, error) => {
      const res = await registerClient({ token_endpoint_auth_method: "none", ...meta });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error });
    });

    it("accepts loopback redirects for native apps, any port at authorize time", async () => {
      const res = await registerClient({
        client_name: "Claude Code",
        redirect_uris: ["http://localhost:33418/callback"],
        token_endpoint_auth_method: "none",
      });
      expect(res.status).toBe(201);
      const { client_id } = (await res.json()) as { client_id: string };
      const page = await authorizeGet(
        new Request(authorizeUrl(client_id, pkce().challenge, { redirect_uri: "http://localhost:5123/callback" }), {
          headers: { cookie: ownerCookie },
        }),
      );
      expect(page.status).toBe(200);
      const wrongPath = await authorizeGet(
        new Request(authorizeUrl(client_id, pkce().challenge, { redirect_uri: "http://localhost:5123/other" }), {
          headers: { cookie: ownerCookie },
        }),
      );
      expect(wrongPath.status).toBe(400);
    });

    it("is rate limited per CF-Connecting-IP; a spoofed X-Forwarded-For does not reset it", async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        const res = await register(
          new Request(`${BASE}/api/oauth/register`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-real-ip": "172.30.10.2", // cloudflared, the trusted tunnel peer
              "cf-connecting-ip": "203.0.113.9",
              "x-forwarded-for": `198.51.100.${i}, 203.0.113.9`,
            },
            body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
          }),
        );
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
      expect(statuses[10]).toBe(429);
    });

    it("a full pending queue evicts the oldest instead of refusing; approved apps are kept", async () => {
      const { clientId: approved } = await issueTokens(ownerCookie);
      const first = await registerPublic("Flood 0");
      for (let i = 1; i < 55; i++) {
        _resetStore();
        await registerPublic(`Flood ${i}`);
      }
      const pending = await admin.query("SELECT count(*)::int AS n FROM mcp_oauth_clients WHERE account_id IS NULL");
      expect(pending.rows[0].n).toBe(50);
      const gone = await admin.query("SELECT 1 FROM mcp_oauth_clients WHERE id = $1", [first]);
      expect(gone.rows).toHaveLength(0);
      const kept = await admin.query("SELECT 1 FROM mcp_oauth_clients WHERE id = $1", [approved]);
      expect(kept.rows).toHaveLength(1);
      _resetStore();
      expect(await registerPublic("Real Claude")).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("expires unapproved registrations after 30 minutes", async () => {
      const stale = await registerPublic("Stale");
      await admin.query("UPDATE mcp_oauth_clients SET created_at = now() - interval '31 minutes' WHERE id = $1", [stale]);
      await registerPublic("Fresh");
      const { rows } = await admin.query("SELECT 1 FROM mcp_oauth_clients WHERE id = $1", [stale]);
      expect(rows).toHaveLength(0);
    });
  });

  describe("RLS as ai_fsm_web", () => {
    it("the runtime role sees no OAuth rows without an account session", async () => {
      await issueTokens(ownerCookie);
      for (const table of ["mcp_oauth_clients", "mcp_oauth_codes", "mcp_oauth_tokens"]) {
        const { rows } = await runtime.query(`SELECT count(*)::int AS n FROM ${table}`);
        expect(rows[0].n).toBe(0);
      }
      const role = await runtime.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user");
      expect(role.rows[0].rolbypassrls).toBe(false);
    });

    it("issue_code refuses an unregistered https redirect URI even with an owner context", async () => {
      const clientId = await registerPublic();
      expect(await issueCodeAs(ownerA, "owner", clientId, "https://evil.example/cb")).toBe(false);
      expect(await issueCodeAs(ownerA, "owner", clientId)).toBe(true);
    });

    it("issue_code refuses without a session context", async () => {
      const clientId = await registerPublic();
      const { rows } = await runtime.query(
        "SELECT mcp_oauth_issue_code($1, $2, $3, $4, $5, 'mcp', 60) AS ok",
        [clientId, "a".repeat(64), CALLBACK, pkce().challenge, MCP_URL],
      );
      expect(rows[0].ok).toBe(false);
    });
  });
});
