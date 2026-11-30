import { NextResponse, type NextRequest } from "next/server";
import { withRole, type AuthSession } from "@/lib/auth/middleware";
import { revokeConnectedApp } from "@/lib/mcp/oauth/store";
import { getPathId } from "@/lib/route-utils";

export const dynamic = "force-dynamic";

/**
 * Settings → Connected apps: disconnect an MCP connector app (TASK-261).
 * Owner only. DELETE cannot be sent by a cross-site form, and cross-origin
 * fetches need a CORS preflight this route never grants. The app's tokens
 * stop working on its next request. Signed-in app owner only: an MCP caller
 * (session.client) cannot disconnect apps.
 */
export const DELETE = withRole(["owner"], async (request: NextRequest, session: AuthSession) => {
  if (session.client) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Only the owner can disconnect apps in Dovetails FSM", traceId: session.traceId } },
      { status: 403 },
    );
  }
  const revoked = await revokeConnectedApp(session, getPathId(request.nextUrl.pathname));
  if (!revoked) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Connected app not found", traceId: session.traceId } },
      { status: 404 },
    );
  }
  return NextResponse.json({ revoked: true });
});
