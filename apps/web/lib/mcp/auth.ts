import { randomUUID } from "node:crypto";
import type { AuthSession } from "../auth/middleware";
import { resolveServiceSession } from "../auth/service-token";
import { verifyAccessToken } from "./access-token";

/** Client name for service-token calls that send no x-mcp-client header. */
const DEFAULT_SERVICE_CLIENT = "dovetails-os";

/** Public origin of this request, honouring the reverse proxy's headers. */
function publicOrigin(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host")?.split(",")[0].trim() || url.host;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() || url.protocol.replace(/:$/, "");
  return `${proto}://${host}`;
}

function unauthorized(req: Request, traceId: string): Response {
  const metadata = `${publicOrigin(req)}/.well-known/oauth-protected-resource`;
  return Response.json(
    { error: { code: "UNAUTHORIZED", message: "Authentication required", traceId } },
    { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${metadata}"` } },
  );
}

/**
 * Authenticate an /api/mcp request. Accepts only a bearer token: the
 * DovetailsOS service token, or an ai-fsm OAuth access token. Cookies are not
 * consulted. Every caller acts as an owner/admin; `client` names the caller
 * for audit rows. Anything else is a 401 pointing at the protected-resource
 * metadata so connector apps can start OAuth.
 */
export async function authenticateMcp(
  req: Request,
): Promise<{ session: AuthSession; client: string } | Response> {
  const traceId = randomUUID();
  const token = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  if (!token) return unauthorized(req, traceId);

  let session: AuthSession | null;
  try {
    session = await resolveServiceSession(req, traceId);
  } catch (error) {
    console.error(
      "service auth misconfigured:",
      error instanceof Error ? error.message : "unknown error",
    );
    return Response.json(
      {
        error: {
          code: "SERVICE_AUTH_MISCONFIGURED",
          message: "Service authentication is misconfigured",
          traceId,
        },
      },
      { status: 503 },
    );
  }
  if (session) {
    session = { ...session, client: session.client ?? DEFAULT_SERVICE_CLIENT };
  } else {
    session = await verifyAccessToken(token, traceId);
  }

  if (!session?.client || (session.role !== "owner" && session.role !== "admin")) {
    return unauthorized(req, traceId);
  }
  return { session, client: session.client };
}
