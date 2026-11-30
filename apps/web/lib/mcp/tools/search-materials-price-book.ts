import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  query: z.string().trim().min(1).max(100).optional().describe("Matches material name, brand, SKU or category, e.g. poplar"),
  category: z.string().trim().min(1).max(50).optional().describe("Limit to one category"),
  include_inactive: z.boolean().default(false).describe("Include retired items (default false)"),
  limit: z.number().int().min(1).max(200).default(50).describe("Max results (1-200, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  name: string;
  brand: string | null;
  category: string;
  unit: string;
  unit_cost_cents: number;
  avg_paid_cents: number | null;
  purchase_count: number;
  supplier: string | null;
  store_family: string;
  sku: string | null;
  package_qty: string | null;
  package_unit: string | null;
  last_purchased_at: string | null;
  is_active: boolean;
  obs_id: string | null;
  obs_unit_price_cents: number | null;
  obs_observed_on: string | null;
  obs_kind: string | null;
  obs_store_family: string | null;
  obs_is_sale: boolean | null;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const { rows } = await exec.query<Row>(
    `SELECT m.id, m.name, m.brand, m.category, m.unit, m.unit_cost_cents, m.avg_paid_cents,
            m.purchase_count, m.supplier, m.store_family, m.sku, m.package_qty, m.package_unit,
            m.last_purchased_at, m.is_active,
            o.id AS obs_id, o.unit_price_cents AS obs_unit_price_cents,
            o.observed_on AS obs_observed_on, o.kind AS obs_kind,
            o.store_family AS obs_store_family, o.is_sale AS obs_is_sale
       FROM materials_price_book m
       LEFT JOIN LATERAL (
         SELECT po.id, po.unit_price_cents, po.observed_on, po.kind, po.store_family, po.is_sale
           FROM price_observations po
          WHERE po.variant_id = m.id AND po.account_id = m.account_id
            AND po.status = 'active' AND po.voided_at IS NULL
          ORDER BY po.observed_on DESC, po.created_at DESC
          LIMIT 1
       ) o ON true
      WHERE m.account_id = $1
        AND ($2::boolean OR m.is_active)
        AND ($3::text IS NULL OR m.category = $3)
        AND ($4::text IS NULL
             OR m.name ILIKE '%' || $4 || '%' OR m.brand ILIKE '%' || $4 || '%'
             OR m.sku ILIKE '%' || $4 || '%' OR m.category ILIKE '%' || $4 || '%')
      ORDER BY m.name, m.id
      LIMIT $5`,
    [ctx.accountId, a.include_inactive, a.category ?? null, a.query ?? null, a.limit],
  );
  return {
    count: rows.length,
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      brand: r.brand,
      category: r.category,
      unit: r.unit,
      unit_cost: money(r.unit_cost_cents),
      avg_paid: r.avg_paid_cents == null ? null : money(r.avg_paid_cents),
      purchase_count: r.purchase_count,
      supplier: r.supplier,
      store_family: r.store_family,
      sku: r.sku,
      package_qty: r.package_qty == null ? null : Number(r.package_qty),
      package_unit: r.package_unit,
      last_purchased_at: r.last_purchased_at,
      is_active: r.is_active,
      latest_observation: r.obs_id
        ? {
            id: r.obs_id,
            unit_price: money(r.obs_unit_price_cents),
            observed_on: r.obs_observed_on,
            kind: r.obs_kind,
            store_family: r.obs_store_family,
            is_sale: r.obs_is_sale,
          }
        : null,
    })),
  };
}

const tool: ToolModule = {
  name: "search_materials_price_book",
  title: "Materials price book",
  description:
    "Search the materials catalog by name, brand, SKU or category. Each item carries its stored unit cost and its latest active price observation (price in cents, date, source, store). Does not compute estimate totals.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
