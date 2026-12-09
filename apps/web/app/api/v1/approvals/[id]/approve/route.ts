import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import { approveAndExecute } from "@/lib/approvals/execute";
import { approvalError, approvalIdFromRequest, mapApprovalError, readJsonBody } from "@/lib/approvals/http";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  via: z.enum(["notification", "screen", "chat_code"]),
  code: z.string().regex(/^\d{6}$/).optional(),
});

// The library trusts `via`, so it is pinned to the caller here: a loopback MCP
// call (session.client set) may only approve by chat code, with the code; a
// cookie session (the app, or the notification's service worker) never may.
export const POST = withRole(["owner"], async (request: NextRequest, session) => {
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return approvalError(400, "VALIDATION_ERROR", "via must be notification, screen or chat_code; code is 6 digits", session.traceId);
  }
  const { via, code } = parsed.data;
  if (session.client) {
    if (via !== "chat_code" || !code) {
      return approvalError(400, "BAD_REQUEST", "MCP approvals need via \"chat_code\" and the 6-digit code", session.traceId);
    }
  } else if (via === "chat_code") {
    return approvalError(400, "BAD_REQUEST", "chat_code is only for MCP approvals", session.traceId);
  }
  try {
    return NextResponse.json({ data: await approveAndExecute(session, approvalIdFromRequest(request), via, code) });
  } catch (err) {
    return mapApprovalError(err, session);
  }
});
