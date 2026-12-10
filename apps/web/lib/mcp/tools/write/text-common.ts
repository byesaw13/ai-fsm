import { ToolUserError, type Session } from "../types";
import { withReadOnlySession } from "../../read-session";
import { textRevision } from "../../../sms/send-revision";
import { isSmsGatewayConfigured } from "../../../sms/gateway";
import { formatPhoneDisplay, normalizePhone } from "../../../phone";
import { callRoute } from "./call-route";

/**
 * Chat texts to a customer (TASK-273): reply_to_customer and send_billing_text.
 * Both go through POST /api/v1/clients/:id/sms after the owner's tap, and the
 * approval push shows the whole text, so it is capped to fit.
 */
export const TEXT_MAX = 480;

export type TextRecipient = {
  id: string;
  name: string;
  phone: string;
  marketing_consent: boolean;
};

/** The customer, if they can be texted now; otherwise a refusal Claude can act on. */
export async function loadRecipient(ctx: Session, clientId: string): Promise<TextRecipient> {
  const row = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ id: string; name: string; phone: string | null; sms_consent: boolean; sms_consent_source: string | null; marketing_consent: boolean }>(
      `SELECT id, name, phone, sms_consent, sms_consent_source, marketing_consent FROM clients WHERE id = $1 AND account_id = $2`,
      [clientId, ctx.accountId],
    );
    return rows[0];
  });
  if (!row) throw new ToolUserError("Customer not found");
  if (!row.sms_consent) {
    throw new ToolUserError(
      row.sms_consent_source === "sms_stop" || row.sms_consent_source === "portal_opt_out"
        ? `${row.name} opted out of texts (STOP); call or email instead`
        : `${row.name} hasn't agreed to texts; call or email instead`,
    );
  }
  const phone = normalizePhone(row.phone ?? "");
  if (!phone) throw new ToolUserError(`${row.name} has no valid mobile number on file`);
  if (!isSmsGatewayConfigured()) throw new ToolUserError("Texting isn't set up on the server");
  return { id: row.id, name: row.name, phone, marketing_consent: row.marketing_consent };
}

export function assertFits(text: string): string {
  if (text.length > TEXT_MAX) {
    throw new ToolUserError(`That text is ${text.length} characters; keep it under ${TEXT_MAX} so the owner sees all of it before approving`);
  }
  return text;
}

/** "To Pat Lee (603) 555-0199: <the whole text>" — the approval body and push. */
export function textSummaryBody(r: TextRecipient, text: string): string {
  return `To ${r.name} ${formatPhoneDisplay(r.phone)}: ${text}`;
}

export function readTextRevision(ctx: Session, clientId: string, invoiceId: string | null): Promise<string | null> {
  return withReadOnlySession(ctx, async (exec) => {
    const revision = await textRevision(exec, ctx.accountId, clientId, invoiceId);
    if (revision === undefined) throw new ToolUserError(invoiceId ? "Invoice not found for this customer" : "Customer not found");
    return revision;
  });
}

/** Sends through the texting route, which re-checks the approved revision first. */
export async function sendText(
  ctx: Session,
  clientId: string,
  body: { message: string; job_id?: string; invoice_id?: string },
): Promise<{ communication_id: string | null; job_id: string | null; phone: string }> {
  const { json } = await callRoute(ctx, "POST", `/api/v1/clients/${clientId}/sms`, body, { expectedRevision: ctx.approvedRevision });
  return (json as { data: { communication_id: string | null; job_id: string | null; phone: string } }).data;
}
