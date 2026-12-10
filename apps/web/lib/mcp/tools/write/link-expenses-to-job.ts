import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  job_id: z.string().uuid(),
  expense_ids: z
    .array(z.string().uuid())
    .min(1)
    .max(20)
    .optional()
    .describe("Material expenses to put on this job; leave out to list the ones that can be linked"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { job_id, expense_ids } = schema.parse(input);
  if (!expense_ids) {
    const { json } = await callRoute(ctx, "GET", `/api/v1/jobs/${job_id}/linkable-expenses`);
    const expenses = (json as { data: { expenses: unknown[] } }).data.expenses;
    return { job_id, linkable: expenses, count: expenses.length };
  }
  const { json } = await callRoute(ctx, "POST", `/api/v1/jobs/${job_id}/link-expenses`, { expense_ids });
  return { job_id, ...(json as { data: object }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "link_expenses_to_job",
  title: "Link expenses to job",
  description:
    "Put material expenses (receipts) on a job so its cost and profit are right. Without expense_ids it lists the unlinked material expenses that fit the job. Refused for an expense already on another job or customer, or already billed. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/jobs/:id/linkable-expenses", "POST /api/v1/jobs/:id/link-expenses"],
  run,
};

export default tool;
