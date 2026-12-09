import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  request_id: z.string().uuid(),
  status: z.enum(["pending", "needs_info", "reviewed", "duplicate", "lost", "cancelled"]).optional(),
  routing_path: z
    .enum(["site_visit", "remote_estimate", "book_work", "pending"])
    .optional()
    .describe("Next step: a site visit, an estimate from photos, book the work directly"),
  closed_reason: z.enum(["estimate_declined", "customer_declined", "stale", "other", "spam"]).optional(),
  review_notes: z.string().trim().max(2000).optional(),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { request_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "PATCH", `/api/v1/booking-requests/${request_id}`, body);
  return { request: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_booking_request",
  title: "Update booking request",
  description:
    "Review a request for work: set its status (needs_info, reviewed, duplicate, lost, cancelled), next step, closing reason or review notes. To book it use convert_booking_request. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/booking-requests/:id"],
  run,
};

export default tool;
