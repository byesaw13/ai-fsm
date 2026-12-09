import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { callRoute } from "./write/call-route";

const inputShape = { request_id: z.string().uuid() };
const schema = z.object(inputShape);

// Reads GET /api/v1/booking-requests/:id over loopback, so `exec` is unused.
export async function run(_exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { request_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "GET", `/api/v1/booking-requests/${request_id}`);
  return { request: (json as { data: unknown }).data };
}

const tool: ToolModule = {
  name: "get_booking_request",
  title: "Booking request",
  description: "One request for work in full: contact, consent, service wanted, address, access notes, preferred date, review notes and its job and visit.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/booking-requests/:id"],
  run,
};

export default tool;
