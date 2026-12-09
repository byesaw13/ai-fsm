import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceForSummary, invoiceId, readInvoice } from "./invoice-common";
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

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { invoice_id } = schema.parse(input);
  const row = await invoiceForSummary(ctx, invoice_id);
  const to = sendChannels(row);
  const receipt = row.status === "paid" ? " · paid receipt" : "";
  return {
    title: `Send invoice ${row.invoice_number}`,
    body: `To ${row.client_name} (${to}) · ${money(Number(row.total_cents)).formatted}${receipt}`,
    entity_type: "invoice",
    entity_id: invoice_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { invoice_id } = schema.parse(input);
  return ((await invoiceForSummary(ctx, invoice_id)).updated_at_iso as string | null) ?? null;
}

// Runs only from the approval executor, which sets ctx.allowCustomerSend.
export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/send`);
  const r = json as { sentTo?: string | null; isPaid?: boolean };
  const invoice = await readInvoice(ctx, invoice_id);
  return {
    sent: true,
    sent_to: r.sentTo ?? null,
    paid_receipt: r.isPaid ?? false,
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
