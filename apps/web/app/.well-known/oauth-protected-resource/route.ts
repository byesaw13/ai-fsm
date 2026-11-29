import type { OAuthProtectedResourceMetadata } from "@modelcontextprotocol/sdk/shared/auth.js";
import { MCP_SCOPE, mcpResourceUrl, publicBaseUrl } from "@/lib/mcp/oauth/config";
import { notConfigured, oauthJson, preflight } from "@/lib/mcp/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * RFC 9728 protected-resource metadata for /api/mcp (TASK-261). A 401 from
 * /api/mcp points here; connector apps read the authorization server from it.
 * Also served at the path-suffixed URL (…/oauth-protected-resource/api/mcp).
 */
export function GET(req: Request): Response {
  const base = publicBaseUrl(req);
  if (!base) return notConfigured();
  const metadata: OAuthProtectedResourceMetadata = {
    resource: mcpResourceUrl(base),
    authorization_servers: [base],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Dovetails FSM",
  };
  return oauthJson(metadata, 200, { "Cache-Control": "public, max-age=300" });
}

export const OPTIONS = preflight;
