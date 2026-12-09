import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { callRoute } from "./write/call-route";

const inputShape = { estimate_id: z.string().uuid() };
const schema = z.object(inputShape);

// Reads GET /api/v1/estimates/:id over loopback, so `exec` is unused.
export async function run(_exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "GET", `/api/v1/estimates/${estimate_id}`);
  return { estimate: (json as { data: unknown }).data };
}

const tool: ToolModule = {
  name: "get_estimate",
  title: "Estimate",
  description:
    "One estimate in full: customer, property, job, status, options and line items, totals, deposit, travel, notes and updated_at (pass it back to edit).",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/estimates/:id"],
  run,
};

export default tool;
