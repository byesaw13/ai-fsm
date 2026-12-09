import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE, money } from "../shared";
import { callRoute } from "./call-route";
import { invoiceId } from "./invoice-common";

const inputShape = {
  invoice_id: invoiceId,
  kind: z.enum(["balance", "custom"]).describe("balance = what is still owed; custom = amount_cents"),
  amount_cents: z.number().int().positive().optional().describe("custom only; at most the remaining balance"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/square-link`, body);
  const d = (json as { data: { payment_id: string; url: string; order_id: string; amount_cents: number } }).data;
  return { invoice_id, payment_id: d.payment_id, url: d.url, amount: money(d.amount_cents) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_square_payment_link",
  title: "Create Square payment link",
  description:
    "Create a Square checkout link for a sent invoice's balance or a custom amount, through ai-fsm's square-link route; it records a pending payment that Square marks paid when the customer pays. It messages no one: the owner shares the URL.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/square-link"],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
