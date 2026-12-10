import { z } from "zod";
import { LINE_OUTCOMES } from "../../../invoices/line-outcome";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  work_order_id: z.string().uuid(),
  task_id: z.string().uuid().describe("From get_work_order's tasks"),
  outcome: z.enum(LINE_OUTCOMES).nullable().describe("completed, changed, removed_credited, deferred or not_completed; null clears it"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { work_order_id, task_id, outcome } = schema.parse(input);
  await callRoute(ctx, "PATCH", `/api/v1/work-orders/${work_order_id}/task-outcome`, { task_id, completion_outcome: outcome });
  return { work_order_id, task_id, outcome };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "set_work_order_task_outcome",
  title: "Set task outcome",
  description:
    "Record how a work order checklist task ended: completed, changed, removed_credited, deferred or not_completed. Deferred and not-completed work is kept off the bill. Null clears it. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/work-orders/:id/task-outcome"],
  run,
};

export default tool;
