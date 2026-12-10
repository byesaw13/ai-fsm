import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { workOrderRevision } from "../../../approvals/revision";

const inputShape = { work_order_id: z.string().uuid() };
const schema = z.object(inputShape);

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { work_order_id } = schema.parse(input);
  const wo = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ title: string; status: string; client_name: string | null; visits: number }>(
      `SELECT w.title, w.status, c.name AS client_name,
              (SELECT count(*) FROM visits v WHERE v.work_order_id = w.id)::int AS visits
         FROM work_orders w LEFT JOIN clients c ON c.id = w.client_id AND c.account_id = w.account_id
        WHERE w.id = $1 AND w.account_id = $2`,
      [work_order_id, ctx.accountId],
    );
    return rows[0];
  });
  if (!wo) throw new ToolUserError("Work order not found");
  if (wo.visits > 0) {
    throw new ToolUserError(`It has ${wo.visits} field day${wo.visits === 1 ? "" : "s"}; move or cancel those first, or cancel the work order with update_work_order`);
  }
  if (wo.status !== "draft" && wo.status !== "cancelled") {
    throw new ToolUserError(`Only draft or cancelled work orders can be deleted (this one is ${wo.status}); cancel it first with update_work_order`);
  }
  return {
    title: `Delete work order: ${wo.title}`,
    body: `${wo.client_name ?? "No customer"} · ${wo.status} · permanent`,
    entity_type: "work_order",
    entity_id: work_order_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { work_order_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => workOrderRevision(exec, ctx.accountId, work_order_id));
  if (revision === undefined) throw new ToolUserError("Work order not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { work_order_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/work-orders/${work_order_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { work_order_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_work_order",
  title: "Delete work order",
  description:
    "Permanently delete an unused work order: draft or cancelled, with no field days. To retire one that was used, cancel it with update_work_order instead. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["DELETE /api/v1/work-orders/:id"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
