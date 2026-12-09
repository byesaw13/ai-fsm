import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  client_id: z.string().uuid().describe("The customer (from search_clients)"),
  property_id: z.string().uuid().optional().describe("Where the work is (from create_property or get_client_summary)"),
  title: z.string().trim().min(1).max(255).describe("Short job name, e.g. 'Insulate exposed pipes'"),
  description: z.string().trim().max(5000).optional(),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/jobs", args);
  const job = (json as { data: Record<string, unknown> }).data;
  return { job_id: job.id, job_number: job.job_number ?? null, title: job.title, status: job.status, property_id: job.property_id ?? null };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_job",
  title: "Create job",
  description:
    "Create a draft job for a customer, optionally at a property. Check list_jobs for that customer first so you do not make a duplicate. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/jobs"],
  run,
};

export default tool;
