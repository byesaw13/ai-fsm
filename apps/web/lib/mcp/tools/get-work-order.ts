import { z } from "zod";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = { work_order_id: z.string().uuid() };
const schema = z.object(inputShape);

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { work_order_id } = schema.parse(input);
  const wo = (await exec.query<Record<string, unknown> & { total_cents: number }>(
    `SELECT w.id, w.title, w.status, w.scope, w.site_notes, w.safety_notes, w.notes, w.rooms,
            w.total_cents, w.client_id, c.name AS client_name, w.job_id, j.title AS job_title,
            w.property_id, p.address, w.source_estimate_id, w.assigned_user_id,
            w.completed_at, w.created_at, w.updated_at
       FROM work_orders w
       LEFT JOIN clients c ON c.id = w.client_id AND c.account_id = w.account_id
       LEFT JOIN jobs j ON j.id = w.job_id AND j.account_id = w.account_id
       LEFT JOIN properties p ON p.id = w.property_id AND p.account_id = w.account_id
      WHERE w.id = $1 AND w.account_id = $2`,
    [work_order_id, ctx.accountId],
  )).rows[0];
  if (!wo) throw new ToolUserError("Work order not found");
  const [tasks, materials, visits] = await Promise.all([
    exec.query(
      `SELECT id, label, required, completed, completed_at, status, completion_outcome, note, parent_task_id
         FROM work_order_tasks WHERE work_order_id = $1 AND account_id = $2 ORDER BY sort_order, created_at`,
      [work_order_id, ctx.accountId],
    ),
    exec.query(
      `SELECT description, quantity, unit_price_cents, total_cents FROM work_order_materials
        WHERE work_order_id = $1 ORDER BY sort_order`,
      [work_order_id],
    ),
    exec.query(
      `SELECT id, status, visit_type, scheduled_start, scheduled_end FROM visits
        WHERE work_order_id = $1 AND account_id = $2 ORDER BY scheduled_start`,
      [work_order_id, ctx.accountId],
    ),
  ]);
  const { total_cents, ...rest } = wo;
  return {
    work_order: { ...rest, materials_total: money(Number(total_cents)) },
    tasks: tasks.rows,
    materials: materials.rows,
    visits: visits.rows,
  };
}

const tool: ToolModule = {
  name: "get_work_order",
  title: "Work order",
  description:
    "One work order in full: scope, site and safety notes, rooms, checklist tasks (with ids for set_work_order_task_outcome), materials and its field days.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
