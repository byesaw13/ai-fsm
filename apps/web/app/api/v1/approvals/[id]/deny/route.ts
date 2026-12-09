import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import { denyApproval } from "@/lib/approvals/requests";
import { approvalError, approvalIdFromRequest, mapApprovalError, readJsonBody } from "@/lib/approvals/http";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ via: z.enum(["notification", "screen", "chat_code"]) });

// A loopback MCP call (session.client set) needs no code and is always
// recorded as chat_code; a cookie session says screen or notification.
export const POST = withRole(["owner"], async (request: NextRequest, session) => {
  let via: "notification" | "screen" | "chat_code";
  if (session.client) {
    via = "chat_code";
  } else {
    const parsed = bodySchema.safeParse(await readJsonBody(request));
    if (!parsed.success || parsed.data.via === "chat_code") {
      return approvalError(400, "VALIDATION_ERROR", "via must be notification or screen", session.traceId);
    }
    via = parsed.data.via;
  }
  try {
    return NextResponse.json({ data: await denyApproval(session, approvalIdFromRequest(request), via) });
  } catch (err) {
    return mapApprovalError(err, session);
  }
});
