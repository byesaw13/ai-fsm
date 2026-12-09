import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { jobsRevision } from "../../../approvals/revision";
import { archiveBlocker, jobForArchive } from "../../../jobs/archive";

const inputShape = {
  job_id: z.string().uuid().describe("The job to archive (from list_jobs)"),
  reason: z.string().trim().min(1).max(500).describe("Why, e.g. 'duplicate of the pipe insulation job'"),
};
const schema = z.object(inputShape);

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { job_id, reason } = schema.parse(input);
  const job = await withReadOnlySession(ctx, async (exec) => {
    const j = await jobForArchive(exec, ctx.accountId, job_id);
    if (!j) throw new ToolUserError("Job not found");
    const blocked = await archiveBlocker(exec, ctx.accountId, j);
    if (blocked) throw new ToolUserError(blocked);
    return j;
  });
  return {
    title: `Archive job: ${job.title}`,
    body: `${job.client_name} · ${job.status} · can be restored · ${reason}`,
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
  const { job_id, reason } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/jobs/${job_id}/archive`, { reason }, {
    expectedRevision: ctx.approvedRevision,
  });
  const job = (json as { data: Record<string, unknown> }).data;
  return { job_id, title: job.title, status: job.status, archived: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "archive_job",
  title: "Archive job",
  description:
    "Archive a job that should not be worked (a duplicate, a dead lead): it becomes cancelled and drops out of active lists, and can be restored to draft. Refused while it has a booked visit or a paid invoice. For a duplicate with texts or visits worth keeping, use merge_jobs instead. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/jobs/:id/archive"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
