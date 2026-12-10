import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  estimate_id: z.string().uuid().optional().describe("Only this estimate's change orders"),
  job_id: z.string().uuid().optional().describe("Only change orders on this job's estimates"),
  status: z.array(z.enum(["draft", "sent", "approved", "declined"])).optional(),
  limit: z.number().int().min(1).max(200).default(50),
};
const schema = z.object(inputShape);

type Row = Record<string, unknown> & { id: string; subtotal_cents: number; tax_cents: number; total_cents: number };

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input ?? {});
  const { rows } = await exec.query<Row>(
    `SELECT co.id, co.title, co.description, co.notes, co.status, co.subtotal_cents, co.tax_cents, co.total_cents,
            co.estimate_id, e.estimate_number, e.job_id, c.name AS client_name,
            co.approved_at, co.declined_at, co.created_at, co.updated_at
       FROM change_orders co
       JOIN estimates e ON e.id = co.estimate_id AND e.account_id = co.account_id
       LEFT JOIN clients c ON c.id = e.client_id AND c.account_id = e.account_id
      WHERE co.account_id = $1
        AND ($2::uuid IS NULL OR co.estimate_id = $2)
        AND ($3::uuid IS NULL OR e.job_id = $3)
        AND ($4::text[] IS NULL OR co.status = ANY($4))
      ORDER BY co.created_at DESC
      LIMIT $5`,
    [ctx.accountId, a.estimate_id ?? null, a.job_id ?? null, a.status ?? null, a.limit],
  );
  const lines = rows.length
    ? (await exec.query<{ change_order_id: string; description: string; quantity: string; unit_price_cents: number; total_cents: number }>(
        `SELECT change_order_id, description, quantity, unit_price_cents, total_cents
           FROM change_order_line_items WHERE change_order_id = ANY($1::uuid[]) ORDER BY sort_order`,
        [rows.map((r) => r.id)],
      )).rows
    : [];
  return {
    count: rows.length,
    change_orders: rows.map(({ subtotal_cents, tax_cents, total_cents, ...r }) => ({
      ...r,
      subtotal: money(Number(subtotal_cents)),
      tax: money(Number(tax_cents)),
      total: money(Number(total_cents)),
      line_items: lines
        .filter((l) => l.change_order_id === r.id)
        .map(({ change_order_id: _co, ...l }) => ({ ...l, quantity: Number(l.quantity) })),
    })),
  };
}

const tool: ToolModule = {
  name: "list_change_orders",
  title: "Change orders",
  description:
    "List change orders (added or changed work on an approved estimate), newest first, by estimate, job or status (draft, sent, approved, declined), with their lines and totals.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
