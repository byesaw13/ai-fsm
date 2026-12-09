/**
 * Merge duplicate jobs into one (TASK-269, from TASK-268's duplicate jobs).
 * Everything that hangs on a duplicate moves to the kept job, then each
 * duplicate is archived ('cancelled', restorable). Runs inside the caller's
 * transaction with the app.* session set; the caller locks the jobs first.
 *
 * MOVED_BY_JOB_ID must list every table with a job_id column (a test compares
 * it with information_schema), so a new table cannot be silently left behind.
 */
import type { Querier } from "../approvals/revision";
import { archiveBlocker } from "./archive";

export class MergeRefused extends Error {}

/** Tables whose job_id moves as is. */
export const MOVED_BY_JOB_ID = [
  "booking_requests",
  "communications_log",
  "estimates",
  "expenses",
  "job_material_lines",
  "mileage_logs",
  "travel_calculation_snapshots",
  "visit_candidates",
  "work_orders", // before visits: a visit's job must match its work order's
  "visits",
] as const;

/** job_id tables handled with a rule of their own (below). */
export const MOVED_WITH_RULES = ["invoices", "payments", "portal_job_updates"] as const;

/** Tables that point at a job by (entity_type 'job', entity_id). */
export const MOVED_BY_ENTITY = ["action_items", "activity_entries", "document_links", "asset_links"] as const;

type Job = { id: string; title: string; status: string; client_id: string; property_id: string | null };

export async function mergeJobs(
  db: Querier,
  accountId: string,
  keepId: string,
  duplicateIds: string[],
): Promise<{ moved: Record<string, number>; archived: string[] }> {
  const dupIds = [...new Set(duplicateIds)];
  if (dupIds.length === 0) throw new MergeRefused("Name at least one duplicate job");
  if (dupIds.includes(keepId)) throw new MergeRefused("A job cannot be merged into itself");

  const { rows: jobs } = await db.query(
    `SELECT id, title, status, client_id, property_id FROM jobs WHERE account_id = $1 AND id = ANY($2::uuid[])`,
    [accountId, [keepId, ...dupIds]],
  );
  const byId = new Map<string, Job>(jobs.map((j: Job) => [j.id, j]));
  const keep = byId.get(keepId);
  if (!keep) throw new MergeRefused("The job to keep was not found");
  const missing = dupIds.filter((d) => !byId.has(d));
  if (missing.length) throw new MergeRefused(`Job not found: ${missing.join(", ")}`);
  if (keep.status === "cancelled") throw new MergeRefused(`"${keep.title}" is archived; restore it or keep another job`);
  const dups = dupIds.map((d) => byId.get(d)!);
  for (const d of dups) {
    if (d.client_id !== keep.client_id) throw new MergeRefused(`"${d.title}" belongs to a different customer`);
    const blocked = await archiveBlocker(db, accountId, d, { allowBookedVisits: true, allowPaidInvoices: true });
    if (blocked) throw new MergeRefused(blocked);
  }

  const { rows: finals } = await db.query(
    `SELECT invoice_number FROM invoices
      WHERE account_id = $1 AND job_id = ANY($2::uuid[]) AND status <> 'void' AND invoice_kind IN ('final', 'standard')
      ORDER BY invoice_number`,
    [accountId, [keepId, ...dupIds]],
  );
  if (finals.length > 1) {
    throw new MergeRefused(
      `These jobs have ${finals.length} open invoices (${finals.map((f: { invoice_number: string }) => f.invoice_number).join(", ")}); a job can have one. Void or delete the extra first.`,
    );
  }

  const moved: Record<string, number> = {};
  const count = (table: string, n: number | null | undefined) => {
    if (n) moved[table] = (moved[table] ?? 0) + n;
  };
  const params = [keepId, dupIds, accountId];

  for (const table of MOVED_BY_JOB_ID) {
    const r = (await db.query(
      `UPDATE ${table} SET job_id = $1 WHERE job_id = ANY($2::uuid[]) AND account_id = $3`,
      params,
    )) as { rowCount?: number };
    count(table, r.rowCount);
  }

  // Void invoices stay where they were (immutable), with their payments.
  const inv = (await db.query(
    `UPDATE invoices SET job_id = $1 WHERE job_id = ANY($2::uuid[]) AND account_id = $3 AND status <> 'void'`,
    params,
  )) as { rowCount?: number };
  count("invoices", inv.rowCount);
  const pay = (await db.query(
    `UPDATE payments p SET job_id = $1
      WHERE p.job_id = ANY($2::uuid[]) AND p.account_id = $3
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = p.invoice_id AND i.status = 'void')`,
    params,
  )) as { rowCount?: number };
  count("payments", pay.rowCount);
  // One portal update per job: move a duplicate's only when the kept job has none.
  const portal = (await db.query(
    `UPDATE portal_job_updates SET job_id = $1
      WHERE id = (SELECT id FROM portal_job_updates WHERE job_id = ANY($2::uuid[]) AND account_id = $3 ORDER BY updated_at DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM portal_job_updates WHERE job_id = $1)`,
    params,
  )) as { rowCount?: number };
  count("portal_job_updates", portal.rowCount);

  for (const table of MOVED_BY_ENTITY) {
    const unique = table === "document_links" ? "paperless_doc_id" : table === "asset_links" ? "homebox_item_id" : null;
    // A document or Homebox item may be linked once per job: move one link per
    // item (the oldest) and only when the kept job lacks it; any extra link
    // stays on its archived duplicate.
    const r = (await db.query(
      `UPDATE ${table} t SET entity_id = $1
        WHERE t.entity_type = 'job' AND t.entity_id = ANY($2::uuid[]) AND t.account_id = $3
        ${
          unique
            ? `AND t.id IN (SELECT DISTINCT ON (s.${unique}) s.id FROM ${table} s
                             WHERE s.entity_type = 'job' AND s.entity_id = ANY($2::uuid[]) AND s.account_id = $3
                             ORDER BY s.${unique}, s.created_at, s.id)
               AND NOT EXISTS (SELECT 1 FROM ${table} k WHERE k.account_id = t.account_id AND k.entity_type = 'job' AND k.entity_id = $1 AND k.${unique} = t.${unique})`
            : ""
        }`,
      params,
    )) as { rowCount?: number };
    count(table, r.rowCount);
  }
  const vsa = (await db.query(
    `UPDATE vehicle_session_activities a SET entity_id = $1
      FROM vehicle_sessions s
     WHERE a.session_id = s.id AND s.account_id = $3 AND a.entity_type = 'job' AND a.entity_id = ANY($2::uuid[])`,
    params,
  )) as { rowCount?: number };
  count("vehicle_session_activities", vsa.rowCount);
  const issues = (await db.query(
    `UPDATE property_issues
        SET linked_job_ids = ARRAY(
              SELECT DISTINCT CASE WHEN x = ANY($2::uuid[]) THEN $1::uuid ELSE x END FROM unnest(linked_job_ids) AS x),
            updated_at = now()
      WHERE account_id = $3 AND linked_job_ids && $2::uuid[]`,
    params,
  )) as { rowCount?: number };
  count("property_issues", issues.rowCount);

  if (!keep.property_id) {
    const withProperty = dups.find((d) => d.property_id);
    if (withProperty) {
      await db.query(`UPDATE jobs SET property_id = $1, updated_at = now() WHERE id = $2 AND account_id = $3`, [
        withProperty.property_id,
        keepId,
        accountId,
      ]);
    }
  }
  await db.query(
    `UPDATE jobs SET status = 'cancelled', updated_at = now() WHERE id = ANY($1::uuid[]) AND account_id = $2`,
    [dupIds, accountId],
  );
  return { moved, archived: dupIds };
}
