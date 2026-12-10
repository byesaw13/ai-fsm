import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { jobsRevision } from "../../../approvals/revision";

const inputShape = { job_id: z.string().uuid() };
const schema = z.object(inputShape);

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { job_id } = schema.parse(input);
  const job = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ title: string; status: string; client_name: string; visits: number; estimates: number; invoices: number; work_orders: number; expenses: number; texts: number }>(
      `SELECT j.title, j.status, c.name AS client_name,
              (SELECT count(*) FROM visits v WHERE v.job_id = j.id AND v.account_id = j.account_id)::int AS visits,
              (SELECT count(*) FROM estimates e WHERE e.job_id = j.id AND e.account_id = j.account_id)::int AS estimates,
              (SELECT count(*) FROM invoices i WHERE i.job_id = j.id AND i.account_id = j.account_id)::int AS invoices,
              (SELECT count(*) FROM work_orders w WHERE w.job_id = j.id AND w.account_id = j.account_id)::int AS work_orders,
              (SELECT count(*) FROM expenses x WHERE x.job_id = j.id AND x.account_id = j.account_id)::int AS expenses,
              (SELECT count(*) FROM communications_log m WHERE m.job_id = j.id AND m.account_id = j.account_id)::int AS texts
         FROM jobs j JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
        WHERE j.id = $1 AND j.account_id = $2`,
      [job_id, ctx.accountId],
    );
    return rows[0];
  });
  if (!job) throw new ToolUserError("Job not found");
  if (job.status !== "draft") {
    throw new ToolUserError(`Only draft jobs can be deleted (this one is ${job.status}); use archive_job or merge_jobs instead`);
  }
  const has = [
    job.visits && `${job.visits} visit(s)`,
    job.estimates && `${job.estimates} estimate(s)`,
    job.invoices && `${job.invoices} invoice(s)`,
    job.work_orders && `${job.work_orders} work order(s)`,
    job.expenses && `${job.expenses} expense(s)`,
  ].filter(Boolean);
  if (has.length) throw new ToolUserError(`It still has ${has.join(", ")}; use archive_job or merge_jobs instead`);
  return {
    title: `Delete job: ${job.title}`,
    body: `${job.client_name} · draft · permanent${job.texts ? ` · ${job.texts} message(s) stay on the customer` : ""}`,
    entity_type: "job",
    entity_id: job_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { job_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => jobsRevision(exec, ctx.accountId, [job_id]));
  if (revision === undefined) throw new ToolUserError("Job not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { job_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/jobs/${job_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { job_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_job",
  title: "Delete job",
  description:
    "Permanently delete an empty draft job (no visits, estimates, invoices, work orders or expenses), e.g. one made by mistake. Its messages stay on the customer. For anything else use archive_job (can be restored) or merge_jobs. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["DELETE /api/v1/jobs/:id"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
