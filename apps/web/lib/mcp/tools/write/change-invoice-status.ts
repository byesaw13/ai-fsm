import { z } from "zod";
import { invoiceStatusSchema } from "@ai-fsm/domain";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";

const inputShape = {
  invoice_id: invoiceId,
  status: invoiceStatusSchema.describe(
    "Target status. draft→sent|void; sent/partial/overdue→draft (reopen)|void|overdue…; paid and void are final",
  ),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, status } = schema.parse(input);
  await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/transition`, { status });
  return { invoice: await readInvoice(ctx, invoice_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "change_invoice_status",
  title: "Change invoice status",
  description:
    "Move an invoice to another status through ai-fsm's transition route (allowed moves enforced there, audit logged): mark sent without messaging anyone, reopen to draft for corrections, mark overdue, or void. Void is final. Paid/partial normally come from record_payment; to email or text the invoice use send_invoice.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/transition", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
