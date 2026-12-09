import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { estimateRevision } from "../../../approvals/revision";

const inputShape = { estimate_id: z.string().uuid() };
const schema = z.object(inputShape);

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { estimate_id } = schema.parse(input);
  const row = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ estimate_number: string | null; status: string; total_cents: number; client_name: string; paid: number }>(
      `SELECT e.estimate_number, e.status, e.total_cents, c.name AS client_name,
              (SELECT count(*) FROM invoices i
                WHERE i.estimate_id = e.id AND i.account_id = e.account_id
                  AND (i.paid_cents > 0 OR i.status IN ('paid', 'partial')))::int AS paid
         FROM estimates e JOIN clients c ON c.id = e.client_id AND c.account_id = e.account_id
        WHERE e.id = $1 AND e.account_id = $2`,
      [estimate_id, ctx.accountId],
    );
    return rows[0];
  });
  if (!row) throw new ToolUserError("Estimate not found");
  if (row.paid > 0) throw new ToolUserError("An invoice from this estimate has payments; void or reverse them first");
  return {
    title: `Delete estimate ${row.estimate_number ?? ""}`.trim(),
    body: `${row.client_name} · ${money(Number(row.total_cents)).formatted} · ${row.status} · permanent`,
    entity_type: "estimate",
    entity_id: estimate_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { estimate_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => estimateRevision(exec, ctx.accountId, estimate_id));
  if (revision === undefined) throw new ToolUserError("Estimate not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/estimates/${estimate_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { estimate_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_estimate",
  title: "Delete estimate",
  description:
    "Permanently delete a wrong or test estimate and its lines (owner only, audit logged). Refused when an invoice made from it has payments. A real estimate the customer never answered should be expired with change_estimate_status instead. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["DELETE /api/v1/estimates/:id"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
