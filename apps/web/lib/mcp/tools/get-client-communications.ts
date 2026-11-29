import { z } from "zod";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { READ_ONLY } from "./shared";

const inputShape = {
  client_id: z.string().uuid().describe("Customer UUID (from search_clients)"),
  limit: z.number().int().min(1).max(200).default(50).describe("Max entries (1-200, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  channel: string;
  direction: string;
  outcome: string;
  body_preview: string | null;
  job_id: string | null;
  visit_id: string | null;
  duration_seconds: number | null;
  created_at: string;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { client_id, limit } = schema.parse(input);
  const acct = ctx.accountId;
  const { rows: found } = await exec.query<{ id: string }>(
    `SELECT id FROM clients WHERE id = $1 AND account_id = $2`,
    [client_id, acct],
  );
  if (!found[0]) throw new ToolUserError(`No customer found with id ${client_id}`);

  const { rows } = await exec.query<Row>(
    `SELECT id, channel, direction, outcome, body_preview, job_id, visit_id,
            duration_seconds, created_at
       FROM communications_log
      WHERE client_id = $1 AND account_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    [client_id, acct, limit],
  );
  return { count: rows.length, communications: rows };
}

const tool: ToolModule = {
  name: "get_client_communications",
  title: "Customer communications",
  description:
    "A customer's communications log (calls, texts, emails): channel, direction, outcome and a body preview, newest first.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
