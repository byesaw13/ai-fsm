import { NextRequest, NextResponse } from "next/server";
import { withRole } from "@/lib/auth/middleware";
import type { AuthSession } from "@/lib/auth/middleware";
import { withDbSession } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/v1/visits/[id]/release-notices — the owner's "Confirm & notify
 * customer" for a visit booked through /api/mcp (TASK-261). Clears
 * customer_notices_held so the worker's booking confirmation and reminder can
 * go out. Only a signed-in owner/admin in the app: a service or MCP caller
 * cannot release its own hold.
 */
export const POST = withRole(["owner", "admin"], async (request: NextRequest, session: AuthSession) => {
  const id = request.nextUrl.pathname.match(/\/visits\/([^/]+)\/release-notices/)?.[1] ?? "";
  const fail = (status: number, code: string, message: string) =>
    NextResponse.json({ error: { code, message, traceId: session.traceId } }, { status });
  if (session.client) return fail(403, "FORBIDDEN", "Only the owner can confirm this visit in Dovetails FSM");
  if (!ID.test(id)) return fail(404, "NOT_FOUND", "Visit not found");

  try {
    const row = await withDbSession(session, async (client) => {
      const { rows } = await client.query<{ id: string; notices_confirmed_at: string }>(
        `UPDATE visits SET customer_notices_held = false, notices_confirmed_at = now(), updated_at = now()
          WHERE id = $1 AND account_id = $2 AND customer_notices_held
          RETURNING id, notices_confirmed_at`,
        [id, session.accountId],
      );
      if (!rows[0]) return null;
      await appendAuditLog(client, {
        account_id: session.accountId,
        entity_type: "visit",
        entity_id: id,
        action: "update",
        actor_id: session.userId,
        trace_id: session.traceId,
        old_value: { customer_notices_held: true },
        new_value: { customer_notices_held: false, notices_confirmed_at: rows[0].notices_confirmed_at },
      });
      return rows[0];
    });
    if (!row) return fail(404, "NOT_FOUND", "No held visit found");
    return NextResponse.json({ data: row });
  } catch (error) {
    logger.error("[visit release-notices POST]", error, { traceId: session.traceId });
    return fail(500, "INTERNAL_ERROR", "Failed to confirm the visit");
  }
});
