import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";
import { withReadOnlySession } from "../../read-session";
import { amountDueCents } from "../../../invoices/payments";
import { isServiceMinimumEligible, planServiceMinimum, SERVICE_MINIMUM_LABEL } from "../../../invoices/service-minimum";
import { rowToPricingSettings } from "../../../pricing/settings";
import { isEmailConfigured } from "../../../email/mailer";
import { serviceSmsPhone } from "../../../sms/messages";

const inputShape = { invoice_id: invoiceId };
const schema = z.object(inputShape);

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

/**
 * What the approved send will do, computed side-effect free the way
 * lib/invoices/send.ts does it: who it reaches, the total after the service
 * minimum it applies to an eligible draft (planServiceMinimum, same account
 * minimum), and what it asks the customer to pay (amountDueCents; a reopened
 * draft whose payments cover it settles paid and sends a receipt).
 */
export async function sendPlan(ctx: Session, invoice_id: string) {
  const found = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<PlanRow>(
      `SELECT i.invoice_number, i.status, i.invoice_kind, i.total_cents, i.tax_cents,
              i.paid_cents, i.deposit_cents, to_json(i.updated_at) #>> '{}' AS updated_at_iso,
              e.minimum_service_override_reason AS estimate_override,
              c.name AS client_name, c.email AS client_email, c.phone AS client_phone,
              c.sms_consent, c.preferred_contact
         FROM invoices i
         JOIN clients c ON c.id = i.client_id
         LEFT JOIN estimates e ON e.id = i.estimate_id
        WHERE i.id = $1 AND i.account_id = $2`,
      [invoice_id, ctx.accountId],
    );
    const row = rows[0];
    if (!row || row.status !== "draft") return { row, lines: [], settings: undefined };
    const lines = await exec.query<{ total_cents: number; line_item_type: string; description: string }>(
      `SELECT total_cents, line_item_type, description FROM invoice_line_items WHERE invoice_id = $1`,
      [invoice_id],
    );
    const settings = await exec.query(`SELECT * FROM business_pricing_settings WHERE account_id = $1`, [ctx.accountId]);
    return { row, lines: lines.rows, settings: settings.rows[0] };
  });
  const row = found.row;
  if (!row) throw new ToolUserError("Invoice not found");
  const to = sendChannels(row);

  let total = Number(row.total_cents);
  let floored = false;
  if (row.status === "draft" && isServiceMinimumEligible({ invoiceKind: row.invoice_kind, minimumServiceOverrideReason: row.estimate_override })) {
    const isMin = (l: { line_item_type: string; description: string }) =>
      l.line_item_type === "adjustment" && l.description === SERVICE_MINIMUM_LABEL;
    const plan = planServiceMinimum(
      found.lines.map((l) => ({ total_cents: Number(l.total_cents), is_service_minimum: isMin(l) })),
      rowToPricingSettings(found.settings).minimum_service_fee_cents,
    );
    if (plan.action !== "none") {
      const base = found.lines.filter((l) => !isMin(l)).reduce((sum, l) => sum + Number(l.total_cents), 0);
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

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { invoice_id } = schema.parse(input);
  const p = await sendPlan(ctx, invoice_id);
  const parts = [`To ${p.row.client_name} (${p.to})`, money(p.total).formatted + (p.floored ? " (incl. service minimum)" : "")];
  if (p.isPaid) parts.push("paid receipt");
  else if (p.due !== p.total) parts.push(`${money(p.due).formatted} due`);
  return {
    title: `Send invoice ${p.row.invoice_number}`,
    body: parts.join(" · "),
    entity_type: "invoice",
    entity_id: invoice_id,
  };
}

/** The invoice's updated_at plus who it reaches and what it asks: a change to any of them is caught at approval. */
export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { invoice_id } = schema.parse(input);
  const p = await sendPlan(ctx, invoice_id);
  return [p.row.updated_at_iso, p.to, p.total, p.due].join("|");
}

// Runs only from the approval executor, which sets ctx.allowCustomerSend.
export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/send`);
  const r = json as { sentTo?: string | null; isPaid?: boolean };
  const sent = { sent: true, sent_to: r.sentTo ?? null, paid_receipt: r.isPaid ?? false };
  // The send happened; the re-read is best-effort, so its failure never turns
  // a delivered invoice into a failed request.
  let invoice: Awaited<ReturnType<typeof readInvoice>>;
  try {
    invoice = await readInvoice(ctx, invoice_id);
  } catch {
    return { ...sent, invoice: { id: invoice_id } };
  }
  return {
    ...sent,
    invoice: { id: invoice.id, invoice_number: invoice.invoice_number, status: invoice.status, total: invoice.total, sent_at: invoice.sent_at, updated_at: invoice.updated_at },
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "send_invoice",
  title: "Send invoice to the customer",
  description:
    "Email (and/or text, if they opted in to texts) the invoice with its pay link to the customer through ai-fsm's send route; a draft becomes sent. A paid invoice sends a receipt; void cannot be sent. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/send", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  risk: "customer_send",
  summarize,
  readRevision,
  run,
};

export default tool;
