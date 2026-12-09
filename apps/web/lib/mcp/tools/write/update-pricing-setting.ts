import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL, pct } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { rowToPricingSettings, type BusinessPricingSettings } from "../../../pricing/settings";

// Bounds match PATCH /api/v1/pricing/settings, so bad input is refused before a request is filed.
const inputShape = {
  labor_cost_cents_per_hour: z.number().int().min(0).max(50_000).optional().describe("What labor costs the business, cents/hour"),
  labor_billing_cents_per_hour: z.number().int().min(0).max(100_000).optional().describe("What the customer is billed, cents/hour"),
  margin_floor_pct: z.number().min(0).max(1).optional().describe("Fraction 0-1"),
  ma_labor_rate_delta: z.number().min(0).max(1).optional().describe("Fraction 0-1"),
  minimum_service_fee_cents: z.number().int().min(0).optional(),
  half_day_rate_cents: z.number().int().min(0).optional(),
  full_day_rate_cents: z.number().int().min(0).optional(),
  material_handling_pct: z.number().int().min(0).max(100).optional().describe("Percent 0-100"),
  card_fee_pct: z.number().min(0).max(10).optional().describe("Percent 0-10"),
  hours_per_day: z.number().gt(0).max(24).optional(),
  baseline_warning_pct: z.number().min(0).max(100).optional().describe("Percent 0-100"),
};
const schema = z.object(inputShape);
type Field = keyof typeof inputShape;

/** Owner-facing label and value format for each field, in summary order. */
const FIELDS: Array<[Field, string, (v: number) => string]> = [
  ["labor_cost_cents_per_hour", "labor cost", (v) => `${money(v).formatted}/h`],
  ["labor_billing_cents_per_hour", "labor billing", (v) => `${money(v).formatted}/h`],
  ["margin_floor_pct", "margin floor", (v) => pct(v * 100)],
  ["ma_labor_rate_delta", "MA labor premium", (v) => pct(v * 100)],
  ["minimum_service_fee_cents", "minimum service fee", (v) => money(v).formatted],
  ["half_day_rate_cents", "half-day rate", (v) => money(v).formatted],
  ["full_day_rate_cents", "full-day rate", (v) => money(v).formatted],
  ["material_handling_pct", "material handling", pct],
  ["card_fee_pct", "card fee", pct],
  ["hours_per_day", "hours per day", (v) => String(v)],
  ["baseline_warning_pct", "baseline warning", pct],
];

/** The current settings (defaults if the account has no row yet) and the row's updated_at. */
async function current(ctx: Session): Promise<{ settings: BusinessPricingSettings; updatedAt: string | null }> {
  return withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Record<string, unknown>>(
      `SELECT *, to_json(updated_at) #>> '{}' AS updated_at_iso FROM business_pricing_settings WHERE account_id = $1`,
      [ctx.accountId],
    );
    return { settings: rowToPricingSettings(rows[0]), updatedAt: (rows[0]?.updated_at_iso as string | undefined) ?? null };
  });
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const patch = schema.parse(input);
  const { settings } = await current(ctx);
  const cost = patch.labor_cost_cents_per_hour ?? settings.labor_cost_cents_per_hour;
  const bill = patch.labor_billing_cents_per_hour ?? settings.labor_billing_cents_per_hour;
  if (bill < cost) throw new ToolUserError("Billing rate must be at least the cost (pay) rate");

  const changes = FIELDS.filter(([f]) => patch[f] !== undefined && patch[f] !== settings[f]).map(
    ([f, label, fmt]) => ({ label, text: `${label} ${fmt(settings[f])} → ${fmt(patch[f]!)}` }),
  );
  if (changes.length === 0) throw new ToolUserError("No change: those are already the current values");
  return {
    title: changes.length === 1 ? `Change ${changes[0].label}` : "Change pricing settings",
    body: changes.map((c) => c.text).join(" · "),
    entity_type: "pricing_settings",
    entity_id: null,
  };
}

export async function readRevision(ctx: Session): Promise<string | null> {
  return (await current(ctx)).updatedAt;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const body = schema.parse(input);
  const { json } = await callRoute(ctx, "PATCH", "/api/v1/pricing/settings", body);
  return { settings: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_pricing_setting",
  title: "Update pricing settings",
  description:
    "Change one or more business pricing settings (labor cost and bill rates, minimum fee, day rates, margin floor, handling and card fee) through ai-fsm's pricing settings route. Fields left out stay as they are. Affects every estimate priced afterwards. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PATCH /api/v1/pricing/settings"],
  risk: "pricing",
  summarize,
  readRevision,
  run,
};

export default tool;
