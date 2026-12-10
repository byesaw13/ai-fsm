import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { coLineSchema } from "./create-change-order";

const inputShape = {
  change_order_id: z.string().uuid(),
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().max(5000).optional(),
  notes: z.string().trim().max(5000).optional(),
  tax_rate: z.number().min(0).max(100).optional(),
  line_items: z.array(coLineSchema).min(1).max(50).optional().describe("Replaces all lines"),
  status: z
    .enum(["sent", "approved", "declined"])
    .optional()
    .describe("sent: the owner gave it to the customer (this sends nothing). approved or declined: the customer's answer; approving a draft marks it sent first"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { change_order_id: id, status, ...edits } = schema.parse(input);
  const current = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ status: string }>(
      `SELECT status FROM change_orders WHERE id = $1 AND account_id = $2`,
      [id, ctx.accountId],
    );
    return rows[0]?.status;
  });
  if (!current) throw new ToolUserError("Change order not found");

  const hasEdits = Object.values(edits).some((v) => v !== undefined);
  if (!hasEdits && !status) return { change_order_id: id, status: current, changed: [] };
  if (hasEdits && current !== "draft") throw new ToolUserError(`Only a draft change order can be edited (this one is ${current})`);

  const path = `/api/v1/change-orders/${id}`;
  const changed: string[] = [];
  if (hasEdits) {
    await callRoute(ctx, "PATCH", path, {
      ...edits,
      ...(edits.line_items ? { line_items: edits.line_items.map((l, i) => ({ ...l, sort_order: i })) } : {}),
    });
    changed.push(...Object.keys(edits).filter((k) => edits[k as keyof typeof edits] !== undefined));
  }

  let now = current;
  if (status && status !== current) {
    if (status === "approved" && now === "draft") {
      await callRoute(ctx, "PATCH", path, { action: "send" });
      now = "sent";
    }
    const action = status === "sent" ? "send" : status === "approved" ? "approve" : "decline";
    const { json } = await callRoute(ctx, "PATCH", path, { action });
    now = (json as { status: string }).status;
    changed.push("status");
  }
  return { change_order_id: id, status: now, changed };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_change_order",
  title: "Update change order",
  description:
    "Edit a draft change order (title, description, notes, tax, lines) and/or record where it stands: sent (the owner gave it to the customer; this sends nothing), approved or declined (the customer's answer). Audit logged.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/change-orders/:id"],
  run,
};

export default tool;
