import { z } from "zod";
import { ENGINE_VERSION, buildPricingRules, computeEstimate, type EstimateSpec } from "@ai-fsm/domain";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";
import { rowToPricingSettings } from "../../pricing/settings";

const surface = z.object({
  type: z.enum(["walls", "ceiling", "trim", "door", "window", "cabinet", "exterior_siding", "deck"]),
  sqft: z.number().nonnegative().optional(),
  linearFt: z.number().nonnegative().optional(),
  count: z.number().nonnegative().optional(),
  condition: z.enum(["good", "fair", "poor"]),
  prep: z.enum(["none", "minor", "moderate", "major"]),
  prime: z.boolean(),
  textureMatch: z.boolean(),
});

const spec = z.object({
  type: z.enum(["painting", "general", "repair", "install", "custom_build"]),
  rooms: z
    .array(z.object({ id: z.string(), name: z.string(), surfaces: z.array(surface), coats: z.number().int().min(1) }))
    .optional(),
  paintQuality: z.enum(["economy", "standard", "premium", "designer"]).optional(),
  roomMaterials: z
    .array(z.object({ id: z.string(), description: z.string(), quantity: z.number(), unit: z.string(), totalCents: z.number().int() }))
    .optional(),
  lineItems: z
    .array(
      z.object({
        id: z.string(),
        priceBookCode: z.string().optional(),
        priceBookId: z.string().optional(),
        description: z.string(),
        quantity: z.number().nonnegative(),
        unit: z.enum(["hour", "sqft", "lf", "unit", "flat"]),
        unitLaborCents: z.number().int().nonnegative(),
        materialCents: z.number().int().nonnegative().optional(),
        visibleToCustomer: z.boolean().optional(),
      }),
    )
    .optional(),
  adjustments: z
    .array(
      z.object({
        id: z.string(),
        type: z.enum(["trip_fee", "surcharge", "discount", "credit", "minimum_override"]),
        label: z.string(),
        amountCents: z.number().int(),
        reason: z.string().optional(),
      }),
    )
    .optional(),
  notes: z.string().optional(),
  tripCount: z.enum(["one_trip", "multi_trip"]).optional(),
  requiresDryingOrCuring: z.boolean().optional(),
  difficultAccess: z.boolean().optional(),
  oldHouseRisk: z.boolean().optional(),
  coordinationRequired: z.boolean().optional(),
  finishExpectation: z.enum(["basic", "clean", "premium"]).optional(),
  hasMaRegulatedItems: z.boolean().optional(),
});

const inputShape = {
  spec: spec.describe(
    "The estimate spec ai-fsm's pricing engine takes: rooms with surfaces (painting) and/or lineItems (unitLaborCents per unit, materialCents), adjustments, and risk flags.",
  ),
};
const schema = z.object(inputShape);

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const parsed = schema.parse(input);
  // Same rules the estimate routes use (loadPricingRules), without its seed
  // INSERT: a missing row means the defaults, exactly what the seed would hold.
  const { rows } = await exec.query<Record<string, unknown>>(
    `SELECT * FROM business_pricing_settings WHERE account_id = $1`,
    [ctx.accountId],
  );
  const rules = buildPricingRules(rowToPricingSettings(rows[0]));
  const engineSpec: EstimateSpec = { engineVersion: ENGINE_VERSION, ...parsed.spec };
  const result = computeEstimate(engineSpec, rules);
  const s = result.summary;
  return {
    rules_version: result.rulesVersion,
    total: money(s.totalCents),
    summary: {
      labor: money(s.laborCents),
      material: money(s.materialCents),
      handling: money(s.handlingCents),
      subtotal: money(s.subtotalCents),
      adjustments: money(s.adjustmentsCents),
      total: money(s.totalCents),
      deposit: money(s.depositCents),
      balance_due: money(s.balanceDueCents),
    },
    internal: {
      estimated_cost: money(result.internalSummary.estimatedCostCents),
      gross_margin: money(result.internalSummary.grossMarginCents),
      gross_margin_pct: result.internalSummary.grossMarginPct,
      effective_labor_hours: result.internalSummary.effectiveLaborHours,
    },
    line_items: result.lineItems.map((l) => ({
      id: l.id,
      category: l.category,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      unit_amount: money(l.unitAmountCents),
      total: money(l.totalCents),
      visible_to_customer: l.visibleToCustomer,
      source_rule: l.sourceRule,
    })),
    warnings: result.warnings,
  };
}

const tool: ToolModule = {
  name: "price_estimate",
  title: "Price an estimate",
  description:
    "Price an estimate spec with ai-fsm's own pricing engine and this business's pricing settings: line items, totals, deposit, margin and guardrail warnings. Saves nothing; use create_draft_estimate to save one.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
