import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { compactLine, compactTotals, invoiceId } from "./invoice-common";

const inputShape = {
  invoice_id: invoiceId,
  expense_ids: z.array(z.string().uuid()).min(1).max(20).describe("Material expense UUIDs (1-20) not yet on any invoice"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, expense_ids } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/link-expenses`, { expense_ids });
  const d = (json as { data: { linked: string[]; line_items: Record<string, unknown>[]; totals: Record<string, unknown> } }).data;
  return { invoice_id, linked: d.linked, line_items: d.line_items.map(compactLine), totals: compactTotals(d.totals) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "link_expenses_to_invoice",
  title: "Link receipts to a job invoice",
  description:
    "Attach material expenses (receipts) to the draft invoice's job and bill them as material lines, through ai-fsm's link-expenses route. Refused for non-material expenses, another job's or customer's, or ones already billed.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/link-expenses"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
