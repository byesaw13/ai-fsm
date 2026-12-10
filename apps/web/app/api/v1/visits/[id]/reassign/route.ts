import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole, type AuthSession } from "@/lib/auth/middleware";
import { withDbSession } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const body = z
  .object({
    job_id: z.string().uuid().optional(),
    /** For standard and punch-list visits; omitted on a job move, the new job's only open work order is used. */
    work_order_id: z.string().uuid().nullable().optional(),
    arrived_at: z.string().datetime({ offset: true }).optional(),
    departed_at: z.string().datetime({ offset: true }).optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine((b) => b.job_id || b.work_order_id !== undefined || b.arrived_at || b.departed_at, "Nothing to change");

const ON_SITE = ["arrived", "in_progress", "waiting", "completed"];
const WORK_ORDER_TYPES = ["standard", "punch_list"];

class Refusal extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
  }
}

/**
 * POST /api/v1/visits/[id]/reassign — correct a past visit's record: the job
 * (and so customer and property) it belongs to, its work order, and its actual
 * arrival and departure (completed_at). Owner/admin only.
 *
 * Only the visit row changes. Invoices that cite it (source_visit_id),
 * payments, time entries, mileage logs and messages are left exactly as they
 * are; the response counts them so the caller can say what still points where.
 * Its status is unchanged, so no transition fires and nothing is sent.
 */
export const POST = withRole(["owner", "admin"], async (request: NextRequest, session: AuthSession) => {
  const id = request.nextUrl.pathname.split("/").at(-2)!;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message ?? "Invalid request";
    return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: msg, traceId: session.traceId } }, { status: 400 });
  }
  const b = parsed.data;

  try {
    const data = await withDbSession(session, async (db) => {
      const { rows } = await db.query<{
        id: string; status: string; visit_type: string; job_id: string; work_order_id: string | null;
        arrived_at: Date | null; completed_at: Date | null; client_id: string;
      }>(
        `SELECT v.id, v.status, v.visit_type, v.job_id, v.work_order_id, v.arrived_at, v.completed_at, j.client_id
           FROM visits v JOIN jobs j ON j.id = v.job_id AND j.account_id = v.account_id
          WHERE v.id = $1 AND v.account_id = $2 FOR UPDATE OF v`,
        [id, session.accountId],
      );
      const before = rows[0];
      if (!before) throw new Refusal("Visit not found", 404);
      if (before.status === "cancelled") throw new Refusal("This visit was cancelled; there is nothing to correct");

      let jobId = before.job_id;
      let targetClient = before.client_id;
      if (b.job_id && b.job_id !== before.job_id) {
        const job = await db.query<{ client_id: string; status: string }>(
          `SELECT client_id, status FROM jobs WHERE id = $1 AND account_id = $2`,
          [b.job_id, session.accountId],
        );
        if (!job.rows[0]) throw new Refusal("Job not found", 404);
        jobId = b.job_id;
        targetClient = job.rows[0].client_id;
      }

      // Standard and punch-list visits always hang off a work order on their job
      // (visits_work_order_type_check); other visit types never do.
      const needsWorkOrder = WORK_ORDER_TYPES.includes(before.visit_type);
      let workOrderId = before.work_order_id;
      if (b.work_order_id !== undefined) {
        if (b.work_order_id && !needsWorkOrder) throw new Refusal(`A ${before.visit_type.replace(/_/g, " ")} visit has no work order`);
        if (!b.work_order_id && needsWorkOrder) throw new Refusal("This kind of visit must stay on a work order; give one on its job");
        workOrderId = b.work_order_id;
      } else if (needsWorkOrder && jobId !== before.job_id) {
        const open = await db.query<{ id: string; title: string }>(
          `SELECT id, title FROM work_orders
            WHERE job_id = $1 AND account_id = $2 AND status NOT IN ('draft', 'cancelled')
            ORDER BY created_at`,
          [jobId, session.accountId],
        );
        if (open.rows.length === 1) workOrderId = open.rows[0].id;
        else if (open.rows.length === 0) throw new Refusal("That job has no work order to put this visit on; create one (ready) first, or pass work_order_id");
        else throw new Refusal(`That job has ${open.rows.length} work orders (${open.rows.map((w) => w.title).join(", ")}); say which with work_order_id`);
      }
      if (workOrderId) {
        const wo = await db.query<{ job_id: string | null; status: string }>(
          `SELECT job_id, status FROM work_orders WHERE id = $1 AND account_id = $2`,
          [workOrderId, session.accountId],
        );
        if (!wo.rows[0]) throw new Refusal("Work order not found", 404);
        if (wo.rows[0].job_id !== jobId) throw new Refusal("That work order belongs to a different job");
        if (wo.rows[0].status === "draft") throw new Refusal("A draft work order can't have visits; mark it ready first");
      }

      const arrived = b.arrived_at ? new Date(b.arrived_at) : before.arrived_at;
      const departed = b.departed_at ? new Date(b.departed_at) : before.completed_at;
      if ((b.arrived_at || b.departed_at) && !ON_SITE.includes(before.status)) {
        throw new Refusal(`This visit is ${before.status}; only a visit that was on site can get arrival or departure times`);
      }
      if (b.departed_at && before.status !== "completed") {
        throw new Refusal("Only a completed visit has a departure time");
      }
      const now = Date.now() + 5 * 60_000;
      if ((b.arrived_at && new Date(b.arrived_at).getTime() > now) || (b.departed_at && new Date(b.departed_at).getTime() > now)) {
        throw new Refusal("Arrival and departure can't be in the future");
      }
      if (arrived && departed && arrived.getTime() >= departed.getTime()) {
        throw new Refusal("Arrival must be before departure");
      }

      await db.query(
        `UPDATE visits SET job_id = $3, work_order_id = $4, arrived_at = $5, completed_at = $6
          WHERE id = $1 AND account_id = $2`,
        [id, session.accountId, jobId, workOrderId, arrived, departed],
      );

      const iso = (d: Date | null) => (d ? d.toISOString() : null);
      const changes: Record<string, { from: string | null; to: string | null }> = {};
      if (jobId !== before.job_id) changes.job_id = { from: before.job_id, to: jobId };
      if (workOrderId !== before.work_order_id) changes.work_order_id = { from: before.work_order_id, to: workOrderId };
      if (iso(arrived) !== iso(before.arrived_at)) changes.arrived_at = { from: iso(before.arrived_at), to: iso(arrived) };
      if (iso(departed) !== iso(before.completed_at)) changes.departed_at = { from: iso(before.completed_at), to: iso(departed) };

      if (Object.keys(changes).length > 0) {
        await appendAuditLog(db, {
          account_id: session.accountId,
          entity_type: "visit",
          entity_id: id,
          action: "update",
          actor_id: session.userId,
          trace_id: session.traceId,
          old_value: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.from])),
          new_value: { ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.to])), action: "reassign", reason: b.reason },
        });
      }

      // What still cites this visit, untouched by design.
      const { rows: left } = await db.query<{ invoices: number; invoices_other_job: number; time_entries: number; mileage_logs: number; messages: number }>(
        `SELECT (SELECT count(*) FROM invoices WHERE source_visit_id = $1 AND account_id = $2)::int AS invoices,
                (SELECT count(*) FROM invoices WHERE source_visit_id = $1 AND account_id = $2 AND job_id IS DISTINCT FROM $3)::int AS invoices_other_job,
                (SELECT count(*) FROM activity_entries WHERE entity_type = 'visit' AND entity_id = $1 AND account_id = $2 AND voided_at IS NULL)::int AS time_entries,
                (SELECT count(*) FROM mileage_logs WHERE visit_id = $1 AND account_id = $2)::int AS mileage_logs,
                (SELECT count(*) FROM communications_log WHERE visit_id = $1 AND account_id = $2)::int AS messages`,
        [id, session.accountId, jobId],
      );
      return { visit_id: id, changes, other_customer: targetClient !== before.client_id, left_unchanged: left[0] };
    });
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof Refusal) {
      return NextResponse.json({ error: { code: err.status === 404 ? "NOT_FOUND" : "REJECTED", message: err.message, traceId: session.traceId } }, { status: err.status });
    }
    logger.error("POST /api/v1/visits/[id]/reassign", err, { traceId: session.traceId });
    return NextResponse.json({ error: { code: "INTERNAL_ERROR", message: "Could not correct the visit", traceId: session.traceId } }, { status: 500 });
  }
});
