import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  client_id: z.string().uuid().optional().describe("Existing customer; or give client_name for a new one"),
  client_name: z.string().trim().min(1).max(255).optional(),
  property_id: z.string().uuid().optional(),
  address: z.string().trim().min(1).max(500).optional().describe("New property address when there is no property_id"),
  job_title: z.string().trim().min(1).max(255),
  notes: z.string().trim().max(5000).optional(),
  scheduled_start: z.string().datetime({ offset: true }),
  scheduled_end: z.string().datetime({ offset: true }),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/quick-book", { ...args, assign_self: true });
  return (json as { data?: unknown }).data ?? json;
}

const tool: WriteToolModule = {
  kind: "write",
  name: "quick_book",
  title: "Quick book",
  description:
    "Book small work in one step: customer (existing or new by name), property (existing or new address), a job and a visit at the given time, assigned to the owner. Check search_clients and list_jobs first to avoid duplicates. The visit is held: nothing goes to the customer until the owner presses Confirm & notify customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/quick-book"],
  run,
};

export default tool;
