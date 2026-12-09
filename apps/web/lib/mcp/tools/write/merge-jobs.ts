import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { jobsRevision } from "../../../approvals/revision";

const inputShape = {
  keep_job_id: z.string().uuid().describe("The job to keep (usually the one with the estimate or invoice)"),
  duplicate_job_ids: z
    .array(z.string().uuid())
    .min(1)
    .max(10)
    .describe("Duplicate jobs of the same customer; their texts, visits, receipts, estimates and invoices move to the kept job"),
};
const schema = z.object(inputShape);

type JobRow = { id: string; title: string; status: string; client_id: string; client_name: string };
type Counts = { visits: number; texts: number; invoices: number; expenses: number; estimates: number };

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { keep_job_id, duplicate_job_ids } = schema.parse(input);
  const dupIds = [...new Set(duplicate_job_ids)];
  if (dupIds.includes(keep_job_id)) throw new ToolUserError("A job cannot be merged into itself");
  const { jobs, counts } = await withReadOnlySession(ctx, async (exec) => {
    const { rows: jobs } = await exec.query<JobRow>(
      `SELECT j.id, j.title, j.status, j.client_id, c.name AS client_name
         FROM jobs j JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
        WHERE j.account_id = $1 AND j.id = ANY($2::uuid[])`,
      [ctx.accountId, [keep_job_id, ...dupIds]],
    );
    const { rows } = await exec.query<Counts>(
      `SELECT (SELECT count(*) FROM visits WHERE job_id = ANY($2::uuid[]) AND account_id = $1)::int AS visits,
              (SELECT count(*) FROM communications_log WHERE job_id = ANY($2::uuid[]) AND account_id = $1)::int AS texts,
              (SELECT count(*) FROM invoices WHERE job_id = ANY($2::uuid[]) AND account_id = $1 AND status <> 'void')::int AS invoices,
              (SELECT count(*) FROM expenses WHERE job_id = ANY($2::uuid[]) AND account_id = $1)::int AS expenses,
              (SELECT count(*) FROM estimates WHERE job_id = ANY($2::uuid[]) AND account_id = $1)::int AS estimates`,
      [ctx.accountId, dupIds],
    );
    const { rows: finals } = await exec.query<{ invoice_number: string }>(
      `SELECT invoice_number FROM invoices
        WHERE account_id = $1 AND job_id = ANY($2::uuid[]) AND status <> 'void' AND invoice_kind IN ('final', 'standard')
        ORDER BY invoice_number`,
      [ctx.accountId, [keep_job_id, ...dupIds]],
    );
    if (finals.length > 1) {
      throw new ToolUserError(
        `These jobs have ${finals.length} open invoices (${finals.map((f) => f.invoice_number).join(", ")}); a job can have one. Void or delete the extra first.`,
      );
    }
    return { jobs, counts: rows[0] };
  });
  const keep = jobs.find((j) => j.id === keep_job_id);
  if (!keep) throw new ToolUserError("The job to keep was not found");
  const dups = dupIds.map((id) => jobs.find((j) => j.id === id));
  if (dups.some((d) => !d)) throw new ToolUserError("A duplicate job was not found");
  for (const d of dups as JobRow[]) {
    if (d.client_id !== keep.client_id) throw new ToolUserError(`"${d.title}" belongs to a different customer`);
    if (d.status === "cancelled") throw new ToolUserError(`"${d.title}" is already archived`);
    if (d.status === "completed" || d.status === "invoiced") {
      throw new ToolUserError(`"${d.title}" is ${d.status}; finished jobs are not merged`);
    }
  }
  const moving = (Object.entries(counts) as Array<[keyof Counts, number]>)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${n === 1 ? k.replace(/s$/, "") : k}`);
  return {
    title: `Merge ${dupIds.length} job${dupIds.length === 1 ? "" : "s"} into ${keep.title}`,
    body: `${keep.client_name}: ${(dups as JobRow[]).map((d) => d.title).join(", ")} → moves ${moving.join(", ") || "nothing"}; duplicates archived`,
    entity_type: "job",
    entity_id: keep_job_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { keep_job_id, duplicate_job_ids } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) =>
    jobsRevision(exec, ctx.accountId, [keep_job_id, ...duplicate_job_ids]),
  );
  if (revision === undefined) throw new ToolUserError("Job not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { keep_job_id, duplicate_job_ids } = schema.parse(input);
  const { json } = await callRoute(
    ctx,
    "POST",
    `/api/v1/jobs/${keep_job_id}/merge`,
    { duplicate_ids: duplicate_job_ids },
    { expectedRevision: ctx.approvedRevision },
  );
  return (json as { data: unknown }).data;
}

const tool: WriteToolModule = {
  kind: "write",
  name: "merge_jobs",
  title: "Merge duplicate jobs",
  description:
    "Merge duplicate jobs of one customer into the job to keep: texts, calls, visits, work orders, receipts, materials, estimates, invoices and payments move over, and the duplicates are archived (restorable). Refused across customers, for finished jobs, or when it would leave a job with two open invoices. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/jobs/:id/merge"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
