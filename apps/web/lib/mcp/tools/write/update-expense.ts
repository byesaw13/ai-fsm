import { z } from "zod";
import { EXPENSE_COMMERCIAL_TAGS } from "@ai-fsm/domain";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { EXPENSE_GET, expenseCategory, expenseDate, expenseId, readExpense } from "./expense-common";

const inputShape = {
  expense_id: expenseId,
  vendor_name: z.string().min(1).max(200).optional(),
  category: expenseCategory.optional(),
  amount_cents: z.number().int().positive().optional().describe("Total in cents"),
  expense_date: expenseDate.optional(),
  job_id: z.string().uuid().nullable().optional().describe("Job it was bought for; null detaches it"),
  client_id: z.string().uuid().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  commercial_tag: z.enum(EXPENSE_COMMERCIAL_TAGS).nullable().optional(),
  vehicle_id: z.string().uuid().nullable().optional().describe("Fuel only"),
  gallons: z.number().positive().max(500).nullable().optional().describe("Fuel only"),
  odometer: z.number().int().positive().nullable().optional().describe("Fuel only"),
  billable: z.boolean().optional().describe("false = not billed to the customer; locked once the receipt is on an invoice"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { expense_id, ...body } = schema.parse(input);
  if (Object.values(body).every((v) => v === undefined)) throw new ToolUserError("Nothing to change");
  await callRoute(ctx, "PATCH", `/api/v1/expenses/${expense_id}`, body);
  return { expense: await readExpense(ctx, expense_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_expense",
  title: "Update expense",
  description:
    "Edit an expense's vendor, category, amount, date, job/customer, notes or billable flag through ai-fsm's expenses route (audit logged). Only the fields you pass change. Messages no one.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PATCH /api/v1/expenses/:id", EXPENSE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
