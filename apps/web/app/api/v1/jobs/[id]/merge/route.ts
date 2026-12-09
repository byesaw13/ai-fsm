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
import { MergeRefused, mergeJobs } from "@/lib/jobs/merge";

export const dynamic = "force-dynamic";

const body = z.object({ duplicate_ids: z.array(z.string().uuid()).min(1).max(10) });

/**
 * POST /api/v1/jobs/[keepId]/merge — move everything on the duplicate jobs to
 * this one and archive the duplicates (TASK-269). One transaction; honors
 * x-expected-revision (merge_jobs approval).
 */
export const POST = withRole(["owner", "admin"], async (request: NextRequest, session: AuthSession) => {
  const keepId = request.nextUrl.pathname.match(/\/jobs\/([^/]+)\/merge/)?.[1] ?? "";
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !z.string().uuid().safeParse(keepId).success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "A job to keep and 1 to 10 duplicate job ids are required", traceId: session.traceId } },
      { status: 422 },
    );
  }
  const { duplicate_ids } = parsed.data;
  const expected = expectedRevision(request);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_account_id', $2, true),
              set_config('app.current_role', $3, true), set_config('app.client', $4, true)`,
      [session.userId, session.accountId, session.role, session.client ?? ""],
    );
    const all = [keepId, ...duplicate_ids];
    // Lock every job (in id order) before checking and moving.
    const revision = await jobsRevision(client, session.accountId, all, "no key update");
    if (expected) await enforceRevision(expected, async () => revision);
    const result = await mergeJobs(client, session.accountId, keepId, duplicate_ids);
    for (const dup of result.archived) {
      await appendAuditLog(client, {
        account_id: session.accountId,
        entity_type: "job",
        entity_id: dup,
        action: "update",
        actor_id: session.userId,
        trace_id: session.traceId,
        new_value: { status: "cancelled", merged_into: keepId },
      });
    }
    await appendAuditLog(client, {
      account_id: session.accountId,
      entity_type: "job",
      entity_id: keepId,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      new_value: { merged_from: result.archived, moved: result.moved },
    });
    await client.query("COMMIT");
    return NextResponse.json({ data: { job_id: keepId, ...result } });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (err instanceof RevisionConflict) return revisionConflictResponse(session.traceId);
    if (err instanceof MergeRefused) {
      return NextResponse.json({ error: { code: "CONFLICT", message: err.message, traceId: session.traceId } }, { status: 409 });
    }
    logger.error("[jobs merge POST]", err, { traceId: session.traceId, jobId: keepId });
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Failed to merge jobs", traceId: session.traceId } },
      { status: 500 },
    );
  } finally {
    client.release();
  }
});
