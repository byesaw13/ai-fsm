import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { EXPENSE_GET, expenseCategory, expenseDate, readExpense } from "./expense-common";

const inputShape = {
  vendor_name: z.string().min(1).max(200).describe("Store or vendor, e.g. Home Depot"),
  category: expenseCategory,
  amount_cents: z.number().int().positive().describe("Total in cents (8412 = $84.12)"),
  expense_date: expenseDate,
  job_id: z.string().uuid().nullable().optional().describe("Job this was bought for"),
  client_id: z.string().uuid().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  vehicle_id: z.string().uuid().nullable().optional().describe("Fuel only: the vehicle filled"),
  gallons: z.number().positive().max(500).nullable().optional().describe("Fuel only"),
  odometer: z.number().int().positive().nullable().optional().describe("Fuel only"),
  external_ref: z.string().min(1).max(80).nullable().optional().describe("Outside reference (e.g. card transaction id) used to spot duplicates"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const body = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/expenses", body);
  const created = json as { id: string; merged: boolean };
  return { merged_into_existing: created.merged, expense: await readExpense(ctx, created.id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_expense",
  title: "Create expense",
  description:
    "Record a business expense (receipt) through ai-fsm's expenses route (audit logged). A fuel expense is also logged against a vehicle. If an expense for the same vendor, date and amount already exists, it is merged into that one (merged_into_existing). Messages no one; add receipt lines with set_expense_lines.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/expenses", EXPENSE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
