import { secretsMatch, sha256Hex } from "./crypto";
import { getClient, type OAuthClient } from "./store";

/**
 * Responses shared by the OAuth endpoints. Token-bearing responses are never
 * cached (RFC 6749 5.1). The machine endpoints (metadata, register, token,
 * revoke) carry no cookies, so they allow any origin for browser-based MCP
 * clients; authorize does not.
 */
export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
} as const;

export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...CORS_HEADERS, ...headers },
  });
}

export function oauthError(
  error: string,
  description: string,
  status = 400,
  headers: Record<string, string> = {},
): Response {
  return oauthJson({ error, error_description: description }, status, headers);
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** OAuth is off: production without MCP_PUBLIC_BASE_URL. */
export function notConfigured(): Response {
  return oauthError("temporarily_unavailable", "MCP sign-in is not configured on this server", 503);
}

const MAX_FORM_BYTES = 16 * 1024;

/**
 * Rate-limit key for the open OAuth endpoints. Production traffic arrives
 * through Cloudflare, whose edge overwrites CF-Connecting-IP with the real
 * client address; the first X-Forwarded-For value (lib/rate-limit getClientIp)
 * is client-controlled there, so it is not used. Without CF-Connecting-IP
 * (LAN/dev) the right-most X-Forwarded-For hop, appended by the nearest proxy,
 * is used. getClientIp itself is left unchanged for its other callers.
 */
export function oauthRateLimitKey(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  return hops.at(-1) ?? "unknown";
}

/** Refuse before reading when Content-Length already says the body is too big. */
export function declaredTooLarge(req: Request, maxBytes: number): boolean {
  const length = Number(req.headers.get("content-length") ?? "0");
  return Number.isFinite(length) && length > maxBytes;
}

/** Parse an application/x-www-form-urlencoded body (RFC 6749 3.2), size-capped. */
export async function readForm(req: Request): Promise<URLSearchParams | null> {
  const type = req.headers.get("content-type") ?? "";
  if (!/^application\/x-www-form-urlencoded\b/i.test(type)) return null;
  if (declaredTooLarge(req, MAX_FORM_BYTES)) return null;
  const text = await req.text();
  if (text.length > MAX_FORM_BYTES) return null;
  return new URLSearchParams(text);
}

/** A form parameter, or null when absent. Repeated parameters are an error (RFC 6749 3.1). */
export function single(form: URLSearchParams, name: string): string | null | "duplicate" {
  const all = form.getAll(name);
  if (all.length > 1) return "duplicate";
  return all[0] ?? null;
}

function basicCredentials(req: Request): { id: string; secret: string } | null | "malformed" {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  if (!match) return "malformed";
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 0) return "malformed";
  try {
    return {
      id: decodeURIComponent(decoded.slice(0, colon)),
      secret: decodeURIComponent(decoded.slice(colon + 1)),
    };
  } catch {
    return "malformed";
  }
}

const invalidClient = () =>
  oauthError("invalid_client", "App authentication failed", 401, { "WWW-Authenticate": 'Basic realm="mcp-oauth"' });

/**
 * Authenticate the client at the token and revocation endpoints (RFC 6749
 * 2.3): HTTP Basic or client_secret in the body for confidential clients,
 * just client_id for public ("none") clients. Revoked apps fail.
 */
export async function authenticateClient(req: Request, form: URLSearchParams): Promise<OAuthClient | Response> {
  const basic = basicCredentials(req);
  if (basic === "malformed") return invalidClient();
  const formId = single(form, "client_id");
  const formSecret = single(form, "client_secret");
  if (formId === "duplicate" || formSecret === "duplicate") return invalidClient();
  if (basic && formId && basic.id !== formId) return invalidClient();
  if (basic && formSecret) return invalidClient();

  const clientId = basic?.id ?? formId;
  if (!clientId) return invalidClient();
  const client = await getClient(clientId);
  if (!client || client.revoked) return invalidClient();

  if (client.client_secret_hash) {
    const secret = basic?.secret ?? formSecret;
    if (!secret || !secretsMatch(sha256Hex(secret), client.client_secret_hash)) return invalidClient();
  }
  return client;
}
