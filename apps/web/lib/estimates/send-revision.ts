/**
 * What an estimate send will do and the revision built from it, read by the
 * send_estimate tool at filing and approval and by the /send route under its
 * row locks when an approved revision is passed (lib/approvals/revision.ts).
 * Channel choice is the invoice rule (sendChannels): email when the customer
 * has an address and SMTP is configured, a text with consent + text preference.
 */
import { ToolUserError } from "../mcp/tools/types";
import type { Querier } from "../approvals/revision";
import { sendChannels } from "../invoices/send-revision";
import { beforeSendChecklist, loadEstimateBaseline, sendBaselineGate } from "./baseline";
import type { PoolClient } from "pg";

export interface EstimateSendPlan {
  estimate_number: string | null;
  client_name: string;
  status: string;
  to: string;
  total: number;
  updated_at_iso: string;
}

export async function loadEstimateSendPlan(
  db: Querier,
  accountId: string,
  estimateId: string,
  /** NO KEY UPDATE: blocks edits but lets the send's communications_log insert (another connection) take its FK key-share lock. */
  lockRows = false,
): Promise<EstimateSendPlan> {
  const { rows } = await db.query(
    `SELECT e.estimate_number, e.status, e.total_cents, to_json(e.updated_at) #>> '{}' AS updated_at_iso,
            c.name AS client_name, c.email AS client_email, c.phone AS client_phone,
            c.sms_consent, c.preferred_contact
       FROM estimates e
       JOIN clients c ON c.id = e.client_id
      WHERE e.id = $1 AND e.account_id = $2${lockRows ? " FOR NO KEY UPDATE OF e, c" : ""}`,
    [estimateId, accountId],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new ToolUserError("Estimate not found");
  if (["approved", "declined", "expired"].includes(String(row.status))) {
    throw new ToolUserError(`Cannot send a ${row.status} estimate`);
  }
  const to = sendChannels(row);
  // The route's first-send gate (TASK-194), checked here so a send that would
  // be refused is never put to the owner for approval.
  // loadEstimateBaseline seeds missing pricing settings (a write), so an account
  // without them is left to the route's own gate at send time.
  const hasSettings =
    row.status === "draft" &&
    ((await db.query(`SELECT 1 FROM business_pricing_settings WHERE account_id = $1`, [accountId])).rows.length > 0);
  if (hasSettings) {
    const baseline = await loadEstimateBaseline(db as unknown as PoolClient, estimateId, accountId);
    if (baseline) {
      const gate = sendBaselineGate({
        optionQuote: baseline.optionQuote,
        input: baseline.input,
        result: baseline.result,
        acknowledged: baseline.costFloorAckAt != null,
      });
      if (gate.kind === "incomplete") {
        const items = beforeSendChecklist(gate.missing, baseline.lines);
        throw new ToolUserError(`Before you can send: ${items.map((i) => i.label).join("; ")}.`);
      }
      if (gate.kind === "ack_required") {
        const rate = (c: number) => `$${(c / 100).toFixed(2)}/h`;
        throw new ToolUserError(
          `This price pays ${rate(gate.effectiveRateCents)} after costs, below the ${rate(gate.costFloorCents)} cost floor. Raise the price, or the owner sends it from the estimate page after confirming.`,
        );
      }
    }
  }
  return {
    estimate_number: (row.estimate_number as string | null) ?? null,
    client_name: String(row.client_name),
    status: String(row.status),
    to,
    total: Number(row.total_cents),
    updated_at_iso: String(row.updated_at_iso),
  };
}

/** updated_at plus who it reaches and the total: a change to any is a different send. */
export function estimateSendRevision(p: EstimateSendPlan): string {
  return [p.updated_at_iso, p.to, p.total].join("|");
}
