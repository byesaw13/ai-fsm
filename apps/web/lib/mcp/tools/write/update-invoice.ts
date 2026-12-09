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
  job_id: z.string().uuid().nullable().optional().describe("(draft only)"),
  property_id: z.string().uuid().nullable().optional().describe("(draft only)"),
  billing_context: z.enum(["standard", "realtor_sponsored"]).optional().describe("(draft only)"),
  sponsored_purpose: z.enum(SPONSORED_PURPOSES).nullable().optional().describe("(draft only)"),
  beneficiary_property_contact_id: z.string().uuid().nullable().optional().describe("(draft only)"),
  business_purpose: z.string().max(2000).nullable().optional().describe("(draft only)"),
  deposit_paid_at: z.string().datetime().nullable().optional().describe("When the deposit was paid (any open invoice)"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, ...body } = schema.parse(input);
  const fields = Object.keys(body).filter((k) => body[k as keyof typeof body] !== undefined);
  if (fields.length === 0) throw new ToolUserError("Nothing to change");
  // The route silently skips draft-only fields on a sent invoice: refuse instead.
  const current = await readInvoice(ctx, invoice_id);
  if (current.status !== "draft" && fields.some((f) => f !== "deposit_paid_at")) {
    throw new ToolUserError(
      `Invoice ${current.invoice_number} is ${current.status}: only deposit_paid_at can change (reopen it to draft with change_invoice_status to edit it)`,
    );
  }
  await callRoute(ctx, "PATCH", `/api/v1/invoices/${invoice_id}`, body);
  return { invoice: await readInvoice(ctx, invoice_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_invoice",
  title: "Update invoice",
  description:
    "Edit an invoice's details (notes, due date, work summary, customer/job/property, deposit paid date) through ai-fsm's invoice route (audit logged). Everything but deposit_paid_at is draft-only; paid and void invoices cannot change. Use manage_invoice_lines for lines.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: [INVOICE_GET, "PATCH /api/v1/invoices/:id"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
