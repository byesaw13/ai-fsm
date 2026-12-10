import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";
import { SPONSORED_PURPOSES } from "../../../invoices/sponsored";

const inputShape = {
  invoice_id: invoiceId,
  notes: z.string().nullable().optional().describe("Customer-facing notes (draft only)"),
  due_date: z.string().datetime().nullable().optional().describe("ISO date-time (draft only)"),
  work_summary: z.string().max(8000).nullable().optional().describe("Room-by-room work summary (draft only)"),
  show_itemized_receipts: z.boolean().optional().describe("Show itemized receipts on the invoice (draft only)"),
  apply_material_handling: z.boolean().optional().describe("Add/refresh the material handling fee line (draft only)"),
  client_id: z.string().uuid().optional().describe("Change the paying customer (draft only)"),
  job_id: z.string().uuid().nullable().optional().describe("The customer's job it belongs to; can be fixed on a sent or paid invoice too (totals untouched)"),
  property_id: z.string().uuid().nullable().optional().describe("Can be fixed on a sent or paid invoice too"),
  billing_context: z.enum(["standard", "realtor_sponsored"]).optional().describe("(draft only)"),
  sponsored_purpose: z.enum(SPONSORED_PURPOSES).nullable().optional().describe("(draft only)"),
  beneficiary_property_contact_id: z.string().uuid().nullable().optional().describe("(draft only)"),
  business_purpose: z.string().max(2000).nullable().optional().describe("(draft only)"),
  deposit_paid_at: z.string().datetime().nullable().optional().describe("When the deposit was paid (any open invoice)"),
};
const schema = z.object(inputShape);

/** Fields a sent, partial, overdue or paid invoice still accepts: links (not money) and the deposit date. */
const LINK_FIELDS = ["job_id", "property_id"];

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, ...body } = schema.parse(input);
  const fields = Object.keys(body).filter((k) => body[k as keyof typeof body] !== undefined);
  if (fields.length === 0) throw new ToolUserError("Nothing to change");
  const current = await readInvoice(ctx, invoice_id);
  if (current.status === "draft") {
    await callRoute(ctx, "PATCH", `/api/v1/invoices/${invoice_id}`, body);
    return { invoice: await readInvoice(ctx, invoice_id) };
  }
  if (current.status === "void") throw new ToolUserError(`Invoice ${current.invoice_number} is void and can't change`);
  // The route silently skips draft-only fields on a sent invoice: refuse instead.
  const blocked = fields.filter((f) => f !== "deposit_paid_at" && !LINK_FIELDS.includes(f));
  if (blocked.length) {
    throw new ToolUserError(
      `Invoice ${current.invoice_number} is ${current.status}: only its job, property and deposit_paid_at can change (reopen it to draft with change_invoice_status to edit ${blocked.join(", ")})`,
    );
  }
  const linkFields = fields.filter((f) => LINK_FIELDS.includes(f));
  // Two routes, two transactions: never half-apply a combined change.
  if (body.deposit_paid_at !== undefined && linkFields.length) {
    throw new ToolUserError("Change the deposit date and the job/property in two separate calls");
  }
  if (body.deposit_paid_at !== undefined) {
    if (current.status === "paid") throw new ToolUserError(`Invoice ${current.invoice_number} is paid: its deposit date can't change`);
    await callRoute(ctx, "PATCH", `/api/v1/invoices/${invoice_id}`, { deposit_paid_at: body.deposit_paid_at });
  }
  const links = Object.fromEntries(LINK_FIELDS.filter((f) => body[f as keyof typeof body] !== undefined).map((f) => [f, body[f as keyof typeof body]]));
  // Moving a sent or paid invoice to its right job or property: the
  // document-links route changes only those links (audit logged), never money.
  if (Object.keys(links).length) await callRoute(ctx, "PATCH", `/api/v1/invoices/${invoice_id}/document-links`, links);
  return { invoice: await readInvoice(ctx, invoice_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_invoice",
  title: "Update invoice",
  description:
    "Edit an invoice's details (notes, due date, work summary, customer/job/property, deposit paid date) (audit logged). On a draft anything can change. A sent or paid invoice can still be moved to the customer's right job or property (money untouched) and an open one's deposit_paid_at set; everything else needs reopening to draft. Void invoices cannot change. Use manage_invoice_lines for lines.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: [INVOICE_GET, "PATCH /api/v1/invoices/:id", "PATCH /api/v1/invoices/:id/document-links"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
