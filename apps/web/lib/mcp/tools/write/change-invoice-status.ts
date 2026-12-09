import { z } from "zod";
import { invoiceStatusSchema } from "@ai-fsm/domain";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, invoiceId, readInvoice } from "./invoice-common";
import { withReadOnlySession } from "../../read-session";

const inputShape = {
  invoice_id: invoiceId,
  status: invoiceStatusSchema.describe(
    "Target status. draft→sent|void; sent/partial/overdue→draft (reopen)|void|overdue…; paid and void are final",
  ),
};
const schema = z.object(inputShape);

/** Statuses the worker's payment-reminder automation duns. */
const DUNNED = new Set(["sent", "partial", "overdue"]);

/**
 * Would the invoice, in a dunned status, be picked up by the worker's
 * invoice_followup automation right away? Mirrors the WHERE clause of
 * findOverdueInvoices in services/worker/src/invoice-followup.ts (lines
 * ~123-152; the worker package can't be imported here): a due date before
 * today (Eastern calendar day), and no job, a deposit invoice, or a job that
 * is no longer open.
 */
async function followUpTarget(ctx: Session, id: string): Promise<{ client_name: string } | null> {
  return withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ client_name: string }>(
      `SELECT c.name AS client_name
         FROM invoices i
         JOIN clients c ON c.id = i.client_id
         LEFT JOIN jobs j ON j.id = i.job_id
        WHERE i.id = $1 AND i.account_id = $2
          AND i.due_date IS NOT NULL
          AND (i.due_date AT TIME ZONE 'America/New_York')::date
              < (now() AT TIME ZONE 'America/New_York')::date
          AND (
            i.job_id IS NULL
            OR i.invoice_kind = 'deposit'
            OR j.status NOT IN ('draft', 'quoted', 'scheduled', 'in_progress')
          )`,
      [id, ctx.accountId],
    );
    return rows[0] ?? null;
  });
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { invoice_id, status } = schema.parse(input);
  if (DUNNED.has(status)) {
    const target = await followUpTarget(ctx, invoice_id);
    if (target) {
      throw new ToolUserError(
        `Marking it ${status} would start automatic payment reminders to ${target.client_name}. Use send_invoice (needs the owner's approval) or change it in Dovetails.`,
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
    "Move an invoice to another status through ai-fsm's transition route (allowed moves enforced there, audit logged): reopen to draft for corrections, mark sent or overdue, or void (final). Sent, partial and overdue invoices past their due date get automatic payment reminders, so a move that would start reminders right away is refused: use send_invoice instead. Paid/partial normally come from record_payment.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/invoices/:id/transition", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
