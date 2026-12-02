import { NextResponse } from "next/server";
import { withRole } from "@/lib/auth/middleware";
import { withDbSession } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import { isEncryptionConfigured } from "@/lib/crypto";
import {
  exchangeCode,
  gmailRedirectUri,
  isGmailConfigured,
  saveGmailConnection,
  verifyGmailState,
} from "@/lib/gmail/oauth";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

function settingsRedirect(request: Request, query: string) {
  return NextResponse.redirect(new URL(`/app/settings?${query}`, request.url));
}

function fail(request: Request, message: string) {
  return settingsRedirect(request, `gmail_error=${encodeURIComponent(message)}`);
}

// GET /api/gmail/callback — Google redirects the owner back here.
export const GET = withRole(["owner"], async (request, session) => {
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  if (!verifyGmailState(session.userId, state)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid or expired state", traceId: session.traceId } },
      { status: 400 },
    );
  }

  const code = params.get("code");
  if (params.get("error") || !code) return fail(request, "Google sign-in was cancelled");

  const redirectUri = gmailRedirectUri(request);
  if (!isGmailConfigured() || !redirectUri || !isEncryptionConfigured()) {
    return fail(request, "Gmail is not configured");
  }

  try {
    const result = await exchangeCode(code, redirectUri);
    if (!result.ok || !result.refreshToken) {
      return fail(request, result.ok ? "Google did not return access" : result.message);
    }
    await withDbSession(session, async (client) => {
      await saveGmailConnection(client, {
        accountId: session.accountId,
        email: result.email,
        refreshToken: result.refreshToken as string,
        connectedBy: session.userId,
      });
      await appendAuditLog(client, {
        account_id: session.accountId,
        entity_type: "integration_settings",
        entity_id: session.accountId,
        action: "update",
        actor_id: session.userId,
        trace_id: session.traceId,
        new_value: { provider: "gmail", status: "connected", email: result.email },
      });
    });
  } catch (error) {
    logger.error("GET /api/gmail/callback error", error, { traceId: session.traceId });
    return fail(request, "Could not connect Gmail");
  }
  return settingsRedirect(request, "gmail=connected");
});
