import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { guardEstimatePatch, UPDATED_AT_DESCRIPTION } from "./estimate-guard";

const FIELD = {
  risk_adjustment: "risk_adjustment_cents",
  travel_surcharge: "travel_surcharge_cents",
} as const;

const inputShape = {
  estimate_id: z.string().uuid().describe("Draft estimate UUID"),
  updated_at: z.string().min(1).describe(UPDATED_AT_DESCRIPTION),
  kind: z.enum(["risk_adjustment", "travel_surcharge"]).describe("Which estimate adjustment to set"),
  amount_cents: z.number().int().describe("The new amount in cents; it replaces the current one (0 clears it)"),
  reason: z.string().trim().min(1, "An owner adjustment needs a reason").max(500).describe("Why the owner is adjusting the price (recorded in the audit log)"),
  tax_rate: z.number().optional().describe("Tax percent, 0-100. Required when the estimate is taxed."),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, updated_at, kind, amount_cents, reason, tax_rate } = schema.parse(input);
  await guardEstimatePatch(ctx, estimate_id, tax_rate);
  const { json } = await callRoute(ctx, "PATCH", `/api/v1/estimates/${estimate_id}`, {
    [FIELD[kind]]: amount_cents,
    adjustment_reason: reason,
    updated_at,
    ...(tax_rate !== undefined ? { tax_rate } : {}),
  });
  return { estimate_id, kind, amount_cents, reason, ...(json as object) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "set_owner_adjustment",
  title: "Set owner price adjustment",
  description:
    "Set (replace) a draft estimate's risk adjustment or travel surcharge, with the owner's reason. ai-fsm's estimate route recomputes the total, marks pricing for review and records the reason in the audit log. Needs the updated_at you read. Nothing is sent to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["GET /api/v1/estimates/:id", "PATCH /api/v1/estimates/:id"],
  run,
};

export default tool;
