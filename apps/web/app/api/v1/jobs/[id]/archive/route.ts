import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import type { AuthSession } from "@/lib/auth/middleware";
import { getPool } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";
import {
  enforceRevision,
  expectedRevision,
  jobsRevision,
  RevisionConflict,
  revisionConflictResponse,
} from "@/lib/approvals/revision";
import { archiveBlocker } from "@/lib/jobs/archive";

export const dynamic = "force-dynamic";

const body = z.object({ reason: z.string().trim().min(1).max(500) });

/**
 * POST /api/v1/jobs/[id]/archive — set a job to 'cancelled' (restorable to
 * draft), refused while it has a booked visit or a paid invoice (TASK-269).
 * Honors x-expected-revision (archive_job approval).
 */
export const POST = withRole(["owner", "admin"], async (request: NextRequest, session: AuthSession) => {
  const id = request.nextUrl.pathname.match(/\/jobs\/([^/]+)\/archive/)?.[1] ?? "";
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "A job id and a reason are required", traceId: session.traceId } },
      { status: 422 },
    );
  }
  const expected = expectedRevision(request);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_account_id', $2, true),
              set_config('app.current_role', $3, true), set_config('app.client', $4, true)`,
      [session.userId, session.accountId, session.role, session.client ?? ""],
    );
    await enforceRevision(expected, () => jobsRevision(client, session.accountId, [id], "no key update"));
    const { rows } = await client.query(
      `SELECT id, title, status FROM jobs WHERE id = $1 AND account_id = $2 FOR NO KEY UPDATE`,
      [id, session.accountId],
    );
    const job = rows[0];
    if (!job) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Job not found", traceId: session.traceId } }, { status: 404 });
    }
    const blocked = await archiveBlocker(client, session.accountId, job);
    if (blocked) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: { code: "CONFLICT", message: blocked, traceId: session.traceId } }, { status: 409 });
    }
    const { rows: updated } = await client.query(
      `UPDATE jobs SET status = 'cancelled', updated_at = now() WHERE id = $1 AND account_id = $2 RETURNING *`,
      [id, session.accountId],
    );
    await appendAuditLog(client, {
      account_id: session.accountId,
      entity_type: "job",
      entity_id: id,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      old_value: { status: job.status },
      new_value: { status: "cancelled", archived: true, reason: parsed.data.reason },
    });
    await client.query("COMMIT");
    return NextResponse.json({ data: updated[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (err instanceof RevisionConflict) return revisionConflictResponse(session.traceId);
    logger.error("[jobs archive POST]", err, { traceId: session.traceId, jobId: id });
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Failed to archive job", traceId: session.traceId } },
      { status: 500 },
    );
  } finally {
    client.release();
  }
});
