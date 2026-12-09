import { NextRequest, NextResponse } from "next/server";
import { withRole } from "@/lib/auth/middleware";
import { getApproval } from "@/lib/approvals/requests";
import { approvalIdFromRequest, mapApprovalError } from "@/lib/approvals/http";

export const dynamic = "force-dynamic";

export const GET = withRole(["owner"], async (request: NextRequest, session) => {
  try {
    return NextResponse.json({ data: await getApproval(session, approvalIdFromRequest(request)) });
  } catch (err) {
    return mapApprovalError(err, session);
  }
});
