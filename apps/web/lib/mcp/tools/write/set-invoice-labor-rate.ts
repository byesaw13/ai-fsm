import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { compactLine, compactTotals, invoiceId } from "./invoice-common";

const inputShape = {
  invoice_id: invoiceId,
  mode: z.enum(["hourly", "price_book", "flat"]).describe("hourly = tracked time × billing rate; price_book = one price-book task; flat = one flat fee"),
  price_book_id: z.string().uuid().optional().describe("price_book mode: the service (from search_price_book)"),
  price_cents: z.number().int().nonnegative().optional().describe("price_book mode: override the task's price"),
  flat_cents: z.number().int().nonnegative().optional().describe("flat mode: the fee"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/labor-rate`, body);
  const d = (json as { data: { line_item: Record<string, unknown>; totals: Record<string, unknown>; mode: string } }).data;
  return { invoice_id, mode: d.mode, line_item: compactLine(d.line_item), totals: compactTotals(d.totals) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "set_invoice_labor_rate",
  title: "Set how labor is billed",
  description:
    "Set the draft job invoice's labor line by mode (hourly from tracked time, a price-book task, or a flat fee), through ai-fsm's labor-rate route. Replaces the existing labor line.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/labor-rate"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
