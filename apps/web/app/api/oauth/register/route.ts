import { OAuthClientMetadataSchema } from "@modelcontextprotocol/sdk/shared/auth.js";
import { logger } from "@/lib/logger";
import { clientNames, validateRedirectUris } from "@/lib/mcp/oauth/client-metadata";
import { publicBaseUrl } from "@/lib/mcp/oauth/config";
import { notConfigured, oauthError, oauthJson, oauthRateLimitKey, preflight } from "@/lib/mcp/oauth/http";
import { registerClient, type AuthMethod } from "@/lib/mcp/oauth/store";
import { checkRateLimit } from "@/lib/rate-limit";
import { readCappedText } from "@/lib/http/body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REGISTER_RATE_LIMIT = { limit: 10, windowSeconds: 60 * 60 };
const MAX_BODY_CHARS = 16 * 1024;
const AUTH_METHODS: readonly AuthMethod[] = ["none", "client_secret_post", "client_secret_basic"];
const GRANT_TYPES = ["authorization_code", "refresh_token"];

const badMetadata = (description: string) => oauthError("invalid_client_metadata", description);

// The SDK schema leaves its lists unbounded (zod advisory GHSA-mrhx-c7xc-m3w5);
// bound them before it parses anything.
const MAX_LIST_ITEMS = 10;
const LIST_FIELDS = ["redirect_uris", "grant_types", "response_types", "contacts"] as const;

function overlongList(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  for (const field of LIST_FIELDS) {
    const value = (raw as Record<string, unknown>)[field];
    if (Array.isArray(value) && value.length > MAX_LIST_ITEMS) return field;
  }
  return null;
}

/**
 * RFC 7591 dynamic client registration, as the MCP authorization spec
 * expects connector apps to use (TASK-261). Open by nature, so it is rate
 * limited per IP, bounded in size, and a registration does nothing until the
 * owner approves it on the consent page. Unapproved ones expire after 30
 * minutes; at most 50 wait at once, the oldest evicted first.
 */
export async function POST(req: Request): Promise<Response> {
  const base = publicBaseUrl(req);
  if (!base) return notConfigured();
  if (!checkRateLimit(`mcp-oauth-register:${oauthRateLimitKey(req)}`, REGISTER_RATE_LIMIT).allowed) {
    return oauthError("temporarily_unavailable", "Too many registrations; try again later", 429, {
      "Retry-After": "3600",
    });
  }

  const read = await readCappedText(req, MAX_BODY_CHARS);
  // RFC 7591 reports every metadata problem as a 400 invalid_client_metadata.
  if (!read.ok) return badMetadata(read.status === 413 ? "Registration request is too large" : "Send the app metadata as JSON");
  const text = read.text;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return badMetadata("Send the app metadata as JSON");
  }
  const tooLong = overlongList(raw);
  if (tooLong) return badMetadata(`${tooLong} may list at most ${MAX_LIST_ITEMS} values`);
  const parsed = OAuthClientMetadataSchema.safeParse(raw);
  if (!parsed.success) return badMetadata("App metadata is not valid");
  const meta = parsed.data;

  const uris = validateRedirectUris(meta.redirect_uris);
  if (!uris.ok) {
    return oauthError("invalid_redirect_uri", uris.error);
  }
  // RFC 7591 2: client_secret_basic is the default when none is given.
  const authMethod = (meta.token_endpoint_auth_method ?? "client_secret_basic") as AuthMethod;
  if (!AUTH_METHODS.includes(authMethod)) {
    return badMetadata("token_endpoint_auth_method must be none, client_secret_post or client_secret_basic");
  }
  if (meta.grant_types && meta.grant_types.some((g) => !GRANT_TYPES.includes(g))) {
    return badMetadata("Only authorization_code and refresh_token grants are supported");
  }
  if (meta.response_types && meta.response_types.some((r) => r !== "code")) {
    return badMetadata("Only the code response type is supported");
  }
  const names = clientNames(meta.client_name, uris.uris[0]);
  if (!names.ok) return badMetadata(names.error);

  const registered = await registerClient({
    name: names.name,
    slug: names.slug,
    redirectUris: uris.uris,
    authMethod,
  });
  logger.info("mcp oauth client registered", { clientId: registered.clientId, name: names.name });

  return oauthJson(
    {
      client_id: registered.clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(registered.clientSecret ? { client_secret: registered.clientSecret, client_secret_expires_at: 0 } : {}),
      client_name: names.name,
      redirect_uris: uris.uris,
      grant_types: GRANT_TYPES,
      response_types: ["code"],
      token_endpoint_auth_method: authMethod,
      scope: "mcp",
    },
    201,
  );
}

export const OPTIONS = preflight;
