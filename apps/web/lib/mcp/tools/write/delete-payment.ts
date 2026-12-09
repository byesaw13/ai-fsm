import { z } from "zod";
import { paymentMethodLabels, type PaymentMethod } from "@ai-fsm/domain";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { paymentRevision } from "../../../approvals/revision";

const inputShape = { payment_id: z.string().uuid().describe("Payment UUID (from get_invoice_status or get_recent_payments)") };
const schema = z.object(inputShape);

type Row = {
  amount_cents: number;
  method: string;
  status: string;
  day: string;
  invoice_number: string;
  invoice_status: string;
  client_name: string;
};

/** The payment, its invoice and customer. */
async function current(ctx: Session, id: string): Promise<Row> {
  const row = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Row>(
      `SELECT p.amount_cents, p.method, p.status,
              to_char(COALESCE(p.received_at, p.created_at) AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS day,
              i.invoice_number, i.status AS invoice_status, c.name AS client_name
         FROM payments p
         JOIN invoices i ON i.id = p.invoice_id
         JOIN clients c ON c.id = i.client_id
        WHERE p.id = $1 AND p.account_id = $2`,
      [id, ctx.accountId],
    );
    return rows[0];
  });
  if (!row) throw new ToolUserError("Payment not found");
  return row;
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { payment_id } = schema.parse(input);
  const p = await current(ctx, payment_id);
  if (p.invoice_status === "paid" || p.invoice_status === "void") {
    throw new ToolUserError(`Cannot delete payment on invoice with terminal status "${p.invoice_status}"`);
  }
  const method = paymentMethodLabels[p.method as PaymentMethod] ?? p.method;
  const pending = p.status === "paid" ? "" : ` (${p.status})`;
  return {
    title: `Delete payment ${money(p.amount_cents).formatted}`,
    body: `On ${p.invoice_number} · ${p.client_name} · ${method}${pending} ${p.day} · permanent`,
    entity_type: "payment",
    entity_id: payment_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { payment_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => paymentRevision(exec, ctx.accountId, payment_id));
  if (revision === undefined) throw new ToolUserError("Payment not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { payment_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/payments/${payment_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { payment_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_payment",
  title: "Delete payment",
  description:
    "Permanently delete a recorded payment through ai-fsm's payments route (owner only, audit logged); the invoice's paid amount and status recalculate. Refused on a paid or void invoice. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["DELETE /api/v1/payments/:id"],
  hiddenFrom: ["dovetails-os"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
