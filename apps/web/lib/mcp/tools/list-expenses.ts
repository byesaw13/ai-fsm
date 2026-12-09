import { z } from "zod";
import { expenseCategorySchema } from "@ai-fsm/domain";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only expenses dated on or after this day (YYYY-MM-DD)"),
  job_id: z.string().uuid().optional().describe("Only this job's expenses"),
  category: expenseCategorySchema.optional().describe("Only this category"),
  limit: z.number().int().min(1).max(100).default(50).describe("Max results (1-100, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  vendor_name: string;
  category: string;
  amount_cents: number;
  day: string;
  job_id: string | null;
  job_title: string | null;
  client_name: string | null;
  notes: string | null;
};

// The expenses list route has no "since" filter, so this reads SQL (read-only, account-scoped).
export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { since, job_id, category, limit } = schema.parse(input ?? {});
  const { rows } = await exec.query<Row>(
    `SELECT e.id, e.vendor_name, e.category, e.amount_cents,
            to_char(e.expense_date, 'YYYY-MM-DD') AS day,
            e.job_id, j.title AS job_title, c.name AS client_name, e.notes
       FROM expenses e
       LEFT JOIN jobs j ON j.id = e.job_id
       LEFT JOIN clients c ON c.id = e.client_id
      WHERE e.account_id = $1
        AND ($2::date IS NULL OR e.expense_date >= $2::date)
        AND ($3::uuid IS NULL OR e.job_id = $3)
        AND ($4::text IS NULL OR e.category = $4)
      ORDER BY e.expense_date DESC, e.created_at DESC
      LIMIT $5`,
    [ctx.accountId, since ?? null, job_id ?? null, category ?? null, limit],
  );
  const expenses = rows.map((r) => ({
    id: r.id,
    vendor_name: r.vendor_name,
    category: r.category,
    amount: money(r.amount_cents),
    expense_date: r.day,
    job_id: r.job_id,
    job_title: r.job_title,
    client_name: r.client_name,
    notes: r.notes,
  }));
  return { count: expenses.length, total: money(rows.reduce((s, r) => s + Number(r.amount_cents), 0)), expenses };
}

const tool: ToolModule = {
  name: "list_expenses",
  title: "Expenses",
  description:
    "List expenses, newest first, optionally since a date and for one job or category: vendor, category, amount, date, job. total sums the rows returned.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
