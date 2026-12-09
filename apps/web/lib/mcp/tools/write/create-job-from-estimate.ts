import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  estimate_id: z.string().uuid().describe("An approved estimate"),
  link_existing_job_id: z.string().uuid().optional().describe("Attach the estimate to this job instead of making one"),
  force_new_project: z
    .boolean()
    .default(false)
    .describe("Make a new job even though the customer has recent finished work (refused otherwise)"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/estimates/${estimate_id}/create-job`, body);
  return (json as { data?: unknown }).data ?? json;
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_job_from_estimate",
  title: "Job from estimate",
  description:
    "Make the job for an approved estimate (customer, property, title and scope filled in), or link it to an existing job. If the estimate already has a job, that job is returned. Check list_jobs first so a duplicate is not made. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/estimates/:id/create-job"],
  run,
};

export default tool;
