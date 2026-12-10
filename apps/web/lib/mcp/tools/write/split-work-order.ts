import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  work_order_id: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional().describe("Title for the new one; default '<title> (split)'"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { work_order_id, title } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/work-orders/${work_order_id}/split`, title ? { title } : {});
  const d = (json as { data: { id: string; title: string } }).data;
  return { from_work_order_id: work_order_id, work_order_id: d.id, title: d.title, status: "ready" };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "split_work_order",
  title: "Split work order",
  description:
    "Copy a job's work order (scope, notes, checklist, materials) into a new ready work order on the same job, e.g. to plan the second phase separately. Then trim each with update_work_order. Only for work orders linked to a job and past draft. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/work-orders/:id/split"],
  run,
};

export default tool;
