import { z } from "zod";
import { invoiceStatusSchema } from "@ai-fsm/domain";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";

const inputShape = {
  invoice_id: invoiceId,
  status: invoiceStatusSchema.describe(
    "Target status. draft→void; sent/partial/overdue→draft (reopen)|void|overdue…; paid and void are final. A draft leaves draft only through send_invoice.",
  ),
};
const schema = z.object(inputShape);

/**
 * Statuses the worker's invoice_followup automation duns (once the due date
 * passes, which can happen later: a future date, or one filled when the job
 * completes). Only an approved send_invoice may take a draft into them.
 */
const DUNNED = new Set(["sent", "partial", "overdue"]);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, status } = schema.parse(input);
  if (DUNNED.has(status)) {
    const current = await readInvoice(ctx, invoice_id);
    if (current.status === "draft") {
      throw new ToolUserError(
        `Moving a draft to ${status} can start automatic payment reminders to ${current.client_name}. Use send_invoice (needs the owner's approval) or change it in Dovetails.`,
      );
    }
  }
  await callRoute(ctx, "POST", `/api/v1/invoices/${invoice_id}/transition`, { status });
  return { invoice: await readInvoice(ctx, invoice_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "change_invoice_status",
  title: "Change invoice status",
  description:
    "Move an invoice to another status through ai-fsm's transition route (allowed moves enforced there, audit logged): reopen a sent invoice to draft for corrections, move between sent, partial and overdue, or void (final). A draft is never moved to sent, partial or overdue here, because that can start automatic payment reminders: use send_invoice. Paid/partial normally come from record_payment.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/transition", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
