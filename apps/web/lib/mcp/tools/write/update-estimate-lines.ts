import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { lineItemInput } from "./line-item";
import { guardEstimatePatch, UPDATED_AT_DESCRIPTION } from "./estimate-guard";

const inputShape = {
  estimate_id: z.string().uuid().describe("Draft estimate UUID"),
  updated_at: z.string().min(1).describe(UPDATED_AT_DESCRIPTION),
  line_items: z.array(lineItemInput).describe("The full new set of lines; replaces the current ones"),
  tax_rate: z.number().optional().describe("Tax percent, 0-100. Required when the estimate is taxed."),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, line_items, tax_rate, updated_at } = schema.parse(input);
  await guardEstimatePatch(ctx, estimate_id, tax_rate);
  const { json } = await callRoute(ctx, "PATCH", `/api/v1/estimates/${estimate_id}`, {
    line_items,
    updated_at,
    ...(tax_rate !== undefined ? { tax_rate } : {}),
  });
  return { estimate_id, ...(json as object) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_estimate_lines",
  title: "Update estimate lines",
  description:
    "Replace a draft estimate's line items through ai-fsm's estimate route, which recomputes totals, margin and deposit and writes the audit log. Needs the updated_at you read; sent, approved or declined estimates are refused. Nothing is sent to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["GET /api/v1/estimates/:id", "PATCH /api/v1/estimates/:id"],
  run,
};

export default tool;
