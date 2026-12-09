/**
 * Archiving a job (TASK-269): status 'cancelled', restorable to draft. Shared
 * by the archive route, the merge route (for the duplicates) and archive_job's
 * approval summary, so the owner is refused for the same reasons everywhere.
 */
import type { Querier } from "../approvals/revision";

const ARCHIVABLE_JOB_STATUSES = ["draft", "quoted", "scheduled", "in_progress"] as const;

/** Visits that still count as booked (not done or cancelled). */
const BOOKED_VISIT_SQL = "v.status NOT IN ('completed', 'cancelled')";

type JobForArchive = { id: string; title: string; status: string; client_id: string; client_name: string };

export async function jobForArchive(db: Querier, accountId: string, jobId: string): Promise<JobForArchive | undefined> {
  const { rows } = await db.query(
    `SELECT j.id, j.title, j.status, j.client_id, c.name AS client_name
       FROM jobs j JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
      WHERE j.id = $1 AND j.account_id = $2`,
    [jobId, accountId],
  );
  return rows[0];
}

const when = (d: Date | string | null) =>
  d
    ? new Date(d).toLocaleString("en-US", {
        timeZone: "America/New_York",
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "no time set";

/**
 * Why this job cannot be archived, or null. `allowBookedVisits` is for merge:
 * its visits move to the kept job first, so they are not left behind.
 */
export async function archiveBlocker(
  db: Querier,
  accountId: string,
  job: Pick<JobForArchive, "id" | "title" | "status">,
  opts: { allowBookedVisits?: boolean; allowPaidInvoices?: boolean } = {},
): Promise<string | null> {
  if (job.status === "cancelled") return `"${job.title}" is already archived`;
  if (!(ARCHIVABLE_JOB_STATUSES as readonly string[]).includes(job.status)) {
    return `"${job.title}" is ${job.status}; only draft, quoted, scheduled or in-progress jobs can be archived`;
  }
  if (!opts.allowBookedVisits) {
    const { rows } = await db.query(
      `SELECT v.scheduled_start FROM visits v
        WHERE v.job_id = $1 AND v.account_id = $2 AND ${BOOKED_VISIT_SQL}
        ORDER BY v.scheduled_start NULLS LAST LIMIT 1`,
      [job.id, accountId],
    );
    if (rows[0]) return `"${job.title}" still has a visit booked (${when(rows[0].scheduled_start)}); cancel or move it first`;
  }
  if (!opts.allowPaidInvoices) {
    const { rows } = await db.query(
      `SELECT invoice_number FROM invoices
        WHERE job_id = $1 AND account_id = $2 AND status <> 'void' AND paid_cents > 0 LIMIT 1`,
      [job.id, accountId],
    );
    if (rows[0]) return `"${job.title}" has a paid invoice (${rows[0].invoice_number}); it cannot be archived`;
  }
  return null;
}
