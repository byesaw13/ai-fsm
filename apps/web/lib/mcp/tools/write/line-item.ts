import { z } from "zod";

/**
 * Loose line-item shape for write tools: types only. The /api/v1 route owns
 * the rules (positive quantity, a price or materials cost, hours order) and
 * its own message comes back when one fails.
 */
export const lineItemInput = z.object({
  description: z.string().describe("What the line is for"),
  quantity: z.number().describe("Quantity (> 0)"),
  unit_price_cents: z.number().int().optional().describe("Customer price per unit, in cents"),
  unit_cost_cents: z.number().int().nullable().optional().describe("Internal cost per unit, in cents (materials)"),
  line_item_type: z
    .enum(["labor", "materials", "equipment", "handling_fee", "adjustment"])
    .optional()
    .describe("Defaults to labor"),
  visible_to_customer: z.boolean().optional(),
  hours_low: z.number().nullable().optional().describe("Person-hours, low"),
  hours_high: z.number().nullable().optional().describe("Person-hours, high"),
  sort_order: z.number().int().optional(),
  price_book_id: z.string().uuid().nullable().optional().describe("Price-book service id (from search_price_book)"),
});
