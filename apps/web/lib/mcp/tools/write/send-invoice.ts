import { z } from "zod";
import type { ApprovalSummary, Session, WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";
import { withReadOnlySession } from "../../read-session";
import { loadSendPlan, sendRevision } from "../../../invoices/send-revision";

const inputShape = { invoice_id: invoiceId };
const schema = z.object(inputShape);

/** What the approved send will do (lib/invoices/send-revision.ts), read-only. */
export function sendPlan(ctx: Session, invoice_id: string) {
  return withReadOnlySession(ctx, (exec) => loadSendPlan(exec, ctx.accountId, invoice_id));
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
  return sendRevision(await sendPlan(ctx, invoice_id));
}

// Runs only from the approval executor, which sets ctx.allowCustomerSend and
// ctx.approvedRevision: the route re-checks that revision under its row locks
// before anything goes out.
export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/send`, undefined, {
    expectedRevision: ctx.approvedRevision,
  });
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
