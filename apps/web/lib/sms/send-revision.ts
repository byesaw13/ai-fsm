import type { Querier, RowLock } from "@/lib/approvals/revision";

/**
 * What an approved chat text depends on (TASK-273): the customer's phone and
 * texting consent, and for a billing text the invoice's status and money. A
 * STOP, a new number or a payment after the owner approved makes it differ,
 * and the texting route refuses (409) instead of sending.
 * Undefined when the client (or that invoice of theirs) doesn't exist.
 */
export async function textRevision(
  db: Querier,
  accountId: string,
  clientId: string,
  invoiceId: string | null,
  mode?: RowLock,
): Promise<string | undefined> {
  const { rows } = await db.query(
    `SELECT i.id AS invoice_id,
            concat_ws('|', c.phone, c.sms_consent, c.sms_consent_source,
              i.status, i.total_cents, i.paid_cents, i.deposit_cents, to_json(i.updated_at) #>> '{}') AS revision
       FROM clients c
       LEFT JOIN invoices i ON i.id = $3 AND i.client_id = c.id AND i.account_id = c.account_id
      WHERE c.id = $1 AND c.account_id = $2${mode ? ` FOR ${mode.toUpperCase()} OF c` : ""}`,
    [clientId, accountId, invoiceId],
  );
  const row = rows[0];
  if (!row || (invoiceId && !row.invoice_id)) return undefined;
  return row.revision as string;
}
