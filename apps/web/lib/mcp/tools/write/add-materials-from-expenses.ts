import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { compactLine, compactTotals, invoiceId } from "./invoice-common";

const inputShape = { invoice_id: invoiceId };
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/materials-from-expenses`);
  const d = (json as { data: { line_items: Record<string, unknown>[]; totals: Record<string, unknown> } }).data;
  return { invoice_id, line_items: d.line_items.map(compactLine), totals: compactTotals(d.totals) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "add_materials_from_expenses",
  title: "Add job materials to invoice from expenses",
  description:
    "Add the job's not-yet-billed material receipts (and the handling fee) to its draft invoice, through ai-fsm's materials-from-expenses route. Receipts already on an invoice are skipped.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/materials-from-expenses"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
