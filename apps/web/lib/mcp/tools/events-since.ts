import { z } from "zod";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { READ_ONLY } from "./shared";

/**
 * One feed over three sources, oldest first by (occurred_at, id), where
 * occurred_at is when the row was written (the cursor key):
 *   - attention_events (customer opened/approved/declined, payments, requests, missed calls)
 *   - workflow_events (visit completed/scheduled/cancelled, sends, payments) — minus a
 *     row attention_events also recorded (same type and entity), so one estimate
 *     response or payment is one event
 *   - communications_log, both directions: inbound texts, calls and emails
 *     (text_in, call_in, email_in) and outbound texts, calls and emails a person
 *     made by hand (text_out, call_out, email_out: initiated_by set, not failed, and for
 *     email only mail from the Gmail sync, i.e. with a thread_ref;
 *     automated reminders and estimate sends are left out). Each carries `comm`.
 *     byPerson is outbound, initiated_by set and not is_automated (templated
 *     estimate/invoice/report/on-my-way texts are listed but never byPerson).
 *
 * The cursor key is the write time: created_at for attention and workflow
 * events (always insert time), logged_at for communications. A communication's
 * created_at is when it really happened and can be back-dated (calls and texts
 * read from the phone's logs, Gmail mail), so paging on it would skip a row
 * written after the cursor passed its time. Every event also reports `at`, the
 * real time it happened (created_at), which is what readers should show.
 *
 * Rows become visible only after SETTLE_SECONDS: the write time is the writer's
 * transaction start, so a slow transaction can commit a row older than one
 * already returned. The lag keeps the cursor from skipping it, so an event shows
 * up 10 seconds after it is written at the earliest.
 *
 * With no cursor the call starts at "now" (an empty page and a cursor), so a
 * new reader does not replay history; `from_start: true` replays everything
 * retained instead.
 */
const SETTLE_SECONDS = 10;
const WALKTHROUGH_TYPES = ["sales_walkthrough", "site_visit"];
const COVERED_BY_ATTENTION = ["estimate.approved", "estimate.declined", "invoice.paid"];

export type EventKind =
  | "text_in" | "text_out" | "email_in" | "email_out" | "call_in" | "call_out" | "visit_closed" | "walkthrough_closed" | "estimate_responded" | "other";

const NIL_UUID = "00000000-0000-0000-0000-000000000000";
/** Cursor before every event: what from_start returns when nothing is retained yet. */
const START_CURSOR_AT = "1970-01-01T00:00:00.000000Z";

const inputShape = {
  cursor: z.string().optional().describe("The cursor from the previous call. Omit it to start from now (empty page plus a cursor)."),
  from_start: z.boolean().optional().describe("With no cursor: replay every retained event from the oldest instead of starting from now"),
  limit: z.number().int().min(1).max(200).default(100).describe("Max events (1-200, default 100)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  /** Write time: the cursor key. */
  occurred_at: string;
  /** When it really happened. */
  at: string;
  source: "attention" | "workflow" | "communication";
  event_type: string;
  entity_type: string;
  entity_id: string;
  summary: string | null;
  visit_type: string | null;
  channel: string | null;
  direction?: string | null;
  outcome?: string | null;
  by_person?: boolean | null;
  counterpart_address?: string | null;
  thread_ref?: string | null;
  recipient_address?: string | null;
  client_id?: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeCursor(occurredAt: string, id: string): string {
  return Buffer.from(`${occurredAt}|${id}`, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): { occurredAt: string; id: string } {
  const [occurredAt, id, extra] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (extra !== undefined || !id || !UUID.test(id) || Number.isNaN(Date.parse(occurredAt ?? ""))) {
    throw new ToolUserError("Invalid cursor; pass back the cursor a previous events_since call returned");
  }
  return { occurredAt, id };
}

export function kindOf(row: Pick<Row, "source" | "event_type" | "visit_type" | "channel">): EventKind {
  if (row.source === "communication") {
    const out = row.event_type === "communication.outbound";
    if (row.channel === "sms") return out ? "text_out" : "text_in";
    if (row.channel === "phone") return out ? "call_out" : "call_in";
    if (row.channel === "email") return out ? "email_out" : "email_in";
    return "other";
  }
  if (row.event_type === "estimate.approved" || row.event_type === "estimate.declined") return "estimate_responded";
  if (row.source === "workflow" && row.event_type === "visit.completed") {
    return row.visit_type && WALKTHROUGH_TYPES.includes(row.visit_type) ? "walkthrough_closed" : "visit_closed";
  }
  return "other";
}

function summaryOf(row: Row): string {
  if (row.source === "communication") {
    const body = row.summary?.trim();
    const dir = row.event_type === "communication.outbound" ? "Outbound" : "Inbound";
    return body ? `${dir} ${row.channel}: ${body}` : `${dir} ${row.channel}`;
  }
  if (row.summary?.trim()) return row.summary.trim();
  const visit = row.visit_type ? ` (${row.visit_type})` : "";
  return `${row.event_type.replace(/[._]/g, " ")}${visit}`;
}

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { cursor, limit, from_start } = schema.parse(input);
  if (!cursor && !from_start) {
    const { rows } = await exec.query<{ now: string }>(
      `SELECT to_char((now() - make_interval(secs => $1)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now`,
      [SETTLE_SECONDS],
    );
    return { events: [], cursor: encodeCursor(rows[0].now, NIL_UUID) };
  }
  const after = cursor ? decodeCursor(cursor) : null;

  const { rows } = await exec.query<Row>(
    `WITH ev AS (
       SELECT a.id, a.created_at AS occurred_at, a.created_at AS at, 'attention' AS source, a.type AS event_type,
              a.entity_type, a.entity_id, COALESCE(NULLIF(a.summary, ''), a.title) AS summary,
              NULL::text AS visit_type, NULL::text AS channel,
              NULL::text AS direction, NULL::text AS outcome, NULL::boolean AS by_person,
              NULL::text AS counterpart_address, NULL::text AS thread_ref,
              NULL::text AS recipient_address, NULL::uuid AS client_id
         FROM attention_events a
        WHERE a.account_id = $1
       UNION ALL
       SELECT w.id, w.created_at, w.created_at, 'workflow', w.event_type, w.entity_type, w.entity_id, NULL,
              v.visit_type, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL::uuid
         FROM workflow_events w
         LEFT JOIN visits v
           ON w.entity_type = 'visit' AND v.id = w.entity_id AND v.account_id = w.account_id
        WHERE w.account_id = $1
          AND NOT (w.event_type = ANY($5::text[]) AND EXISTS (
                SELECT 1 FROM attention_events a2
                 WHERE a2.account_id = w.account_id AND a2.type = w.event_type
                   AND a2.entity_id = w.entity_id))
       UNION ALL
       SELECT c.id, c.logged_at, c.created_at, 'communication', 'communication.' || c.direction,
              CASE WHEN c.client_id IS NOT NULL THEN 'client'
                   WHEN c.booking_request_id IS NOT NULL THEN 'booking_request'
                   WHEN c.visit_id IS NOT NULL THEN 'visit'
                   WHEN c.job_id IS NOT NULL THEN 'job'
                   ELSE 'communication' END,
              COALESCE(c.client_id, c.booking_request_id, c.visit_id, c.job_id, c.id),
              c.body_preview, NULL, c.channel,
              c.direction, c.outcome,
              (c.direction = 'outbound' AND c.initiated_by IS NOT NULL AND NOT c.is_automated),
              c.counterpart_address, c.thread_ref, c.recipient_address, c.client_id
         FROM communications_log c
        WHERE c.account_id = $1
          AND (c.direction = 'inbound'
               OR (c.direction = 'outbound' AND c.channel IN ('sms', 'phone', 'email')
                   AND c.initiated_by IS NOT NULL AND c.outcome <> 'failed'
                   AND (c.channel <> 'email' OR c.thread_ref IS NOT NULL)))
     )
     SELECT id::text, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
            to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
            source, event_type, entity_type, entity_id::text, summary, visit_type, channel,
            direction, outcome, by_person, counterpart_address, thread_ref, recipient_address, client_id::text
       FROM ev
      WHERE occurred_at < now() - make_interval(secs => $6)
        AND ($2::timestamptz IS NULL OR (occurred_at, id) > ($2::timestamptz, $3::uuid))
      ORDER BY ev.occurred_at, ev.id
      LIMIT $4`,
    [ctx.accountId, after?.occurredAt ?? null, after?.id ?? null, limit, COVERED_BY_ATTENTION, SETTLE_SECONDS],
  );

  const events = rows.map((r) => ({
    id: r.id,
    kind: kindOf(r),
    occurredAt: r.occurred_at,
    at: r.at,
    entity: { type: r.entity_type, id: r.entity_id },
    summary: summaryOf(r),
    ...(r.source === "communication" && {
      comm: {
        channel: r.channel as "sms" | "phone" | "email",
        direction: r.direction as "inbound" | "outbound",
        outcome: r.outcome ?? "",
        byPerson: r.by_person === true,
        counterpart: r.counterpart_address ?? null,
        threadRef: r.thread_ref ?? null,
        recipient: r.recipient_address ?? null,
        clientId: r.client_id ?? null,
      },
    }),
  }));
  const last = rows[rows.length - 1];
  return {
    events,
    cursor: last ? encodeCursor(last.occurred_at, last.id) : (cursor ?? encodeCursor(START_CURSOR_AT, NIL_UUID)),
  };
}

const tool: ToolModule = {
  name: "events_since",
  title: "Events since cursor",
  description:
    "New activity, oldest first by when it was recorded: texts, calls and emails in (text_in, call_in, email_in; each with a comm block: channel, direction, outcome, byPerson, counterpart, threadRef, recipient, clientId), texts and calls a person sent by hand, and emails Nick sent from Gmail (text_out, call_out, email_out; automated sends and templated estimate or invoice emails are not included), visits and walkthroughs closed, estimates approved or declined, and other account events. Each event has occurredAt (when it was recorded; the paging key) and at (when it really happened; use this for display and ordering a conversation: a call or email can be recorded hours after it happened). byPerson is false for templated sends. Pass back the returned cursor to get only newer events.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
