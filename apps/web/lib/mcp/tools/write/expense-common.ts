import { z } from "zod";
import { expenseCategorySchema } from "@ai-fsm/domain";
import type { Session } from "../types";
import { money } from "../shared";
import { callRoute } from "./call-route";
import { expenseDateKey } from "../../../expenses/duplicate-match";

/** Shared by the expense tools (TASK-267). */
export const expenseId = z.string().uuid().describe("Expense UUID (from list_expenses)");
export const expenseCategory = expenseCategorySchema.describe(
  "materials, tools, fuel, vehicle, subcontractors, office, insurance, utilities, marketing, meals, travel or other",
);
export const expenseDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Date on the receipt, YYYY-MM-DD");

/** The GET route every expense tool may call to return the expense it touched. */
export const EXPENSE_GET = "GET /api/v1/expenses/:id";

type Row = Record<string, unknown>;

/** An expense row from the routes, compact: money as cents + display string, date as YYYY-MM-DD. */
export function compactExpense(e: Row) {
  return {
    id: e.id,
    vendor_name: e.vendor_name,
    category: e.category,
    amount: money(Number(e.amount_cents ?? 0)),
    expense_date: e.expense_date ? expenseDateKey(e.expense_date as string | Date) : null,
    job_id: e.job_id ?? null,
    job_title: e.job_title ?? null,
    client_id: e.client_id ?? null,
    client_name: e.client_name ?? null,
    notes: e.notes ?? null,
    has_receipt: Boolean(e.receipt_url),
    updated_at: e.updated_at,
  };
}

/** The expense as GET /api/v1/expenses/:id returns it. */
export async function readExpense(ctx: Session, id: string) {
  const { json } = await callRoute(ctx, "GET", `/api/v1/expenses/${id}`);
  return compactExpense((json as { data: Row }).data);
}
