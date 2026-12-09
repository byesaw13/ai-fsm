import { NextRequest, NextResponse } from "next/server";
import { withRole } from "@/lib/auth/middleware";
import { listApprovals } from "@/lib/approvals/requests";
import { mapApprovalError } from "@/lib/approvals/http";

export const dynamic = "force-dynamic";

// Owner-approval requests, newest first. Expired-but-unpersisted rows report
// status "expired" (see ROW_COLUMNS).
export const GET = withRole(["owner"], async (request: NextRequest, session) => {
  try {
    const status = request.nextUrl.searchParams.get("status") || undefined;
    return NextResponse.json({ data: await listApprovals(session, status) });
  } catch (err) {
    return mapApprovalError(err, session);
  }
});
