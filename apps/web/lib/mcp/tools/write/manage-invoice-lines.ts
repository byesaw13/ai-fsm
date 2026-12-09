import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { compactLine, compactTotals, INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";
import { INVOICE_LINE_ITEM_TYPES } from "../../../invoices/line-items";

const inputShape = {
  invoice_id: invoiceId,
  action: z.enum(["add", "update", "remove"]),
  line_item_id: z.string().uuid().optional().describe("Required for update and remove (ids are in the invoice's line_items)"),
  description: z.string().min(1).max(500).optional().describe("Required for add"),
  quantity: z.number().positive().max(999999.99).optional().describe("Required for add"),
  unit_price_cents: z
    .number().int().min(-100_000_000).max(100_000_000).optional()
    .describe("Required for add; only an adjustment line may be negative (a discount)"),
  line_item_type: z.enum(INVOICE_LINE_ITEM_TYPES).optional().describe("Default labor on add"),
  store_section: z.string().max(80).nullable().optional().describe("Update only"),
};
const schema = z.object(inputShape);

type Row = Record<string, unknown>;

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, action, line_item_id, ...fields } = schema.parse(input);
  const base = `/api/v1/invoices/${invoice_id}/line-items`;
  if (action === "add") {
    const { description, quantity, unit_price_cents, line_item_type } = fields;
    if (description === undefined || quantity === undefined || unit_price_cents === undefined) {
      throw new ToolUserError("add needs description, quantity and unit_price_cents");
    }
    const { json } = await callRoute(ctx, "POST", base, { description, quantity, unit_price_cents, line_item_type });
    const d = (json as { data: { line_item: Row; totals: Row } }).data;
    return { invoice_id, line_item: compactLine(d.line_item), totals: compactTotals(d.totals) };
  }
  if (!line_item_id) throw new ToolUserError(`${action} needs line_item_id`);
  if (action === "remove") {
    const { json } = await callRoute(ctx, "DELETE", `${base}/${line_item_id}`);
    const d = (json as { data: { totals: Row } }).data;
    return { invoice_id, line_item_id, removed: true, totals: compactTotals(d.totals) };
  }
  // The route replaces the whole line: fill what the caller left out from the current line.
  const current = (await readInvoice(ctx, invoice_id)).line_items.find((l) => l.id === line_item_id);
  if (!current) throw new ToolUserError("Line item not found");
  const { json } = await callRoute(ctx, "PATCH", `${base}/${line_item_id}`, {
    description: fields.description ?? current.description,
    quantity: fields.quantity ?? current.quantity,
    unit_price_cents: fields.unit_price_cents ?? current.unit_price.cents,
    line_item_type: fields.line_item_type ?? current.line_item_type,
    ...(fields.store_section !== undefined ? { store_section: fields.store_section } : {}),
  });
  const d = (json as { data: { line_item: Row; totals: Row } }).data;
  return { invoice_id, line_item: compactLine(d.line_item), totals: compactTotals(d.totals) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "manage_invoice_lines",
  title: "Add, change or remove an invoice line",
  description:
    "Add, update or remove one line on a draft invoice through ai-fsm's line-item routes; totals are recalculated and the change is audit logged. Update keeps any field you leave out. Remove deletes the line and is not reversible (add it again to undo). Sent invoices cannot be edited: reopen to draft first.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: [
    "POST /api/v1/invoices/:id/line-items",
    "PATCH /api/v1/invoices/:id/line-items/:lineItemId",
    "DELETE /api/v1/invoices/:id/line-items/:lineItemId",
    INVOICE_GET,
  ],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
