import { z } from "zod";

/** A material line on a work order; the line total is quantity × unit price. */
export const woMaterialSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().positive().max(100000),
  unit_price_cents: z.number().int().min(0).max(10_000_000),
});

/** A checklist item; `required` items must be done before the work order can be completed. */
export const woChecklistSchema = z.object({
  label: z.string().trim().min(1).max(200),
  required: z.boolean().default(true),
});

export function woMaterials(lines: z.infer<typeof woMaterialSchema>[]) {
  return lines.map((m) => ({ ...m, total_cents: Math.round(m.quantity * m.unit_price_cents) }));
}

/** New checklist entries with stable ids; existing entries keep theirs. */
export function woChecklist(items: z.infer<typeof woChecklistSchema>[], taken: Set<string> = new Set()) {
  let n = 0;
  const nextId = () => {
    let id: string;
    do id = `mcp-${Date.now().toString(36)}-${++n}`; while (taken.has(id));
    return id;
  };
  return items.map((c) => ({ id: nextId(), label: c.label, required: c.required, completed: false }));
}
