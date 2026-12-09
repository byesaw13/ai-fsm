import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import { getPool } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const ENTITY_TYPES = ["booking_request", "estimate", "job", "invoice", "client", "property", "visit", "none"] as const;

const createBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    due_at: z.string().datetime({ offset: true }).optional(),
    entity_type: z.enum(ENTITY_TYPES).default("none"),
    entity_id: z.string().uuid().optional(),
    notes: z.string().max(2000).optional(),
  })
  .superRefine((b, ctx) => {
    if (b.entity_type === "none" && b.entity_id !== undefined) {
      ctx.addIssue({ code: "custom", path: ["entity_id"], message: "entity_id must be absent when entity_type is none" });
    }
    if (b.entity_type !== "none" && b.entity_id === undefined) {
      ctx.addIssue({ code: "custom", path: ["entity_id"], message: "entity_id is required when entity_type is not none" });
    }
  });

function jsonError(status: number, code: string, message: string, traceId: string, details?: unknown) {
  return NextResponse.json({ error: { code, message, traceId, ...(details ? { details } : {}) } }, { status });
}

/** Record an owner commitment ("call Sarah back Thursday") as an action item. */
export const POST = withRole(["owner", "admin"], async (request: NextRequest, session) => {
  const parsed = createBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError(400, "VALIDATION_ERROR", "Invalid request body", session.traceId, parsed.error.flatten().fieldErrors);
  }
  const d = parsed.data;

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true),
              set_config('app.current_account_id', $2, true),
              set_config('app.current_role', $3, true),
              set_config('app.client', $4, true)`,
      [session.userId, session.accountId, session.role, session.client ?? ""],
    );
    const { rows } = await client.query(
      `INSERT INTO action_items (account_id, entity_type, entity_id, action_type, title, due_at, notes)
       VALUES ($1, $2, $3, 'commitment', $4, $5, $6)
       RETURNING id, entity_type, entity_id, action_type, title, due_at, notes, created_at, resolved_at`,
      [session.accountId, d.entity_type, d.entity_id ?? null, d.title, d.due_at ?? null, d.notes ?? null],
    );
    await appendAuditLog(client, {
      account_id: session.accountId,
      entity_type: "action_item",
      entity_id: rows[0].id,
      action: "insert",
      actor_id: session.userId,
      trace_id: session.traceId,
      new_value: {
        action_type: "commitment",
        title: d.title,
        entity_type: d.entity_type,
        entity_id: d.entity_id ?? null,
        due_at: d.due_at ?? null,
      },
    });
    await client.query("COMMIT");
    return NextResponse.json({ data: rows[0] }, { status: 201 });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    logger.error("[action-items POST]", err, { traceId: session.traceId });
    return jsonError(500, "INTERNAL_ERROR", "Failed to create commitment", session.traceId);
  } finally {
    client.release();
  }
});
