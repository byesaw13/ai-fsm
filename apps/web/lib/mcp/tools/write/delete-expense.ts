import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { expenseId } from "./expense-common";
import { withReadOnlySession } from "../../read-session";
import { expenseRevision } from "../../../approvals/revision";

const inputShape = { expense_id: expenseId };
const schema = z.object(inputShape);

type Row = { vendor_name: string; amount_cents: number; day: string; job_title: string | null };

async function current(ctx: Session, id: string): Promise<Row> {
  const row = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Row>(
      `SELECT e.vendor_name, e.amount_cents, to_char(e.expense_date, 'YYYY-MM-DD') AS day,
              j.title AS job_title
         FROM expenses e
         LEFT JOIN jobs j ON j.id = e.job_id
        WHERE e.id = $1 AND e.account_id = $2`,
      [id, ctx.accountId],
    );
    return rows[0];
  });
  if (!row) throw new ToolUserError("Expense not found");
  return row;
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { expense_id } = schema.parse(input);
  const e = await current(ctx, expense_id);
  return {
    title: `Delete expense ${money(e.amount_cents).formatted}`,
    body: [e.vendor_name, e.day, e.job_title, "permanent"].filter(Boolean).join(" · "),
    entity_type: "expense",
    entity_id: expense_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { expense_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => expenseRevision(exec, ctx.accountId, expense_id));
  if (revision === undefined) throw new ToolUserError("Expense not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { expense_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/expenses/${expense_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { expense_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_expense",
  title: "Delete expense",
  description:
    "Permanently delete an expense and its receipt lines through ai-fsm's expenses route (audit logged). " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["DELETE /api/v1/expenses/:id"],
  hiddenFrom: ["dovetails-os"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
