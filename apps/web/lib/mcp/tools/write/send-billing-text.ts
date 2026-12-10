import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { appUrl } from "../../../email/mailer";
import { withReadOnlySession } from "../../read-session";
import { amountDueCents } from "../../../invoices/payments";
import { money, withStop } from "../../../sms/messages";
import { assertFits, loadRecipient, readTextRevision, sendText, textSummaryBody } from "./text-common";

const inputShape = {
  invoice_id: z.string().uuid(),
  message: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe("Your own words, e.g. a friendly nudge; the invoice number, amount due and pay link are added. Default a short reminder"),
};
const schema = z.object(inputShape);
type Input = z.infer<typeof schema>;

type Invoice = { client_id: string; invoice_number: string; status: string; total_cents: number; paid_cents: number; deposit_cents: number; share_token: string };

export async function compose(ctx: Session, a: Input) {
  const inv = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Invoice>(
      `SELECT client_id, invoice_number, status, total_cents, paid_cents, deposit_cents, share_token::text
         FROM invoices WHERE id = $1 AND account_id = $2`,
      [a.invoice_id, ctx.accountId],
    );
    return rows[0];
  });
  if (!inv) throw new ToolUserError("Invoice not found");
  if (inv.status === "draft") throw new ToolUserError("This invoice hasn't been sent yet; use send_invoice first");
  if (inv.status === "void") throw new ToolUserError("This invoice is void");
  const due = amountDueCents(inv.total_cents, Number(inv.paid_cents ?? 0), inv.deposit_cents);
  if (due <= 0) throw new ToolUserError("Nothing is due on this invoice");
  const r = await loadRecipient(ctx, inv.client_id);
  const facts = `Invoice ${inv.invoice_number}: ${money(due)} due. View and pay: ${appUrl()}/portal/invoices/${inv.share_token}`;
  const text = assertFits(withStop(a.message ? `${a.message} ${facts}` : `Dovetails: a friendly reminder. ${facts}`));
  return { inv, r, text, due };
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const a = schema.parse(input);
  const { inv, r, text } = await compose(ctx, a);
  return { title: `Billing text: invoice ${inv.invoice_number}`, body: textSummaryBody(r, text), entity_type: "invoice", entity_id: a.invoice_id };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const a = schema.parse(input);
  const { inv } = await compose(ctx, a);
  return readTextRevision(ctx, inv.client_id, a.invoice_id);
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const { inv, r, text, due } = await compose(ctx, a);
  const sent = await sendText(ctx, inv.client_id, { message: text, invoice_id: a.invoice_id });
  return { sent: true, to: r.name, phone: sent.phone, invoice_number: inv.invoice_number, amount_due: money(due), text, communication_id: sent.communication_id };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "send_billing_text",
  title: "Text a customer about an invoice",
  description:
    "Text a customer about a sent, unpaid invoice: the invoice number, amount due and pay link, after an optional message of your own. Refused if they haven't agreed to texts or replied STOP, and if the invoice is paid by the time it would go out. The owner's push shows the whole text. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/clients/:id/sms"],
  risk: "customer_send",
  summarize,
  readRevision,
  run,
};

export default tool;
