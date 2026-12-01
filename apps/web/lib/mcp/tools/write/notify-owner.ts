import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withDbSession } from "../../../db";
import { appendAuditLog } from "../../../db/audit";
import { sendPushToUsers } from "../../../push/send";
import { ToolUserError, type PushToolModule, type Session } from "../types";

/** Only the DovetailsOS service client may nudge; connector apps cannot. */
export const NOTIFY_CLIENT = "dovetails-os";

const inputShape = {
  title: z.string().trim().min(1).max(60).describe("Notification title, up to 60 characters"),
  body: z.string().trim().min(1).max(180).describe("Notification text, up to 180 characters"),
  url: z
    .string()
    .max(500)
    .refine((u) => u.startsWith("/") || /^https:\/\/\S+$/.test(u), "url must be an https URL or a path starting with /")
    .describe("Where a tap opens: an https URL or a path starting with /"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<{ sent: number }> {
  if (ctx.client !== NOTIFY_CLIENT) {
    throw new ToolUserError("notify_owner is only available to the DovetailsOS service");
  }
  const args = schema.parse(input);

  // Owner role only (sendPushToOwners would include admins). Same transaction
  // writes the audit row; the row holds the title only, no body or customer data.
  const ownerIds = await withDbSession(ctx, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = $1 AND role = 'owner'`,
      [ctx.accountId],
    );
    await appendAuditLog(client, {
      account_id: ctx.accountId,
      entity_type: "owner_push",
      entity_id: randomUUID(),
      action: "insert",
      actor_id: ctx.userId,
      trace_id: ctx.traceId,
      client: ctx.client,
      new_value: { title: args.title, recipients: rows.length },
    });
    return rows.map((r) => r.id);
  });

  const sent = await sendPushToUsers(ctx.accountId, ownerIds, { title: args.title, body: args.body, url: args.url });
  return { sent };
}

const tool: PushToolModule = {
  kind: "push",
  name: "notify_owner",
  title: "Notify the owner",
  description:
    "Send a short push notification to the account's owner users only (never a customer, never admins or techs). Title up to 60 characters, body up to 180. Returns how many devices received it. DovetailsOS only.",
  inputShape,
  annotations: { destructiveHint: false, idempotentHint: false },
  run,
};

export default tool;
