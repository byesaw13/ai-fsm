import { z } from "zod";
import { ToolUserError, type Session } from "../types";
import { money } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { amountDueCents } from "../../../invoices/payments";

/** Shared by the invoice and payment tools (TASK-267). */
export const invoiceId = z.string().uuid().describe("Invoice UUID (from list_invoices)");

/** The GET route every invoice tool may call to return the invoice it touched. */
export const INVOICE_GET = "GET /api/v1/invoices/:id";

type Row = Record<string, unknown>;

const num = (v: unknown) => Number(v ?? 0);

/** A line item, money as cents + display string. */
export function compactLine(l: Row) {
  return {
    id: l.id,
    description: l.description,
    quantity: num(l.quantity),
    unit_price: money(num(l.unit_price_cents)),
    total: money(num(l.total_cents)),
    line_item_type: l.line_item_type,
  };
}

/**
 * The routes' `totals` object (subtotal, tax, total, paid, balance). The
 * routes' balance_cents is total − deposit credit (what the invoice may
 * collect, payments not counted); `balance` here is what is still owed,
 * amountDueCents(total, paid, deposit) as the app shows it.
 */
export function compactTotals(t: Row | null | undefined) {
  if (!t) return null;
  const total = num(t.total_cents);
  const paid = num(t.paid_cents);
  return {
    subtotal: money(num(t.subtotal_cents)),
    tax: money(num(t.tax_cents)),
    total: money(total),
    paid: money(paid),
    balance: money(amountDueCents(total, paid, total - num(t.balance_cents))),
  };
}

/** The invoice as GET /api/v1/invoices/[id] has it, trimmed for the caller. */
export async function readInvoice(ctx: Session, id: string) {
  const { json } = await callRoute(ctx, "GET", `/api/v1/invoices/${id}`);
  const i = (json as { data: Row & { line_items?: Row[] } }).data;
  return {
    id: i.id as string,
    invoice_number: i.invoice_number as string,
    status: i.status as string,
    client_id: i.client_id,
    client_name: i.client_name,
    job_id: i.job_id,
    subtotal: money(num(i.subtotal_cents)),
    tax: money(num(i.tax_cents)),
    total: money(num(i.total_cents)),
    paid: money(num(i.paid_cents)),
    due_date: i.due_date,
    sent_at: i.sent_at,
    notes: i.notes,
    updated_at: i.updated_at,
    line_items: (i.line_items ?? []).map(compactLine),
  };
}

/**
 * The invoice and its customer for an approval summary, read-only and
 * account-scoped; `updated_at_iso` is the revision (same text at filing and
 * at approval).
 */
export async function invoiceForSummary(ctx: Session, id: string): Promise<Row> {
  const row = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Row>(
      `SELECT i.id, i.invoice_number, i.status, i.total_cents, i.paid_cents,
              to_json(i.updated_at) #>> '{}' AS updated_at_iso,
              c.name AS client_name, c.email AS client_email, c.phone AS client_phone,
              c.sms_consent, c.preferred_contact
         FROM invoices i
         JOIN clients c ON c.id = i.client_id
        WHERE i.id = $1 AND i.account_id = $2`,
      [id, ctx.accountId],
    );
    return rows[0];
  });
  if (!row) throw new ToolUserError("Invoice not found");
  return row;
}
