import type { OAuthMetadata } from "@modelcontextprotocol/sdk/shared/auth.js";
import { MCP_SCOPE, OAUTH_PATHS, publicBaseUrl } from "@/lib/mcp/oauth/config";
import { notConfigured, oauthJson, preflight } from "@/lib/mcp/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CLIENT_AUTH = ["none", "client_secret_post", "client_secret_basic"];

/**
 * RFC 8414 authorization-server metadata (TASK-261). The issuer is
 * MCP_PUBLIC_BASE_URL, never a request header.
 */
export function GET(req: Request): Response {
  const base = publicBaseUrl(req);
  if (!base) return notConfigured();
  const metadata: OAuthMetadata = {
    issuer: base,
    authorization_endpoint: `${base}${OAUTH_PATHS.authorize}`,
    token_endpoint: `${base}${OAUTH_PATHS.token}`,
    registration_endpoint: `${base}${OAUTH_PATHS.register}`,
    revocation_endpoint: `${base}${OAUTH_PATHS.revoke}`,
    scopes_supported: [MCP_SCOPE],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: CLIENT_AUTH,
    revocation_endpoint_auth_methods_supported: CLIENT_AUTH,
    authorization_response_iss_parameter_supported: true,
  };
  return oauthJson(metadata, 200, { "Cache-Control": "public, max-age=300" });
}

export const OPTIONS = preflight;
