import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";
import { rowToPricingSettings } from "../../pricing/settings";

export async function run(exec: Executor, ctx: Session, _input: unknown): Promise<unknown> {
  // loadPricingSettings would seed a missing row (an INSERT), which a
  // read-only session cannot do; rowToPricingSettings gives the same shape,
  // falling back to the defaults when the account has no row yet.
  const { rows } = await exec.query<Record<string, unknown>>(
    `SELECT * FROM business_pricing_settings WHERE account_id = $1`,
    [ctx.accountId],
  );
  const s = rowToPricingSettings(rows[0]);
  return {
    is_default: rows.length === 0,
    labor_cost_per_hour: money(s.labor_cost_cents_per_hour),
    labor_billing_per_hour: money(s.labor_billing_cents_per_hour),
    minimum_service_fee: money(s.minimum_service_fee_cents),
    half_day_rate: money(s.half_day_rate_cents),
    full_day_rate: money(s.full_day_rate_cents),
    margin_floor_pct: s.margin_floor_pct,
    ma_labor_rate_delta: s.ma_labor_rate_delta,
    material_handling_pct: s.material_handling_pct,
    card_fee_pct: s.card_fee_pct,
    hours_per_day: s.hours_per_day,
    baseline_warning_pct: s.baseline_warning_pct,
  };
}

const tool: ToolModule = {
  name: "get_pricing_settings",
  title: "Pricing settings",
  description:
    "The business pricing settings: labor cost and billing rates, minimum service fee, half-day and full-day rates, margin floor, material handling and card fee percentages. Stored values; nothing is recomputed.",
  inputShape: {},
  annotations: READ_ONLY,
  run,
};

export default tool;
