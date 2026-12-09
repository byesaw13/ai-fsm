import type { Session } from "../types";
import { callInternalApi, type InternalMethod } from "../../internal-api";

/** Call an /api/v1 route as this MCP caller: its client name, trace id and account check. */
export function callRoute(ctx: Session, method: InternalMethod, path: string, body?: unknown, opts?: { allowCustomerSend?: boolean; plainConflict?: boolean }) {
  if (!ctx.client) throw new Error("MCP session is missing its caller name");
  return callInternalApi(ctx.client, method, path, body, {
    traceId: ctx.traceId, accountId: ctx.accountId,
    allowCustomerSend: opts?.allowCustomerSend ?? ctx.allowCustomerSend,
    plainConflict: opts?.plainConflict,
  });
}
