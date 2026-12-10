import type { Querier, RowLock } from "@/lib/approvals/revision";
import { resolveRecipient } from "./logic";

/**
 * A job report send (send_customer_report): the report's state and text, and
 * who it would go to. A text edit, a publish or withdraw, a new invoice payer
 * or a changed email, phone or texting consent after the owner's tap is a
 * change. Locks the job row when `mode` is set. Undefined when the job is missing.
 */
export async function jobReportRevision(db: Querier, accountId: string, jobId: string, mode?: RowLock) {
  const job = await db.query(
    `SELECT id FROM jobs WHERE id = $1 AND account_id = $2${mode ? ` FOR ${mode.toUpperCase()}` : ""}`,
    [jobId, accountId],
  );
  if (job.rows.length === 0) return undefined;
  const report = await db.query(
    `SELECT concat_ws('|', status, to_json(updated_at) #>> '{}', md5(title || '|' || summary)) AS r
       FROM portal_job_updates WHERE job_id = $1 AND account_id = $2`,
    [jobId, accountId],
  );
  const invoices = await db.query(
    `SELECT client_id::text, status, billing_context FROM invoices WHERE job_id = $1 AND account_id = $2`,
    [jobId, accountId],
  );
  const recipient = resolveRecipient(invoices.rows);
  let to = recipient.ok ? recipient.clientId : `none:${recipient.reason}`;
  if (recipient.ok) {
    const c = await db.query(
      `SELECT concat_ws('|', id, email, phone, sms_consent) AS r FROM clients WHERE id = $1 AND account_id = $2`,
      [recipient.clientId, accountId],
    );
    to = (c.rows[0]?.r as string | undefined) ?? to;
  }
  return [(report.rows[0]?.r as string | undefined) ?? "none", to].join("#");
}
