/** Shared helpers for the /api/v1/approvals routes: error mapping and body parsing. */
import { NextRequest, NextResponse } from "next/server";
import type { AuthSession } from "../auth/middleware";
import { logger } from "../logger";
import { ToolUserError } from "../mcp/tools/types";
import { NOT_FOUND } from "./requests";

export function approvalError(status: number, code: string, message: string, traceId: string) {
  return NextResponse.json({ error: { code, message, traceId } }, { status });
}

/** Map a library refusal to 4xx (never 500); anything else is a real failure. */
export function mapApprovalError(err: unknown, session: AuthSession): NextResponse {
  if (err instanceof ToolUserError) {
    const m = err.message;
    if (m === NOT_FOUND) return approvalError(404, "NOT_FOUND", m, session.traceId);
    if (m.startsWith("Only the owner")) return approvalError(403, "FORBIDDEN", m, session.traceId);
    if (/already|expired|changed since|Too many wrong codes|no longer available/.test(m)) {
      return approvalError(409, "CONFLICT", m, session.traceId);
    }
    return approvalError(400, "BAD_REQUEST", m, session.traceId);
  }
  logger.error("[approvals]", err, { traceId: session.traceId });
  return approvalError(500, "INTERNAL_ERROR", "Failed to process approval", session.traceId);
}

/** The id segment: .../approvals/<id> or .../approvals/<id>/<action>. */
export function approvalIdFromRequest(request: NextRequest): string {
  const parts = request.nextUrl.pathname.split("/");
  return parts[parts.lastIndexOf("approvals") + 1] ?? "";
}

/** The JSON body, or {} when absent or unparseable (the schema then decides). */
export async function readJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}
