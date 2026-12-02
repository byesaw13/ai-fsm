import { NextResponse } from "next/server";
import { withRole } from "@/lib/auth/middleware";
import { withDbSession } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import {
  authUrl,
  disconnectGmail,
  gmailRedirectUri,
  isGmailConfigured,
  signGmailState,
} from "@/lib/gmail/oauth";

export const dynamic = "force-dynamic";

function settingsRedirect(request: Request, query: string) {
  return NextResponse.redirect(new URL(`/app/settings?${query}`, request.url));
}

// GET /api/gmail/connect — owner starts the Google sign-in.
export const GET = withRole(["owner"], async (request, session) => {
  const redirectUri = gmailRedirectUri(request);
  if (!isGmailConfigured() || !redirectUri) {
    return settingsRedirect(request, "gmail_error=Gmail%20is%20not%20configured");
  }
  return NextResponse.redirect(authUrl(signGmailState(session.userId), redirectUri));
});

// DELETE /api/gmail/connect — owner disconnects (stored token is erased).
export const DELETE = withRole(["owner"], async (_request, session) => {
  await withDbSession(session, async (client) => {
    await disconnectGmail(client, session.accountId);
    await appendAuditLog(client, {
      account_id: session.accountId,
      entity_type: "integration_settings",
      entity_id: session.accountId,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      new_value: { provider: "gmail", status: "disconnected" },
    });
  });
  return NextResponse.json({ data: { disconnected: true } });
});
