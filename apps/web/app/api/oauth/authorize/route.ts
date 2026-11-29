import { randomUUID } from "node:crypto";
import { getSessionFromRequest, type SessionPayload } from "@/lib/auth/session";
import { queryOneForSession } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  AUTHORIZE_FIELDS,
  csrfBinding,
  parseAuthorizeRequest,
  redirectWith,
  type AuthorizeRequest,
} from "@/lib/mcp/oauth/authorize";
import { OAUTH_PATHS, publicBaseUrl } from "@/lib/mcp/oauth/config";
import { consentPage, errorPage } from "@/lib/mcp/oauth/consent-page";
import { consentCsrfToken, verifyConsentCsrfToken } from "@/lib/mcp/oauth/crypto";
import { readForm } from "@/lib/mcp/oauth/http";
import { issueAuthorizationCode } from "@/lib/mcp/oauth/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * OAuth 2.1 authorization endpoint for MCP connector apps (TASK-261).
 * GET shows the consent page to the signed-in owner (cookie session;
 * otherwise off to /login and back). POST is the consent form: CSRF-checked,
 * then a one-time code goes back to the app's registered redirect URI.
 */

const notConfigured = () => errorPage(503, "Connecting apps is not set up on this server yet.");
/** Only the owner approves apps; OAuth tokens act as the approving owner. */
const canApprove = (s: SessionPayload) => s.role === "owner";
const NOT_OWNER = "Only the owner can connect apps to Dovetails.";

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { Location: location, "Cache-Control": "no-store" } });
}

function loginRedirect(base: string, req: Request): Response {
  const url = new URL(req.url);
  const next = `${OAUTH_PATHS.authorize}${url.search}`;
  return redirect(`${base}/login?next=${encodeURIComponent(next)}`);
}

function formFields(request: AuthorizeRequest, params: URLSearchParams): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const name of AUTHORIZE_FIELDS) {
    const value = params.get(name);
    if (value !== null) fields[name] = value;
  }
  fields.client_id = request.client.id;
  fields.redirect_uri = request.redirectUri;
  return fields;
}

export async function GET(req: Request): Promise<Response> {
  const base = publicBaseUrl(req);
  if (!base) return notConfigured();
  const params = new URL(req.url).searchParams;

  const parsed = await parseAuthorizeRequest(params, base);
  if (parsed.kind === "fatal") return errorPage(parsed.status, parsed.message);
  if (parsed.kind === "redirect") return redirect(parsed.location);
  const request = parsed.request;

  const session = await getSessionFromRequest(req);
  if (!session) return loginRedirect(base, req);
  if (!canApprove(session)) return errorPage(403, NOT_OWNER);
  if (request.client.account_id && request.client.account_id !== session.accountId) {
    return errorPage(403, "This app is connected to a different Dovetails account.");
  }

  const user = await queryOneForSession<{ email: string }>(
    session,
    `SELECT email FROM users WHERE id = $1 AND account_id = $2`,
    [session.userId, session.accountId],
  );
  return consentPage({
    clientName: request.client.name,
    redirectUri: request.redirectUri,
    userLabel: user?.email ?? "you",
    action: OAUTH_PATHS.authorize,
    fields: formFields(request, params),
    csrf: consentCsrfToken(getEnv().AUTH_SECRET, session.userId, csrfBinding(request)),
  });
}

export async function POST(req: Request): Promise<Response> {
  const base = publicBaseUrl(req);
  if (!base) return notConfigured();

  // Belt and braces with the CSRF token: a browser POST must be same-origin.
  // `Origin: null` (privacy settings, some extensions) proves nothing, so it
  // is accepted only with Sec-Fetch-Site: same-origin; the CSRF token is
  // still required either way.
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  const foreignOrigin = origin !== null && origin !== "null" && origin !== new URL(base).origin;
  const nullOrigin = origin === "null" && fetchSite !== "same-origin";
  if (foreignOrigin || nullOrigin || (fetchSite !== null && fetchSite !== "same-origin")) {
    return errorPage(403, "This request did not come from the Dovetails consent page.");
  }

  const form = await readForm(req);
  if (!form) return errorPage(400, "The consent form was not sent correctly.");

  const session = await getSessionFromRequest(req);
  if (!session) return errorPage(401, "Your sign-in expired. Start connecting the app again.");
  if (!canApprove(session)) return errorPage(403, NOT_OWNER);

  const parsed = await parseAuthorizeRequest(form, base);
  if (parsed.kind === "fatal") return errorPage(parsed.status, parsed.message);
  if (parsed.kind === "redirect") return redirect(parsed.location, 303);
  const request = parsed.request;

  const csrf = form.get("csrf_token") ?? "";
  if (!verifyConsentCsrfToken(getEnv().AUTH_SECRET, session.userId, csrfBinding(request), csrf)) {
    return errorPage(403, "The consent page expired. Start connecting the app again.");
  }

  const decision = form.get("decision");
  if (decision !== "approve") {
    return redirect(
      redirectWith(request.redirectUri, base, request.state, {
        error: "access_denied",
        error_description: "The owner did not approve this app",
      }),
      303,
    );
  }

  const traceId = randomUUID();
  const code = await issueAuthorizationCode(
    { ...session, traceId },
    {
      clientId: request.client.id,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      resource: request.resource,
      scope: request.scope,
    },
  );
  if (!code) {
    logger.warn("mcp oauth consent refused by the database", { traceId, clientId: request.client.id });
    return errorPage(403, "This app can't be connected to your account.");
  }
  logger.info("mcp oauth app approved", { traceId, clientId: request.client.id, userId: session.userId });
  return redirect(redirectWith(request.redirectUri, base, request.state, { code }), 303);
}
