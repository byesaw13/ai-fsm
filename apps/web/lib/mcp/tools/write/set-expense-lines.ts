import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE, money } from "../shared";
import { callRoute } from "./call-route";
import { expenseId } from "./expense-common";

const inputShape = {
  expense_id: expenseId,
  line_items: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        quantity: z.number().positive().default(1),
        unit_cost_cents: z.number().int().nonnegative().describe("Cost of one unit in cents"),
        sku: z.string().max(100).nullable().optional(),
        billable: z.boolean().default(true).describe("false = not billed to the customer"),
      }),
    )
    .max(100)
    .describe("The complete list of receipt lines (may be empty to clear them)"),
  tax_cents: z.number().int().nonnegative().nullable().optional().describe("Receipt tax in cents; omit to keep the current value"),
  adjustments: z
    .array(z.object({ kind: z.enum(["return", "discount", "coupon"]), name: z.string().max(200), amount_cents: z.number().int() }))
    .max(50)
    .optional()
    .describe("Returns, discounts or coupons (cents, taken as reductions); omit to keep the current ones"),
};
const schema = z.object(inputShape);

type SavedLine = { id?: string; name: string; quantity: number | string; unit_cost_cents: number; sku: string | null; billable: boolean };

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { expense_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "PUT", `/api/v1/expenses/${expense_id}/line-items`, { ...body, origin: "edit" });
  const data = (json as { data: { revision: number; line_items: SavedLine[]; reconciliation: unknown } }).data;
  return {
    expense_id,
    revision: data.revision,
    line_items: data.line_items.map((l) => ({
      name: l.name,
      quantity: Number(l.quantity),
      unit_cost: money(l.unit_cost_cents),
      sku: l.sku,
      billable: l.billable,
    })),
    reconciliation: data.reconciliation,
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "set_expense_lines",
  title: "Set expense receipt lines",
  description:
    "REPLACE all of an expense's receipt line items with the list given (a new revision is saved; lines you leave out are removed). Refused once the receipt is on an invoice. Through ai-fsm's expense line-items route (audit logged); messages no one.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PUT /api/v1/expenses/:id/line-items"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
