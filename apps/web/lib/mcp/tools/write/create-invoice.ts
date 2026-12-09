import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, readInvoice } from "./invoice-common";
import { SPONSORED_PURPOSES } from "../../../invoices/sponsored";

const inputShape = {
  client_id: z.string().uuid().describe("Customer who pays (from search_clients)"),
  job_id: z.string().uuid().nullable().optional().describe("Job this bills; a job has one open invoice (edit that one instead)"),
  property_id: z.string().uuid().nullable().optional(),
  due_date: z.string().datetime().nullable().optional().describe("ISO date-time; omit for the usual due-on-completion terms"),
  notes: z.string().nullable().optional().describe("Customer-facing notes"),
  billing_context: z.enum(["standard", "realtor_sponsored"]).optional(),
  sponsored_purpose: z.enum(SPONSORED_PURPOSES).nullable().optional(),
  beneficiary_property_contact_id: z.string().uuid().nullable().optional(),
  business_purpose: z.string().max(2000).nullable().optional(),
  tax_rate: z.number().min(0).max(100).optional().describe("Percent, e.g. 6.25"),
  line_items: z
    .array(
      z.object({
        description: z.string().min(1),
        quantity: z.number().positive(),
        unit_price_cents: z.number().int().nonnegative(),
        sort_order: z.number().int().optional(),
      }),
    )
    .min(1)
    .describe("At least one line"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const body = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/invoices", body);
  return { invoice: await readInvoice(ctx, (json as { id: string }).id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_invoice",
  title: "Create invoice",
  description:
    "Create a draft invoice for a customer with its lines, through ai-fsm's invoices route (totals computed there, audit logged). It stays a draft: nothing goes to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
