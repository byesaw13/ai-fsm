import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  request_id: z.string().uuid(),
  preferred_date: z.string().date().optional().describe("Site visit day, YYYY-MM-DD"),
  preferred_time_slot: z.enum(["morning", "afternoon", "evening", "flexible"]).optional(),
  review_notes: z.string().trim().max(2000).optional(),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { request_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/booking-requests/${request_id}/convert`, body);
  return (json as { data?: unknown }).data ?? json;
}

const tool: WriteToolModule = {
  kind: "write",
  name: "convert_booking_request",
  title: "Book a site visit from a request",
  description:
    "Turn a request into a booked site visit on its job, on the preferred day and time slot. The visit is held: no confirmation or reminder goes to the customer until the owner presses Confirm & notify customer on the visit.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/booking-requests/:id/convert"],
  run,
};

export default tool;
