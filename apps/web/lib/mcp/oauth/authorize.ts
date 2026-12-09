import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { MCP_SCOPE, mcpResourceUrl } from "./config";
import { canonicalRedirectUri } from "./client-metadata";
import { CODE_CHALLENGE } from "./crypto";
import { getClient, type OAuthClient } from "./store";

/** The authorization request fields the consent form carries back on POST. */
export const AUTHORIZE_FIELDS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;

const MAX_STATE_LENGTH = 1024;

export interface AuthorizeRequest {
  client: OAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string;
  scope: string;
}

export type AuthorizeParse =
  | { kind: "ok"; request: AuthorizeRequest }
  /** Client or redirect URI cannot be trusted: show an error, never redirect. */
  | { kind: "fatal"; status: number; message: string }
  /**
   * Trusted redirect URI of an app the owner already approved: send the error
   * back to it (RFC 6749 4.1.2.1). Unapproved apps get the error page instead,
   * or anyone could register a URI and use us as an open redirector
   * (RFC 9700 4.11.2).
   */
  | { kind: "redirect"; location: string };

/** redirect_uri plus code/error, state and iss (RFC 9207). */
export function redirectWith(
  redirectUri: string,
  issuer: string,
  state: string | null,
  params: Record<string, string>,
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}

/**
 * Validate an authorization request (OAuth 2.1 4.1.1 + MCP authorization).
 * Order matters: client and redirect URI are checked first, because until
 * they are trusted no error may be sent to the redirect URI.
 */
export async function parseAuthorizeRequest(params: URLSearchParams, base: string): Promise<AuthorizeParse> {
  for (const name of AUTHORIZE_FIELDS) {
    if (params.getAll(name).length > 1) {
      return { kind: "fatal", status: 400, message: `The ${name} parameter is repeated.` };
    }
  }
  const clientId = params.get("client_id");
  const client = clientId ? await getClient(clientId) : null;
  if (!client) return { kind: "fatal", status: 400, message: "This app is not registered with Dovetails." };
  if (client.revoked) {
    return {
      kind: "fatal",
      status: 400,
      message: "This app was disconnected. Remove it in the app and add the connector again.",
    };
  }
  const requestedRedirect = params.get("redirect_uri");
  const redirectUri = requestedRedirect ? canonicalRedirectUri(client.redirect_uris, requestedRedirect) : null;
  if (!redirectUri) {
    return { kind: "fatal", status: 400, message: "The app sent a redirect address it did not register." };
  }

  const state = params.get("state");
  const fail = (error: string, description: string): AuthorizeParse =>
    client.account_id === null
      ? { kind: "fatal", status: 400, message: `The app sent an invalid sign-in request (${error}: ${description}).` }
      : {
          kind: "redirect",
          location: redirectWith(redirectUri, base, state, { error, error_description: description }),
        };
  if (state !== null && state.length > MAX_STATE_LENGTH) return fail("invalid_request", "state is too long");
  if (params.get("response_type") !== "code") {
    return fail("unsupported_response_type", "Only response_type=code is supported");
  }
  const challenge = params.get("code_challenge");
  if (params.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  if (!challenge || !CODE_CHALLENGE.test(challenge)) {
    return fail("invalid_request", "code_challenge must be a base64url SHA-256 value");
  }

  const resource = mcpResourceUrl(base);
  const requested = params.get("resource");
  if (requested !== null) {
    if (!resourceAllowed(requested, base)) return fail("invalid_target", "resource must be this server's /api/mcp endpoint");
  }

  return {
    kind: "ok",
    request: { client, redirectUri, codeChallenge: challenge, state, resource, scope: MCP_SCOPE },
  };
}

/**
 * RFC 8707 resource parameter: accept our /api/mcp URL (trailing slash
 * ignored) or a parent of it, by the SDK's own matching rule.
 */
export function resourceAllowed(requested: string, base: string): boolean {
  const resource = mcpResourceUrl(base);
  if (requested.replace(/\/+$/, "") === resource) return true;
  try {
    return checkResourceAllowed({ requestedResource: resource, configuredResource: requested });
  } catch {
    return false;
  }
}

/** What the consent CSRF token is bound to. */
export function csrfBinding(request: AuthorizeRequest): string[] {
  return [request.client.id, request.redirectUri, request.codeChallenge, request.state ?? "", request.resource];
}
