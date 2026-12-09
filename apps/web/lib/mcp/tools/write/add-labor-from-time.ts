import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { compactLine, compactTotals, invoiceId } from "./invoice-common";

const inputShape = { invoice_id: invoiceId };
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/labor-from-time`);
  const d = (json as { data: { line_item: Record<string, unknown>; tracked_minutes: number; billable_hours: number; totals: Record<string, unknown> } }).data;
  return {
    invoice_id,
    line_item: compactLine(d.line_item),
    tracked_minutes: d.tracked_minutes,
    billable_hours: d.billable_hours,
    totals: compactTotals(d.totals),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "add_labor_from_time",
  title: "Add labor to invoice from tracked time",
  description:
    "Set a draft job invoice's labor line from the job's tracked work time (rounded to quarter hours at the account's billing rate), through ai-fsm's labor-from-time route. Replaces the existing labor line if there is one.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/labor-from-time"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
