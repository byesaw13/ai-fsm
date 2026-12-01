import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withDbSession } from "../../../db";
import { appendAuditLog } from "../../../db/audit";
import { sendPushToUsers } from "../../../push/send";
import { ToolUserError, type PushToolModule, type Session } from "../types";

/** Only the DovetailsOS service client may nudge; connector apps cannot. */
export const NOTIFY_CLIENT = "dovetails-os";
const MAX_PER_10_MIN = 3;
const MAX_PER_DAY = 24;

const inputShape = {
  title: z.string().trim().min(1).max(60).describe("Notification title, up to 60 characters"),
  body: z.string().trim().min(1).max(180).describe("Notification text, up to 180 characters"),
  message_id: z.string().uuid().describe("The DovetailsOS message the nudge is about; a tap opens it through /os"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<{ sent: number }> {
  if (ctx.client !== NOTIFY_CLIENT) {
    throw new ToolUserError("notify_owner is only available to the DovetailsOS service");
  }
  const args = schema.parse(input);

  // Backstop against a loop bug or a leaked token: per-account caps.
  // Owner role only (sendPushToOwners would include admins). Same transaction
  // writes the audit row; the row holds the title only, no body or customer data.
  const ownerIds = await withDbSession(ctx, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = $1 AND role = 'owner'`,
      [ctx.accountId],
    );
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`owner_push:${ctx.accountId}`]);
    const { rows: counts } = await client.query<{ day: number; recent: number }>(
      `SELECT count(*)::int AS day,
              count(*) FILTER (WHERE created_at > now() - interval '10 minutes')::int AS recent
         FROM audit_log
        WHERE account_id = $1 AND entity_type = 'owner_push' AND created_at > now() - interval '24 hours'`,
      [ctx.accountId],
    );
    if (counts[0].recent >= MAX_PER_10_MIN) throw new ToolUserError("notify_owner limit reached: 3 per 10 minutes");
    if (counts[0].day >= MAX_PER_DAY) throw new ToolUserError("notify_owner limit reached: 24 per day");
    await appendAuditLog(client, {
      account_id: ctx.accountId,
      entity_type: "owner_push",
      entity_id: randomUUID(),
      action: "insert",
      actor_id: ctx.userId,
      trace_id: ctx.traceId,
      client: ctx.client,
      new_value: { title: args.title, owners: rows.length },
    });
    return rows.map((r) => r.id);
  });

  const sent = await sendPushToUsers(ctx.accountId, ownerIds, { title: args.title, body: args.body, url: `/os?m=${args.message_id}` });
  return { sent };
}

const tool: PushToolModule = {
  kind: "push",
  clients: [NOTIFY_CLIENT],
  name: "notify_owner",
  title: "Notify the owner",
  description:
    "Send a short push notification to the account's owner users only (never a customer, never admins or techs). Title up to 60 characters, body up to 180. Takes message_id, the DovetailsOS message to open on tap. At most 3 per 10 minutes and 24 per day. Returns how many devices received it. DovetailsOS only.",
  inputShape,
  annotations: { destructiveHint: false, idempotentHint: false },
  run,
};

export default tool;
