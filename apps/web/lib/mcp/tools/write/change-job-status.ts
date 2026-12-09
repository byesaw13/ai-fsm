import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  job_id: z.string().uuid(),
  status: z
    .enum(["draft", "quoted", "scheduled", "in_progress", "completed"])
    .describe("New status. completed also drafts the final invoice for review. draft restores an archived job."),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { job_id, status } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/jobs/${job_id}/transition`, { status });
  const res = json as { data: Record<string, unknown>; final_invoice_id?: string; warning?: string };
  return {
    job_id,
    status: res.data.status,
    ...(res.final_invoice_id ? { final_invoice_id: res.final_invoice_id } : {}),
    ...(res.warning ? { warning: res.warning } : {}),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "change_job_status",
  title: "Change job status",
  description:
    "Move a job along: draft, quoted, scheduled, in progress, completed (which drafts the final invoice for review; nothing is sent). draft also restores an archived job. Illegal moves are refused with the allowed ones. To archive use archive_job. Audit logged.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/jobs/:id/transition"],
  run,
};

export default tool;
