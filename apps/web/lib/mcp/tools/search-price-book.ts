import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  query: z.string().trim().min(1).max(100).optional().describe("Matches service name, code or description"),
  category: z.string().trim().min(1).max(50).optional().describe("Limit to one category"),
  include_inactive: z.boolean().default(false).describe("Include retired services (default false)"),
  limit: z.number().int().min(1).max(200).default(50).describe("Max results (1-200, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  code: string;
  name: string;
  category: string;
  tier: string;
  unit_type: string | null;
  price_min_cents: number;
  price_max_cents: number | null;
  default_price_cents: number | null;
  add_on_price_cents: number | null;
  labor_hours_low: string | null;
  labor_hours_typical: string | null;
  labor_hours_high: string | null;
  description: string | null;
  scope_description: string | null;
  excluded_items: string | null;
  notes: string | null;
  two_person_required: boolean;
  quote_trigger: boolean;
  material_inclusion: string;
  is_active: boolean | null;
};

const num = (v: string | null) => (v == null ? null : Number(v));
const opt = (c: number | null) => (c == null ? null : money(c));

export async function run(exec: Executor, _ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  // price_book is the shared service catalog: it has no account_id column
  // (RLS lets any signed-in account read it), so there is nothing to scope by.
  const { rows } = await exec.query<Row>(
    `SELECT id, code, name, category::text AS category, tier::text AS tier, unit_type,
            price_min_cents, price_max_cents, default_price_cents, add_on_price_cents,
            labor_hours_low, labor_hours_typical, labor_hours_high,
            description, scope_description, excluded_items, notes,
            two_person_required, quote_trigger, material_inclusion, is_active
       FROM price_book
      WHERE ($1::boolean OR COALESCE(is_active, true))
        AND ($2::text IS NULL OR category::text = $2)
        AND ($3::text IS NULL
             OR name ILIKE '%' || $3 || '%' OR code ILIKE '%' || $3 || '%'
             OR description ILIKE '%' || $3 || '%')
      ORDER BY category::text, code
      LIMIT $4`,
    [a.include_inactive, a.category ?? null, a.query ?? null, a.limit],
  );
  return {
    count: rows.length,
    services: rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      category: r.category,
      tier: r.tier,
      unit_type: r.unit_type,
      price_min: money(r.price_min_cents),
      price_max: opt(r.price_max_cents),
      default_price: opt(r.default_price_cents),
      add_on_price: opt(r.add_on_price_cents),
      labor_hours: {
        low: num(r.labor_hours_low),
        typical: num(r.labor_hours_typical),
        high: num(r.labor_hours_high),
      },
      description: r.description,
      scope_description: r.scope_description,
      excluded_items: r.excluded_items,
      notes: r.notes,
      two_person_required: r.two_person_required,
      quote_trigger: r.quote_trigger,
      material_inclusion: r.material_inclusion,
      is_active: r.is_active ?? true,
    })),
  };
}

const tool: ToolModule = {
  name: "search_price_book",
  title: "Service price book",
  description:
    "Search the service (labor) price book by name, code or description: price ranges, default prices, typical labor hours and scope. Prices are the stored values in cents; this tool does not compute estimate totals.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
