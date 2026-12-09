import type { Session } from "../types";
import { callInternalApi, type InternalMethod } from "../../internal-api";

/**
 * Call an /api/v1 route as this MCP caller: its client name, trace id and
 * account check. A customer-send route is allowed only when the session says
 * so, and only the approval executor sets that (lib/approvals/execute.ts).
 */
export function callRoute(ctx: Session, method: InternalMethod, path: string, body?: unknown, opts?: { plainConflict?: boolean }) {
  if (!ctx.client) throw new Error("MCP session is missing its caller name");
  return callInternalApi(ctx.client, method, path, body, {
    traceId: ctx.traceId, accountId: ctx.accountId,
    allowCustomerSend: ctx.allowCustomerSend,
    plainConflict: opts?.plainConflict,
  });
}
