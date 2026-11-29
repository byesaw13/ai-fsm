import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callInternalApi } from "../../internal-api";
import { clientOf } from "./client-name";

const inputShape = {
  labor_cost_cents_per_hour: z.number().int().optional().describe("What labor costs the business, cents/hour"),
  labor_billing_cents_per_hour: z.number().int().optional().describe("What the customer is billed, cents/hour"),
  margin_floor_pct: z.number().optional().describe("Fraction 0-1"),
  ma_labor_rate_delta: z.number().optional().describe("Fraction 0-1"),
  minimum_service_fee_cents: z.number().int().optional(),
  half_day_rate_cents: z.number().int().optional(),
  full_day_rate_cents: z.number().int().optional(),
  material_handling_pct: z.number().int().optional().describe("Percent 0-100"),
  card_fee_pct: z.number().optional().describe("Percent 0-10"),
  hours_per_day: z.number().optional(),
  baseline_warning_pct: z.number().optional().describe("Percent 0-100"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const body = schema.parse(input);
  const { json } = await callInternalApi(clientOf(ctx), "PATCH", "/api/v1/pricing/settings", body, {
    traceId: ctx.traceId,
  });
  return { settings: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_pricing_setting",
  title: "Update pricing settings",
  description:
    "Change one or more business pricing settings (labor cost and bill rates, minimum fee, day rates, margin floor, handling and card fee) through ai-fsm's pricing settings route. Fields left out stay as they are. Affects every estimate priced afterwards.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PATCH /api/v1/pricing/settings"],
  run,
};

export default tool;
