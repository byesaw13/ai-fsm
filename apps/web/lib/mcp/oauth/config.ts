import { getEnv } from "../../env";

/** Access tokens live one hour; refresh tokens 30 days and rotate on use. */
export const ACCESS_TTL_SECONDS = 60 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Authorization codes are single-use and live five minutes. */
export const CODE_TTL_SECONDS = 5 * 60;
/** The one scope: the MCP tools. Unknown requested scopes are not granted. */
export const MCP_SCOPE = "mcp";

/**
 * Public origin for the OAuth issuer, endpoints and resource URL. Comes from
 * MCP_PUBLIC_BASE_URL, never from Host or x-forwarded-* headers. Outside
 * production it falls back to the request's own origin (dev and tests).
 * Null in production when unset: MCP OAuth is off.
 */
export function publicBaseUrl(req: Request): string | null {
  const configured = getEnv().MCP_PUBLIC_BASE_URL;
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") return null;
  return new URL(req.url).origin;
}

/** RFC 8707 resource identifier of the MCP endpoint. */
export function mcpResourceUrl(base: string): string {
  return `${base}/api/mcp`;
}

/** RFC 9728 metadata URL that a 401 from /api/mcp points at. */
export function protectedResourceMetadataUrl(base: string): string {
  return `${base}/.well-known/oauth-protected-resource`;
}

export const OAUTH_PATHS = {
  authorize: "/api/oauth/authorize",
  token: "/api/oauth/token",
  register: "/api/oauth/register",
  revoke: "/api/oauth/revoke",
} as const;
