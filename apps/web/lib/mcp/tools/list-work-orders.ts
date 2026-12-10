import { z } from "zod";
import { WORK_ORDER_UI_STATUSES } from "@ai-fsm/domain";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  job_id: z.string().uuid().optional().describe("Only this job's work orders"),
  client_id: z.string().uuid().optional().describe("Only this customer's work orders"),
  status: z.array(z.enum(WORK_ORDER_UI_STATUSES)).optional().describe("Only these statuses"),
  include_closed: z.boolean().default(false).describe("Include completed and cancelled; default false"),
  limit: z.number().int().min(1).max(200).default(50),
};
const schema = z.object(inputShape);

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input ?? {});
  const statuses = a.status ?? (a.include_closed ? null : WORK_ORDER_UI_STATUSES.filter((s) => s !== "completed" && s !== "cancelled"));
  const { rows } = await exec.query<Record<string, unknown> & { total_cents: number }>(
    `SELECT w.id, w.title, w.status, w.total_cents, w.client_id, c.name AS client_name,
            w.job_id, j.title AS job_title, p.address, w.completed_at, w.created_at, w.updated_at,
            (SELECT count(*) FROM visits v WHERE v.work_order_id = w.id)::int AS visits,
            (SELECT min(v.scheduled_start) FROM visits v
              WHERE v.work_order_id = w.id AND v.status NOT IN ('completed', 'cancelled')
                AND v.scheduled_start >= now()) AS next_visit,
            (SELECT count(*) FROM work_order_tasks t WHERE t.work_order_id = w.id AND t.account_id = w.account_id)::int AS tasks,
            (SELECT count(*) FROM work_order_tasks t
              WHERE t.work_order_id = w.id AND t.account_id = w.account_id AND NOT t.completed)::int AS open_tasks
       FROM work_orders w
       LEFT JOIN clients c ON c.id = w.client_id AND c.account_id = w.account_id
       LEFT JOIN jobs j ON j.id = w.job_id AND j.account_id = w.account_id
       LEFT JOIN properties p ON p.id = w.property_id AND p.account_id = w.account_id
      WHERE w.account_id = $1
        AND ($2::uuid IS NULL OR w.job_id = $2)
        AND ($3::uuid IS NULL OR w.client_id = $3)
        AND ($4::text[] IS NULL OR w.status = ANY($4))
      ORDER BY w.created_at DESC
      LIMIT $5`,
    [ctx.accountId, a.job_id ?? null, a.client_id ?? null, statuses, a.limit],
  );
  return {
    count: rows.length,
    work_orders: rows.map(({ total_cents, ...r }) => ({ ...r, materials_total: money(Number(total_cents)) })),
  };
}

const tool: ToolModule = {
  name: "list_work_orders",
  title: "Work orders",
  description:
    "List work orders (the field plan for a job: scope, checklist, materials), newest first, by job, customer or status. Open ones by default (draft, ready, scheduled, dispatched, waiting). Each has its field days, next visit and open checklist tasks.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
