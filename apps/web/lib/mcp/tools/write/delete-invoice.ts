import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { invoiceForSummary, invoiceId } from "./invoice-common";
import { ownerHardDeleteInvoiceBlockReason } from "../../../invoices/delete-policy";
import { withReadOnlySession } from "../../read-session";
import { invoiceRevision } from "../../../approvals/revision";

const inputShape = { invoice_id: invoiceId };
const schema = z.object(inputShape);

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { invoice_id } = schema.parse(input);
  const row = await invoiceForSummary(ctx, invoice_id);
  const blocked = ownerHardDeleteInvoiceBlockReason({ status: String(row.status), paid_cents: Number(row.paid_cents) });
  if (blocked) throw new ToolUserError(blocked);
  return {
    title: `Delete invoice ${row.invoice_number}`,
    body: `${row.client_name} · ${money(Number(row.total_cents)).formatted} · status ${row.status} · permanent`,
    entity_type: "invoice",
    entity_id: invoice_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { invoice_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => invoiceRevision(exec, ctx.accountId, invoice_id));
  if (revision === undefined) throw new ToolUserError("Invoice not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/invoices/${invoice_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { invoice_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_invoice",
  title: "Delete invoice",
  description:
    "Permanently delete an invoice and its lines through ai-fsm's invoice route (owner only, audit logged). Only for wrong or test invoices with no payments; otherwise void it with change_invoice_status. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["DELETE /api/v1/invoices/:id"],
  hiddenFrom: ["dovetails-os"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
