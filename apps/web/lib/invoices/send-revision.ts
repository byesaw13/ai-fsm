/**
 * What an invoice send will do, computed side-effect free the way
 * lib/invoices/send.ts does it, and the revision string built from it. The
 * send_invoice tool reads it at filing and approval; the /send route reads it
 * again inside its transaction, after locking the invoice and client rows,
 * when the approval executor passes the approved revision (see
 * lib/approvals/revision.ts). One function, so both sides agree.
 */
import { ToolUserError } from "../mcp/tools/types";
import type { Querier } from "../approvals/revision";
import { amountDueCents } from "./payments";
import { isServiceMinimumEligible, planServiceMinimum, SERVICE_MINIMUM_LABEL } from "./service-minimum";
import { rowToPricingSettings } from "../pricing/settings";
import { isEmailConfigured } from "../email/mailer";
import { serviceSmsPhone } from "../sms/messages";

/**
 * Who the /send route will reach, decided the way lib/invoices/send.ts decides
 * it: email when the customer has an address and SMTP is configured, a text
 * when they consented to texts and prefer them (both when both hold).
 * Throws the route's refusal when it would contact no one.
 */
export function sendChannels(row: Record<string, unknown>): string {
  const name = String(row.client_name);
  const email = (row.client_email as string | null) || null;
  const phone = (row.client_phone as string | null) || null;
  if (row.status === "void") throw new ToolUserError("Cannot send a void invoice");
  if (!email && !phone) throw new ToolUserError(`${name} has no email or phone on file`);
  const textPhone = serviceSmsPhone({
    sms_consent: row.sms_consent as boolean | null,
    preferred_contact: row.preferred_contact as string | null,
    phone,
  });
  const canEmail = Boolean(email) && isEmailConfigured();
  if (!canEmail && !textPhone) {
    if (!email) throw new ToolUserError(`${name} has no email address on file, and texts need their SMS consent with text as preferred contact`);
    throw new ToolUserError("Email is not configured on this server");
  }
  return [canEmail ? email : null, textPhone ? `text ${textPhone}` : null].filter(Boolean).join(" + ");
}

type PlanRow = Record<string, unknown> & {
  invoice_number: string; status: string; client_name: string; invoice_kind: string;
  total_cents: number; tax_cents: number; paid_cents: number; deposit_cents: number;
  estimate_override: string | null; updated_at_iso: string;
};

export interface SendPlan {
  row: PlanRow;
  to: string;
  total: number;
  due: number;
  floored: boolean;
  isPaid: boolean;
}

/**
 * Who the send reaches, the total after the service minimum it applies to an
 * eligible draft (planServiceMinimum, same account minimum), and what it asks
 * the customer to pay (amountDueCents; a reopened draft whose payments cover
 * it settles paid and sends a receipt). Throws ToolUserError when not found or
 * when the send would contact no one.
 */
export async function loadSendPlan(db: Querier, accountId: string, invoiceId: string): Promise<SendPlan> {
  const { rows } = await db.query(
    `SELECT i.invoice_number, i.status, i.invoice_kind, i.total_cents, i.tax_cents,
            i.paid_cents, i.deposit_cents, to_json(i.updated_at) #>> '{}' AS updated_at_iso,
            e.minimum_service_override_reason AS estimate_override,
            c.name AS client_name, c.email AS client_email, c.phone AS client_phone,
            c.sms_consent, c.preferred_contact
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       LEFT JOIN estimates e ON e.id = i.estimate_id
      WHERE i.id = $1 AND i.account_id = $2`,
    [invoiceId, accountId],
  );
  const row = rows[0] as PlanRow | undefined;
  if (!row) throw new ToolUserError("Invoice not found");
  const to = sendChannels(row);

  let total = Number(row.total_cents);
  let floored = false;
  if (row.status === "draft" && isServiceMinimumEligible({ invoiceKind: row.invoice_kind, minimumServiceOverrideReason: row.estimate_override })) {
    const lines = (await db.query(
      `SELECT total_cents, line_item_type, description FROM invoice_line_items WHERE invoice_id = $1`,
      [invoiceId],
    )).rows as Array<{ total_cents: number; line_item_type: string; description: string }>;
    const settings = (await db.query(`SELECT * FROM business_pricing_settings WHERE account_id = $1`, [accountId])).rows[0];
    const isMin = (l: { line_item_type: string; description: string }) =>
      l.line_item_type === "adjustment" && l.description === SERVICE_MINIMUM_LABEL;
    const plan = planServiceMinimum(
      lines.map((l) => ({ total_cents: Number(l.total_cents), is_service_minimum: isMin(l) })),
      rowToPricingSettings(settings).minimum_service_fee_cents,
    );
    if (plan.action !== "none") {
      const base = lines.filter((l) => !isMin(l)).reduce((sum, l) => sum + Number(l.total_cents), 0);
      const topUp = plan.action === "remove" ? 0 : plan.amountCents;
      total = Math.max(0, base + topUp) + Number(row.tax_cents);
      floored = topUp > 0;
    }
  }
  const paid = Number(row.paid_cents ?? 0);
  const due = amountDueCents(total, paid, Number(row.deposit_cents ?? 0));
  const isPaid = row.status === "paid" || (row.status === "draft" && paid > 0 && due === 0);
  return { row, to, total, due: isPaid ? 0 : due, floored, isPaid };
}

/** The invoice's updated_at plus who it reaches and what it asks: a change to any of them is a different send. */
export function sendRevision(p: SendPlan): string {
  return [p.row.updated_at_iso, p.to, p.total, p.due].join("|");
}
