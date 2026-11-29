import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callInternalApi } from "../../internal-api";
import { clientOf } from "./client-name";

const inputShape = {
  id: z.string().uuid().describe("Price-book service UUID (from search_price_book)"),
  name: z.string().optional(),
  description: z.string().nullable().optional().describe("Customer-facing description"),
  notes: z.string().nullable().optional().describe("Internal notes"),
  price_min_cents: z.number().int().optional(),
  price_max_cents: z.number().int().nullable().optional().describe("null = open-ended"),
  default_price_cents: z.number().int().nullable().optional(),
  add_on_price_cents: z.number().int().nullable().optional(),
  default_labor_hours: z.number().nullable().optional(),
  labor_hours_low: z.number().nullable().optional(),
  labor_hours_typical: z.number().nullable().optional(),
  labor_hours_high: z.number().nullable().optional(),
  scope_description: z.string().nullable().optional(),
  excluded_items: z.string().nullable().optional(),
  is_active: z.boolean().optional(),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { id, ...body } = schema.parse(input);
  const { json } = await callInternalApi(clientOf(ctx), "PATCH", `/api/v1/price-book/${id}`, body, {
    traceId: ctx.traceId,
  });
  return { item: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_price_book_item",
  title: "Update price-book service",
  description:
    "Change a service in the price book (name, descriptions, price range and defaults, labor hours, active) through ai-fsm's price-book route, which validates it and writes the audit log.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PATCH /api/v1/price-book/:id"],
  run,
};

export default tool;
