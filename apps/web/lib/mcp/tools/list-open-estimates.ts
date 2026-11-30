import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  client_id: z.string().uuid().optional().describe("Limit to a single customer"),
  limit: z.number().int().min(1).max(100).default(50).describe("Max results (1-100, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  status: string;
  total_cents: number;
  created_at: string;
  sent_at: string | null;
  expires_at: string | null;
  client_name: string;
  tax_cents?: number;
  updated_at?: string | Date;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { client_id, limit } = schema.parse(input);
  const { rows } = await exec.query<Row>(
    `SELECT e.id, e.status, e.total_cents, e.created_at, e.sent_at, e.expires_at,
            e.tax_cents, e.updated_at, c.name AS client_name
       FROM estimates e
       JOIN clients c ON c.id = e.client_id
      WHERE e.account_id = $1
        AND e.status IN ('draft', 'sent')
        AND ($2::uuid IS NULL OR e.client_id = $2)
      ORDER BY e.created_at DESC
      LIMIT $3`,
    [ctx.accountId, client_id ?? null, limit],
  );

  let totalValue = 0;
  const estimates = rows.map((r) => {
    totalValue += r.total_cents;
    return {
      id: r.id,
      status: r.status,
      client_name: r.client_name,
      total: money(r.total_cents),
      created_at: r.created_at,
      sent_at: r.sent_at,
      expires_at: r.expires_at,
      tax: money(r.tax_cents),
      // Pass back as updated_at to update_estimate_lines / set_owner_adjustment.
      updated_at: r.updated_at instanceof Date ? r.updated_at.toISOString() : (r.updated_at ?? null),
    };
  });

  return { count: estimates.length, total_value: money(totalValue), estimates };
}

const tool: ToolModule = {
  name: "list_open_estimates",
  title: "Open estimates",
  description:
    "List estimates not yet decided (status draft or sent), newest first. Optionally filter by customer. Includes the combined pipeline value, and each estimate's updated_at (the version the estimate write tools need).",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
