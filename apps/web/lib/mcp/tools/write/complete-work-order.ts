import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";

const inputShape = { work_order_id: z.string().uuid() };
const schema = z.object(inputShape);

const ACTIVE_VISIT = ["dispatched", "traveling", "arrived", "in_progress", "waiting"];

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { work_order_id } = schema.parse(input);
  const wo = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ status: string; active: number }>(
      `SELECT w.status,
              (SELECT count(*) FROM visits v WHERE v.work_order_id = w.id AND v.status = ANY($3::text[]))::int AS active
         FROM work_orders w WHERE w.id = $1 AND w.account_id = $2`,
      [work_order_id, ctx.accountId, ACTIVE_VISIT],
    );
    return rows[0];
  });
  if (!wo) throw new ToolUserError("Work order not found");
  if (wo.status === "completed") return { work_order_id, status: "completed", already: true };
  if (wo.active > 0) throw new ToolUserError("A field day on this work order is still open; end that visit first");
  await callRoute(ctx, "PATCH", `/api/v1/work-orders/${work_order_id}`, { status: "completed" });
  return { work_order_id, status: "completed" };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "complete_work_order",
  title: "Complete work order",
  description:
    "Mark a work order completed. Refused while one of its visits is still open, or while a required checklist item or field day is unfinished (the refusal says which). Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/work-orders/:id"],
  run,
};

export default tool;
