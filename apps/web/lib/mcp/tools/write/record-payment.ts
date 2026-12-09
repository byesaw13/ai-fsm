import { z } from "zod";
import { paymentMethodSchema, paymentTypeSchema } from "@ai-fsm/domain";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE, money } from "../shared";
import { callRoute } from "./call-route";
import { invoiceId } from "./invoice-common";

const inputShape = {
  invoice_id: invoiceId,
  amount_cents: z.number().int().positive(),
  method: paymentMethodSchema.describe("square, venmo, cash, check, zelle, ach (card, transfer, other are legacy)"),
  payment_type: paymentTypeSchema.optional().describe("Default progress; refund is a ledger-only record"),
  received_at: z.string().datetime().optional().describe("ISO date-time received; default now"),
  notes: z.string().nullable().optional(),
  idempotency_key: z.string().min(1).max(128).optional().describe("Same key again returns the first payment instead of a duplicate"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/payments`, body);
  const d = (json as {
    data: { payment_id: string; created: boolean; invoice_status?: string; invoice_paid_cents?: number; invoice_total_cents?: number };
  }).data;
  return {
    invoice_id,
    payment_id: d.payment_id,
    created: d.created,
    ...(d.created
      ? { invoice_status: d.invoice_status, invoice_paid: money(d.invoice_paid_cents), invoice_total: money(d.invoice_total_cents) }
      : {}),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "record_payment",
  title: "Record payment",
  description:
    "Record money received on a sent, partial or overdue invoice through ai-fsm's payments route; the invoice's paid amount and status update (fully paid closes the job). Refused over the balance or as a duplicate within 60 seconds.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/payments"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
