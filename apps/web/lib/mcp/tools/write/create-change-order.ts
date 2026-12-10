import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE, money } from "../shared";
import { callRoute } from "./call-route";

export const coLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().positive().max(100000),
  unit_price_cents: z.number().int().min(0).max(10_000_000).describe("Price per unit in cents"),
});

const inputShape = {
  estimate_id: z.string().uuid().describe("The approved estimate the change belongs to"),
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().max(5000).optional().describe("What changed and why, for the customer"),
  notes: z.string().trim().max(5000).optional(),
  tax_rate: z.number().min(0).max(100).default(0).describe("Percent; default 0"),
  line_items: z.array(coLineSchema).min(1).max(50),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/change-orders", {
    estimate_id: a.estimate_id,
    title: a.title,
    description: a.description ?? null,
    notes: a.notes ?? null,
    tax_rate: a.tax_rate,
    line_items: a.line_items.map((l, i) => ({ ...l, sort_order: i })),
  });
  const subtotal = a.line_items.reduce((s, l) => s + Math.round(l.quantity * l.unit_price_cents), 0);
  return {
    change_order_id: (json as { id: string }).id,
    status: "draft",
    total: money(subtotal + Math.round((subtotal * a.tax_rate) / 100)),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_change_order",
  title: "Create change order",
  description:
    "Draft a change order on an approved estimate: added or changed work with its own lines and total. It stays a draft until update_change_order marks it sent, approved or declined. Audit logged; nothing is sent to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/change-orders"],
  run,
};

export default tool;
