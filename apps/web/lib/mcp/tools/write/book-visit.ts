import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  job_id: z.string().uuid().describe("Job UUID the visit belongs to"),
  scheduled_start: z.string().describe("ISO 8601 start, e.g. 2026-12-03T14:00:00Z"),
  scheduled_end: z.string().describe("ISO 8601 end"),
  visit_type: z
    .enum(["standard", "punch_list", "site_visit", "membership_health_check", "realtor_baseline", "sales_walkthrough"])
    .optional()
    .describe("Defaults to standard (a work day); sales_walkthrough for an estimate walkthrough"),
  assigned_user_id: z.string().uuid().optional(),
  work_order_id: z.string().uuid().optional().describe("Needed for work days when the job has several work orders"),
  booking_request_id: z.string().uuid().optional(),
  tech_notes: z.string().optional(),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { job_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/jobs/${job_id}/visits`, body);
  const visit = (json as { data: Record<string, unknown> }).data;
  return {
    visit_id: visit.id,
    job_id,
    visit_type: visit.visit_type,
    status: visit.status,
    scheduled_start: visit.scheduled_start,
    scheduled_end: visit.scheduled_end,
    customer_notices_held: visit.customer_notices_held,
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "book_visit",
  title: "Book a visit",
  description:
    "Schedule a visit on a job (a work day, or a sales_walkthrough) through ai-fsm's visit route, which checks overlaps and job state and writes the audit log. The visit is held: no confirmation, reminder or other message goes to the customer until the owner presses Confirm & notify customer on the visit in ai-fsm.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/jobs/:id/visits"],
  run,
};

export default tool;
