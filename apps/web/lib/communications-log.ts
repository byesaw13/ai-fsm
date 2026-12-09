import { query } from "@/lib/db";
import { parsePhoneEventId } from "@/lib/phone-app/event-key";

export interface LogCommunicationOpts {
  accountId: string;
  channel: "sms" | "email" | "phone";
  direction: "outbound" | "inbound";
  outcome:
    | "sent"
    | "delivered"
    | "failed"
    | "no_answer"
    | "left_voicemail"
    | "replied"
    | "received"
    | "answered"
    | "missed";
  clientId?: string | null;
  bookingRequestId?: string | null;
  jobId?: string | null;
  visitId?: string | null;
  bodyPreview?: string | null;
  initiatedBy?: string | null;
  externalId?: string | null;
  /** Calls: how long the call lasted. */
  durationSeconds?: number | null;
  /** When it happened, if not now (calls and texts read from the phone's logs). */
  occurredAt?: Date | null;
  /** Who it was with: sms/phone the 10-digit phoneDigits() form, email the lowercased address. */
  counterpartAddress?: string | null;
  /** Email: the Gmail threadId. */
  threadRef?: string | null;
  /** Email: the alias the message was sent to. */
  recipientAddress?: string | null;
  /**
   * A templated or system send (estimate, invoice, report, on-my-way,
   * auto-reply). Never counts as the owner answering, even with initiatedBy set.
   */
  isAutomated?: boolean;
}

/**
 * Logs a communication. created_at is when it happened (occurredAt, else now);
 * logged_at is left to its default, the write time, which events_since pages on.
 * Returns the new row id, or null if it was skipped as a
 * duplicate (same account_id + external_id). The dedup only applies when
 * external_id is set; see migration 100. Callers use the id both to detect
 * duplicates and to back-fill linkage (e.g. job_id) afterwards.
 */
export async function logCommunication(opts: LogCommunicationOpts): Promise<string | null> {
  if (await phoneEventLogged(opts.accountId, opts.externalId, opts.counterpartAddress)) return null;
  const rows = await query<{ id: string }>(
    `INSERT INTO communications_log
       (account_id, channel, direction, outcome, client_id, booking_request_id,
        job_id, visit_id, body_preview, initiated_by, external_id,
        duration_seconds, created_at, counterpart_address, thread_ref, recipient_address,
        is_automated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,COALESCE($13, now()),$14,$15,$16,$17)
     ON CONFLICT (account_id, external_id) WHERE external_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      opts.accountId,
      opts.channel,
      opts.direction,
      opts.outcome,
      opts.clientId ?? null,
      opts.bookingRequestId ?? null,
      opts.jobId ?? null,
      opts.visitId ?? null,
      opts.bodyPreview ?? null,
      opts.initiatedBy ?? null,
      opts.externalId ?? null,
      opts.durationSeconds ?? null,
      opts.occurredAt ?? null,
      opts.counterpartAddress ?? null,
      opts.threadRef ?? null,
      opts.recipientAddress ?? null,
      opts.isAutomated ?? false,
    ]
  );
  return rows[0]?.id ?? null;
}

/**
 * Whether a Dovetails Phone text or call is already logged under another
 * device id: same kind, same direction prefix, same phone-side time, same
 * counterpart. A reinstalled or moved phone app re-sends its backfill window
 * with a new device id, which the external_id unique index cannot catch.
 * False for ids that are not phone event ids.
 */
export async function phoneEventLogged(
  accountId: string,
  externalId: string | null | undefined,
  counterpart: string | null | undefined,
): Promise<boolean> {
  const key = parsePhoneEventId(externalId);
  if (!key) return false;
  const rows = await query<{ found: number }>(
    `SELECT 1 AS found FROM communications_log
      WHERE account_id = $1
        AND external_id LIKE $2 AND external_id LIKE $3
        AND counterpart_address IS NOT DISTINCT FROM $4
      LIMIT 1`,
    [accountId, `${key.prefix}:%`, `%:${key.kind}:%:${key.timeMs}`, counterpart ?? null],
  );
  return rows.length > 0;
}

/**
 * Whether this counterpart (10-digit phone or lowercased email) sent us
 * anything, on any channel, within the last `days` days (ever, if omitted).
 * Lets a reply to someone who is not a client yet be logged while personal
 * contacts, who never wrote to the business, stay out.
 */
export async function hasRecentInbound(
  accountId: string,
  counterpart: string,
  days?: number,
): Promise<boolean> {
  const rows = await query<{ found: number }>(
    `SELECT 1 AS found FROM communications_log
      WHERE account_id = $1 AND counterpart_address = $2 AND direction = 'inbound'
        AND ($3::int IS NULL OR created_at > now() - make_interval(days => $3::int))
      LIMIT 1`,
    [accountId, counterpart, days ?? null],
  );
  return rows.length > 0;
}
