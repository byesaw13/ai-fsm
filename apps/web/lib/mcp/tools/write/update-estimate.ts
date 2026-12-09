import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { UPDATED_AT_DESCRIPTION } from "./estimate-guard";

const inputShape = {
  estimate_id: z.string().uuid(),
  updated_at: z.string().min(1).describe(UPDATED_AT_DESCRIPTION),
  notes: z.string().trim().max(5000).optional().describe("Customer-facing notes (draft only)"),
  internal_notes: z.string().trim().max(5000).optional().describe("Office-only notes (any open estimate)"),
  expires_at: z.string().datetime({ offset: true }).optional().describe("Draft only"),
  property_id: z.string().uuid().optional().describe("Draft only"),
  job_id: z.string().uuid().optional().describe("Draft only"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "PATCH", `/api/v1/estimates/${estimate_id}`, body);
  return { estimate_id, ...(json as object) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_estimate",
  title: "Update estimate details",
  description:
    "Change an estimate's notes, office notes, expiry, property or job. A sent estimate only takes office notes; approved, declined and expired ones are locked. Prices and lines go through update_estimate_lines. Needs the updated_at you read. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/estimates/:id"],
  run,
};

export default tool;
