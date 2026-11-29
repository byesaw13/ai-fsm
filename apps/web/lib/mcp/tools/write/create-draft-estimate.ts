import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callInternalApi } from "../../internal-api";
import { clientOf } from "./client-name";
import { lineItemInput } from "./line-item";

const inputShape = {
  client_id: z.string().describe("Customer UUID (from search_clients)"),
  property_id: z.string().nullable().optional().describe("Property UUID"),
  job_id: z.string().nullable().optional().describe("Job UUID"),
  booking_request_id: z.string().nullable().optional().describe("Request this estimate answers"),
  notes: z.string().nullable().optional().describe("Customer-facing notes"),
  internal_notes: z.string().nullable().optional(),
  scope_assumptions: z.string().nullable().optional(),
  line_items: z.array(lineItemInput).optional().describe("Itemized lines; prices from price_estimate or the price book"),
  flat_rate_cents: z.number().int().optional().describe("Single price instead of line items"),
  tax_rate: z.number().optional().describe("Percent, 0-100"),
  labor_hours_low: z.number().nullable().optional(),
  labor_hours_high: z.number().nullable().optional(),
  engine_spec: z.record(z.unknown()).optional().describe("Pricing-engine spec (same shape as price_estimate's spec); ai-fsm prices it after saving"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const body = schema.parse(input);
  const { json } = await callInternalApi(clientOf(ctx), "POST", "/api/v1/estimates", body, { traceId: ctx.traceId });
  const created = json as { id: string; engineResult?: { summary?: { totalCents?: number } } };
  return { estimate_id: created.id, status: "draft", ...(created.engineResult ? { engine_result: created.engineResult } : {}) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_draft_estimate",
  title: "Create draft estimate",
  description:
    "Create a DRAFT estimate in ai-fsm through its own estimate route (validation, pricing guardrails, audit log). Nothing is sent to the customer; the owner reviews and sends it from ai-fsm.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/estimates"],
  run,
};

export default tool;
