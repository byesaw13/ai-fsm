import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callInternalApi } from "../../internal-api";
import { clientOf } from "./client-name";

const FIELD = {
  risk_adjustment: "risk_adjustment_cents",
  travel_surcharge: "travel_surcharge_cents",
} as const;

const inputShape = {
  estimate_id: z.string().uuid().describe("Draft estimate UUID"),
  kind: z.enum(["risk_adjustment", "travel_surcharge"]).describe("Which estimate adjustment to set"),
  amount_cents: z.number().int().describe("The adjustment amount in cents (replaces the current one; 0 clears it)"),
  reason: z.string().trim().min(1, "An owner adjustment needs a reason").max(500).describe("Why the owner is adjusting the price (recorded in the audit log)"),
  tax_rate: z.number().optional().describe("Percent, 0-100 (omitted = 0, as in the estimate form)"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, kind, amount_cents, reason, tax_rate } = schema.parse(input);
  const { json } = await callInternalApi(
    clientOf(ctx),
    "PATCH",
    `/api/v1/estimates/${estimate_id}`,
    { [FIELD[kind]]: amount_cents, adjustment_reason: reason, ...(tax_rate !== undefined ? { tax_rate } : {}) },
    { traceId: ctx.traceId },
  );
  return { estimate_id, kind, amount_cents, reason, ...(json as object) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "add_owner_adjustment",
  title: "Owner price adjustment",
  description:
    "Set a draft estimate's risk adjustment or travel surcharge, with the owner's reason. ai-fsm's estimate route recomputes the total, marks pricing for review and records the reason in the audit log. Nothing is sent to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PATCH /api/v1/estimates/:id"],
  run,
};

export default tool;
