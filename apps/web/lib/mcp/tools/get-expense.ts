import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { EXPENSE_GET, expenseId, readExpense } from "./write/expense-common";

const inputShape = { expense_id: expenseId };
const schema = z.object(inputShape);

// Reads GET /api/v1/expenses/:id over loopback (see `routes`), so `exec` is unused.
export async function run(_exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { expense_id } = schema.parse(input);
  return { expense: await readExpense(ctx, expense_id) };
}

const tool: ToolModule = {
  name: "get_expense",
  title: "Expense",
  description: "One expense: vendor, category, amount, date, job and customer, notes and whether a receipt photo is attached.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  routes: [EXPENSE_GET],
  run,
};

export default tool;
