import { logger } from "@/lib/logger";
import { draftEstimate } from "@/lib/estimates/ai-draft";
import type { DraftEstimate, TradeDefinition } from "@/lib/estimates/ai-draft";
import type { PriceBookEntry } from "@/lib/estimates/item-suggester";
import { billableHours, computeMaterials, computeScopeModifier, buildShoppingList } from "@ai-fsm/domain";
import type { ScopeTemplate, ScopeComponent, ComplexityFactor, ScopeComponentOption, ServiceMaterial, ScopeComponentValues, ComplexityValues } from "@ai-fsm/domain";
import { validateMaterialsForTrade } from "@/lib/estimates/guardrails";
import { rowToPricingSettings } from "@/lib/pricing/settings";

/** Any query surface: the app pool, or the MCP read-only session's executor. */
export interface DraftQuery {
  query<T extends Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface AiDraftResult {
  draft: DraftEstimate | null;
  shopping_list: ReturnType<typeof buildShoppingList> | null;
}

function findPrimarySqft(scopeValues: Record<string, number | string>): number {
  const sqftKeys = ["wall_sqft", "floor_sqft", "ceiling_sqft", "drywall_sqft", "sqft"];
  for (const key of sqftKeys) {
    const val = Number(scopeValues[key]);
    if (val > 0) return val;
  }
  const lfKeys = ["linear_feet", "lf", "perimeter_lf"];
  for (const key of lfKeys) {
    const val = Number(scopeValues[key]);
    if (val > 0) return val;
  }
  for (const val of Object.values(scopeValues)) {
    const n = Number(val);
    if (n > 0) return n;
  }
  return 1;
}

const UNIT_COUNT_KEYS = [
  "fixture_count",
  "device_count",
  "piece_count",
  "mount_count",
  "repair_count",
  "door_count",
  "window_count",
  "unit_count",
  "item_count",
  "quantity",
  "count",
];

const NON_UNIT_COUNT_KEYS = new Set(["coat_count"]);

function findUnitCount(scopeValues: Record<string, number | string>): number {
  for (const key of UNIT_COUNT_KEYS) {
    const val = Number(scopeValues[key]);
    if (Number.isFinite(val) && val > 0) return Math.max(1, Math.floor(val));
  }

  for (const [key, value] of Object.entries(scopeValues)) {
    if (!key.endsWith("_count") || NON_UNIT_COUNT_KEYS.has(key)) continue;
    const val = Number(value);
    if (Number.isFinite(val) && val > 0) return Math.max(1, Math.floor(val));
  }

  return 1;
}

function priceWithUnitCount(
  basePriceCents: number,
  addOnPriceCents: number | null | undefined,
  unitType: string | null | undefined,
  scopeValues: Record<string, number | string>,
): number {
  const count = findUnitCount(scopeValues);
  if (count <= 1) return basePriceCents;

  if (addOnPriceCents != null) {
    return basePriceCents + (count - 1) * addOnPriceCents;
  }

  if (unitType === "per_unit" || unitType === "per_room") {
    return basePriceCents * count;
  }

  return basePriceCents;
}

interface ComponentRow {
  id: string;
  template_id: string;
  key: string;
  label: string;
  unit: string | null;
  input_type: ScopeComponent["input_type"];
  options: string | null;
  required: boolean;
  sort_order: number;
  [key: string]: unknown;
}

interface FactorRow {
  id: string;
  template_id: string;
  key: string;
  label: string;
  description: string | null;
  factor_type: ComplexityFactor["factor_type"];
  default_value: number;
  sort_order: number;
  [key: string]: unknown;
}

/**
 * ai-fsm's AI estimator, end to end: load the active price book, scope templates
 * and trades, ask the model for a draft, then price each service with code
 * (materials, scope modifier, unit count). Reads only; saves nothing. Used by
 * POST /api/v1/estimates/ai-draft and the MCP tool draft_estimate.
 */
export async function runAiDraft(
  db: DraftQuery,
  accountId: string,
  description: string,
  jobId: string | undefined,
  traceId: string,
): Promise<AiDraftResult> {
  // Load active price book
  const { rows: priceBook } = await db.query<PriceBookEntry & Record<string, unknown>>(
    `SELECT id, code, name, category,
            price_min_cents, price_max_cents, default_price_cents, add_on_price_cents,
            unit_type, description, default_labor_hours, requires_materials, upsell_codes,
            labor_hours_low, labor_hours_typical, labor_hours_high, scope_description, excluded_items,
            legal_status_ma, legal_status_nh, quote_trigger
     FROM price_book
     WHERE is_active = true
     ORDER BY code ASC`
  );

  // Load scope templates + components + factors
  const { rows: templateRows } = await db.query<{ id: string; category: string; label: string; description: string | null; default_assumptions: string | null; [key: string]: unknown }>(
    `SELECT id, category, label, description, default_assumptions FROM scope_templates ORDER BY label ASC`
  );

  let templates: ScopeTemplate[] = [];
  if (templateRows.length > 0) {
    const templateIds = templateRows.map((t) => t.id);
    const idPlaceholders = templateIds.map((_, i) => `$${i + 1}`).join(", ");

    const [{ rows: componentRows }, { rows: factorRows }] = await Promise.all([
      db.query<ComponentRow>(
        `SELECT id, template_id, key, label, unit, input_type, options::text, required, sort_order
         FROM scope_components WHERE template_id IN (${idPlaceholders}) ORDER BY template_id, sort_order ASC`,
        templateIds
      ),
      db.query<FactorRow>(
        `SELECT id, template_id, key, label, description, factor_type, default_value::float, sort_order
         FROM complexity_factors WHERE template_id IN (${idPlaceholders}) ORDER BY template_id, sort_order ASC`,
        templateIds
      ),
    ]);

    templates = templateRows.map((t) => ({
      id: t.id,
      category: t.category,
      label: t.label,
      description: t.description,
      default_assumptions: t.default_assumptions,
      components: componentRows
        .filter((c) => c.template_id === t.id)
        .map((c) => ({
          id: c.id,
          key: c.key,
          label: c.label,
          unit: c.unit,
          input_type: c.input_type,
          options: c.options ? (JSON.parse(c.options) as ScopeComponentOption[]) : null,
          required: c.required,
          sort_order: c.sort_order,
        })),
      complexity_factors: factorRows
        .filter((f) => f.template_id === t.id)
        .map((f) => ({
          id: f.id,
          key: f.key,
          label: f.label,
          description: f.description,
          factor_type: f.factor_type,
          default_value: Number(f.default_value),
          sort_order: f.sort_order,
        })),
    }));
  }

  // Load trade definitions
  const { rows: tradeRows } = await db.query<TradeDefinition & Record<string, unknown>>(
    `SELECT trade_key, display_name, scope_template_category,
            service_code_range_start, service_code_range_end, extra_code_notes,
            detection_keywords, routing_rules, disambiguation_rules,
            scope_values_guidance, complexity_guidance, is_active, sort_order
     FROM trades
     WHERE is_active = true
     ORDER BY sort_order ASC`
  );

  // Enriched job context: job title/notes, property address, recent estimate history
  let jobContext: string | undefined;
  if (jobId) {
    const { rows: jobRows } = await db.query<{
      title: string; notes: string | null; client_id: string; property_id: string | null;
    }>(
      `SELECT j.title, j.notes, j.client_id, j.property_id
       FROM jobs j WHERE j.id = $1 AND j.account_id = $2`,
      [jobId, accountId]
    );
    if (jobRows[0]) {
      const { title, notes, client_id, property_id } = jobRows[0];
      const parts: string[] = [`Job: ${title}`];
      if (notes) parts.push(`Notes: ${notes}`);

      if (property_id) {
        const { rows: propRows } = await db.query<{ address: string; year_built: number | null; sqft: number | null }>(
          `SELECT address, year_built, sqft FROM properties WHERE id = $1 AND account_id = $2`,
          [property_id, accountId]
        );
        if (propRows[0]) {
          parts.push(`Property: ${propRows[0].address}`);
          if (propRows[0].year_built) parts.push(`Year built: ${propRows[0].year_built}`);
          if (propRows[0].sqft) parts.push(`Property sqft: ${propRows[0].sqft}`);
        }
      }

      // Recent estimate history for this client (last 3 completed)
      const { rows: recentRows } = await db.query<{ title: string; total_cents: number; status: string; created_at: string }>(
        `SELECT j.title, e.total_cents, e.status, e.created_at
         FROM estimates e JOIN jobs j ON j.id = e.job_id
         WHERE e.account_id = $1 AND j.client_id = $2 AND e.status IN ('approved','invoiced','sent')
         ORDER BY e.created_at DESC LIMIT 3`,
        [accountId, client_id]
      );
      if (recentRows.length > 0) {
        parts.push(`Prior estimates for this client: ${recentRows.map(r => `${r.title} ($${(r.total_cents/100).toFixed(0)}, ${r.status})`).join('; ')}`);
      }

      jobContext = parts.join('\n');
    }
  }

  const draft = await draftEstimate(description, priceBook, templates, tradeRows, jobContext);

  // Compute materials and adjusted price for each service.
  // adjusted_price_cents = (base × sqft if per_sqft) × scope_modifier — shown in review panel.
  const computedByService: Array<{ service_name: string; materials: import("@ai-fsm/domain").ComputedMaterial[] }> = [];

  if (draft && draft.services.length > 0) {
    const categories = [...new Set(draft.services.map((s) => s.service_category))];
    const catPlaceholders = categories.map((_, i) => `$${i + 1}`).join(", ");

    const { rows: materialRows } = await db.query<ServiceMaterial & Record<string, unknown>>(
      `SELECT id, category, material_name, description, quantity_type,
              scope_component_key, quantity_multiplier, waste_factor, unit, unit_cost_cents,
              store_section, sort_order, is_optional, is_consumable, condition_factor_key,
              quantity_flat, price_book_id
       FROM service_materials
       WHERE category IN (${catPlaceholders})
       ORDER BY sort_order ASC`,
      categories
    );

    const { rows: settingsRows } = await db.query<Record<string, unknown>>(
      `SELECT * FROM business_pricing_settings WHERE account_id = $1`,
      [accountId],
    );
    const billingCentsPerHour = rowToPricingSettings(settingsRows[0]).labor_billing_cents_per_hour;

    for (const svc of draft.services) {
      const template = templates.find((t) => t.category === svc.service_category);

      // Build ComplexityValues
      const complexityValues: ComplexityValues = {};
      if (template) {
        for (const f of template.complexity_factors) {
          complexityValues[f.key] = svc.complexity_factor_keys.includes(f.key);
        }
      }

      // Compute materials
      // Materials are listed per category; a service the price book marks as
      // needing none (removal, a fixture swap) gets none.
      const needsMaterials = priceBook.find((p) => p.code === svc.service_code)?.requires_materials !== false;
      const categoryMaterials = needsMaterials ? materialRows.filter((m) => m.category === svc.service_category) : [];
      if (categoryMaterials.length) {
        const computed = computeMaterials(categoryMaterials, svc.scope_values as ScopeComponentValues, complexityValues);
        const trade = svc.trade_detected ?? svc.service_category ?? "";
        const { allowed, blocked } = validateMaterialsForTrade(computed, trade);
        if (blocked.length > 0) {
          logger.warn("AI draft: blocked cross-trade materials", { trade, blocked: blocked.map((b) => b.material.material_name), traceId });
        }
        svc.computed_materials = allowed;
        svc.material_total_cents = allowed.reduce((sum, m) => sum + m.total_cost_cents, 0);
        computedByService.push({ service_name: svc.service_name, materials: allowed });
      }

      // Compute adjusted price
      const { multiplier, adderCents } = template
        ? computeScopeModifier(template.complexity_factors, complexityValues)
        : { multiplier: 1, adderCents: 0 };

      if (svc.unit_type === "per_hour") {
        // Hourly work is priced at this account's billing rate, never the catalog's copy of it.
        // base_price_cents becomes the live rate too, so the estimate screen (ScopeBuilder,
        // which starts from base_price_cents) lands on the same price.
        const hours = billableHours(svc.scope_values);
        svc.base_price_cents = billingCentsPerHour;
        svc.labor_hours_typical = hours;
        svc.adjusted_price_cents = Math.round(billingCentsPerHour * hours * multiplier) + adderCents;
      } else if (svc.unit_type === "per_sqft") {
        const sqft = findPrimarySqft(svc.scope_values);
        svc.adjusted_price_cents = Math.round(svc.base_price_cents * sqft * multiplier) + adderCents;
      } else {
        const unitAdjustedBase = priceWithUnitCount(
          svc.base_price_cents,
          svc.add_on_price_cents,
          svc.unit_type,
          svc.scope_values,
        );
        svc.adjusted_price_cents = Math.round(unitAdjustedBase * multiplier) + adderCents;
      }
    }
  }

  // Build unified shopping list (computed catalog materials + specified products from description)
  const shoppingList = draft
    ? buildShoppingList(computedByService, draft.specified_materials ?? [])
    : null;

  return { draft, shopping_list: shoppingList };
}
