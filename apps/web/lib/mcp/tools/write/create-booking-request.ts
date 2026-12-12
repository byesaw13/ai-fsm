import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().max(50).optional(),
  email: z.string().trim().email().optional(),
  service_description: z.string().trim().max(2000).optional().describe("What they want done, in their words"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/booking-requests", args);
  const r = json as { id: string; clientId: string | null; propertyId: string | null; jobId: string | null };
  return { request_id: r.id, client_id: r.clientId, property_id: r.propertyId, job_id: r.jobId };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_booking_request",
  title: "Log a lead",
  description:
    "Log a new lead as a booking request (name, phone or email, what they want); it also files the customer, matching an existing customer by phone or email. No job yet: convert_booking_request (site visit) or an approved estimate makes it. Text consent starts off; nothing is sent. Use when someone asks for work by phone or in person.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/booking-requests"],
  run,
};

export default tool;
