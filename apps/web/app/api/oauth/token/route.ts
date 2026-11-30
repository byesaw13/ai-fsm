import { logger } from "@/lib/logger";
import { ACCESS_TTL_SECONDS, publicBaseUrl } from "@/lib/mcp/oauth/config";
import { CODE_VERIFIER } from "@/lib/mcp/oauth/crypto";
import {
  authenticateClient,
  notConfigured,
  oauthError,
  oauthJson,
  oauthRateLimitKey,
  preflight,
  readForm,
  single,
} from "@/lib/mcp/oauth/http";
import { resourceAllowed } from "@/lib/mcp/oauth/authorize";
import {
  exchangeAuthorizationCode,
  rotateRefreshToken,
  type IssuedTokens,
} from "@/lib/mcp/oauth/store";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOKEN_RATE_LIMIT = { limit: 60, windowSeconds: 60 };

function tokenResponse(tokens: IssuedTokens): Response {
  return oauthJson({
    access_token: tokens.accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: tokens.refreshToken,
    scope: tokens.scope,
  });
}

/**
 * OAuth 2.1 token endpoint (TASK-261): authorization_code with PKCE S256, and
 * refresh_token with rotation. Unauthenticated by nature; client
 * authentication and every grant check happen in the SECURITY DEFINER
 * functions behind lib/mcp/oauth/store.ts. Never logs codes or tokens.
 */
export async function POST(req: Request): Promise<Response> {
  const base = publicBaseUrl(req);
  if (!base) return notConfigured();
  if (!checkRateLimit(`mcp-oauth-token:${oauthRateLimitKey(req)}`, TOKEN_RATE_LIMIT).allowed) {
    return oauthError("temporarily_unavailable", "Too many token requests; slow down", 429, { "Retry-After": "60" });
  }

  const form = await readForm(req);
  if (!form) return oauthError("invalid_request", "Send application/x-www-form-urlencoded parameters");

  const client = await authenticateClient(req, form);
  if (client instanceof Response) return client;

  const fields = ["grant_type", "code", "redirect_uri", "code_verifier", "refresh_token", "resource"] as const;
  const p: Partial<Record<(typeof fields)[number], string>> = {};
  for (const name of fields) {
    const value = single(form, name);
    if (value === "duplicate") return oauthError("invalid_request", `${name} is repeated`);
    if (value !== null) p[name] = value;
  }
  if (p.resource !== undefined && !resourceAllowed(p.resource, base)) {
    return oauthError("invalid_target", "resource must be this server's /api/mcp endpoint");
  }

  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.redirect_uri || !p.code_verifier) {
      return oauthError("invalid_request", "code, redirect_uri and code_verifier are required");
    }
    if (!CODE_VERIFIER.test(p.code_verifier)) {
      return oauthError("invalid_grant", "code_verifier is not a valid PKCE verifier");
    }
    const tokens = await exchangeAuthorizationCode({
      code: p.code,
      clientId: client.id,
      redirectUri: p.redirect_uri,
      codeVerifier: p.code_verifier,
    });
    if (!tokens) {
      logger.warn("mcp oauth code exchange refused", { clientId: client.id });
      return oauthError("invalid_grant", "The authorization code is invalid, expired or already used");
    }
    return tokenResponse(tokens);
  }

  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token) return oauthError("invalid_request", "refresh_token is required");
    const tokens = await rotateRefreshToken({ refreshToken: p.refresh_token, clientId: client.id });
    if (!tokens) {
      logger.warn("mcp oauth refresh refused", { clientId: client.id });
      return oauthError("invalid_grant", "The refresh token is invalid, expired or revoked");
    }
    return tokenResponse(tokens);
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

export const OPTIONS = preflight;
