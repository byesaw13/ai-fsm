import { randomUUID } from "node:crypto";
import type { AuthSession } from "../auth/middleware";
import { isServiceToken, resolveServiceSession } from "../auth/service-token";
import { logger } from "../logger";
import { verifyAccessToken } from "./access-token";
import { protectedResourceMetadataUrl, publicBaseUrl } from "./oauth/config";

/** Client name for service-token calls that send no x-mcp-client header. */
const DEFAULT_SERVICE_CLIENT = "dovetails-os";

/**
 * 401 pointing at the RFC 9728 metadata so connector apps can start OAuth.
 * The URL comes from MCP_PUBLIC_BASE_URL, never from request headers; when
 * OAuth is off (production without it) the challenge carries no metadata.
 */
function unauthorized(req: Request, traceId: string): Response {
  const base = publicBaseUrl(req);
  const challenge = base ? `Bearer resource_metadata="${protectedResourceMetadataUrl(base)}"` : "Bearer";
  return Response.json(
    { error: { code: "UNAUTHORIZED", message: "Authentication required", traceId } },
    { status: 401, headers: { "WWW-Authenticate": challenge } },
  );
}

function unavailable(code: string, message: string, traceId: string): Response {
  return Response.json({ error: { code, message, traceId } }, { status: 503 });
}

/**
 * Authenticate an /api/mcp request. Accepts only a bearer token: the
 * DovetailsOS service token, or an ai-fsm OAuth access token. Cookies are not
 * consulted. Every caller acts as an owner/admin; `client` names the caller
 * for audit rows. Anything else is a 401.
 */
export async function authenticateMcp(
  req: Request,
): Promise<{ session: AuthSession; client: string } | Response> {
  const traceId = randomUUID();
  const token = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  if (!token) return unauthorized(req, traceId);

  let session: AuthSession | null;
  if (isServiceToken(token)) {
    try {
      session = await resolveServiceSession(req, traceId);
    } catch (error) {
      console.error(
        "service auth misconfigured:",
        error instanceof Error ? error.message : "unknown error",
      );
      return unavailable("SERVICE_AUTH_MISCONFIGURED", "Service authentication is misconfigured", traceId);
    }
    // Null here means the x-mcp-client header was invalid. The service
    // secret never goes on to the OAuth verifier.
    if (!session) return unauthorized(req, traceId);
    session = { ...session, client: session.client ?? DEFAULT_SERVICE_CLIENT };
  } else {
    try {
      session = await verifyAccessToken(token, traceId);
    } catch (error) {
      logger.error("mcp access token check failed", error, { traceId });
      return unavailable("AUTH_UNAVAILABLE", "Authentication is temporarily unavailable", traceId);
    }
  }

  if (!session?.client || (session.role !== "owner" && session.role !== "admin")) {
    return unauthorized(req, traceId);
  }
  return { session, client: session.client };
}
