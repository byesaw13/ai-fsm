import { z } from "zod";
import { invoiceStatusSchema } from "@ai-fsm/domain";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";
import { amountDueCents } from "../../invoices/payments";

const inputShape = {
  status: invoiceStatusSchema.optional().describe("Only this status (draft, sent, partial, paid, overdue, void)"),
  client_id: z.string().uuid().optional().describe("Limit to a single customer"),
  limit: z.number().int().min(1).max(100).default(50).describe("Max results (1-100, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  invoice_number: string;
  status: string;
  invoice_kind: string | null;
  total_cents: number;
  paid_cents: number;
  deposit_cents: number;
  due_date: string | null;
  sent_at: string | null;
  client_id: string;
  client_name: string;
  job_id: string | null;
  updated_at: string;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { status, client_id, limit } = schema.parse(input ?? {});
  const { rows } = await exec.query<Row>(
    `SELECT i.id, i.invoice_number, i.status, i.invoice_kind, i.total_cents, i.paid_cents, i.deposit_cents,
            i.due_date, i.sent_at, i.client_id, c.name AS client_name, i.job_id, i.updated_at
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
      WHERE i.account_id = $1
        AND ($2::text IS NULL OR i.status = $2)
        AND ($3::uuid IS NULL OR i.client_id = $3)
      ORDER BY i.created_at DESC
      LIMIT $4`,
    [ctx.accountId, status ?? null, client_id ?? null, limit],
  );
  const invoices = rows.map((r) => ({
    id: r.id,
    invoice_number: r.invoice_number,
    status: r.status,
    kind: r.invoice_kind,
    client_id: r.client_id,
    client_name: r.client_name,
    job_id: r.job_id,
    total: money(r.total_cents),
    paid: money(r.paid_cents),
    // What is still owed, the way the app counts it: total − deposit credit − payments.
    balance: money(amountDueCents(Number(r.total_cents), Number(r.paid_cents), Number(r.deposit_cents ?? 0))),
    due_date: r.due_date,
    sent_at: r.sent_at,
    updated_at: r.updated_at,
  }));
  return { count: invoices.length, invoices };
}

const tool: ToolModule = {
  name: "list_invoices",
  title: "Invoices",
  description:
    "List invoices in any status, newest first, optionally filtered by status and customer: number, status, totals, paid and balance. Use list_unpaid_invoices for what is owed.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
