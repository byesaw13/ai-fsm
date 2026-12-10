import { queryOne } from "@/lib/db";
import { MARKETING_ASK } from "./consent";

/**
 * True when the latest text we sent this client, within the last 14 days,
 * asked the marketing question: only then does a bare YES mean "yes to
 * marketing" (otherwise it confirms an appointment or re-subscribes).
 */
export async function marketingAskPending(accountId: string, clientId: string): Promise<boolean> {
  const last = await queryOne<{ body_preview: string | null }>(
    `SELECT body_preview FROM communications_log
      WHERE account_id = $1 AND client_id = $2 AND channel = 'sms' AND direction = 'outbound'
        AND outcome IN ('sent', 'delivered') AND created_at > now() - interval '14 days'
      ORDER BY created_at DESC LIMIT 1`,
    [accountId, clientId],
  );
  return Boolean(last?.body_preview?.includes(MARKETING_ASK));
}
