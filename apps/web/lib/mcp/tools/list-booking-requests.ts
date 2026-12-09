import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { callRoute } from "./write/call-route";
import { bookingRequestStatusSchema } from "@ai-fsm/domain";

const inputShape = {
  status: bookingRequestStatusSchema.optional().describe("Only this status; new requests are pending"),
  limit: z.number().int().min(1).max(200).default(50),
};
const schema = z.object(inputShape);

// Reads GET /api/v1/booking-requests over loopback, so `exec` is unused.
export async function run(_exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { status, limit } = schema.parse(input ?? {});
  const q = new URLSearchParams({ limit: String(limit), ...(status ? { status } : {}) });
  const { json } = await callRoute(ctx, "GET", `/api/v1/booking-requests?${q}`);
  const rows = (json as { data: unknown[] }).data;
  return { count: rows.length, requests: rows };
}

const tool: ToolModule = {
  name: "list_booking_requests",
  title: "Booking requests",
  description:
    "List requests for work (website form, quick leads), newest first, optionally by status (pending, needs_info, reviewed, assessment_booked, estimated, converted, duplicate, lost, cancelled), with contact, service wanted, preferred date, address and any linked customer, job or visit.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/booking-requests"],
  run,
};

export default tool;
