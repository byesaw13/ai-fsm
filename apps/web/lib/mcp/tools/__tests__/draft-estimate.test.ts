import { describe, it, expect, vi, beforeEach } from "vitest";
import type { DraftEstimate, DraftService } from "../../../estimates/ai-draft";
import { makeExec, TEST_SESSION } from "./helpers";

const draftEstimate = vi.fn();
vi.mock("../../../estimates/ai-draft", () => ({ draftEstimate: (...a: unknown[]) => draftEstimate(...a) }));

const { run } = await import("../draft-estimate");

function service(over: Partial<DraftService>): DraftService {
  return {
    service_code: "1005", service_id: "pb-1005", service_name: "Door slab replacement", service_category: "doors",
    base_price_cents: 12500, unit_type: "per_unit", add_on_price_cents: null, scope_values: { door_count: 2 },
    complexity_factor_keys: [], trade_detected: "carpentry", detection_reasons: [], labor_hours_typical: 1.5,
    ...over,
  };
}

function draft(services: DraftService[]): DraftEstimate {
  return {
    services, notes: "", confidence: "high", confidence_notes: "", schedule_notes: "", proposal_summary: "Hang two doors",
    estimated_measurements: [], specified_materials: [],
    guardrails: { trip_count: "one_trip", difficult_access: false, old_house_risk: false, requires_drying_or_curing: false, coordination_required: false, finish_expectation: "clean" },
  };
}

const CATALOG = [
  { match: /FROM price_book/, rows: [{ id: "pb-1005", code: "1005", name: "Door slab replacement" }] },
  { match: /FROM scope_templates/, rows: [] },
  { match: /FROM trades/, rows: [] },
  { match: /FROM business_pricing_settings/, rows: [{ labor_billing_cents_per_hour: 11500 }] },
  {
    match: /FROM service_materials/,
    rows: [{ id: "m1", category: "doors", material_name: "Hinges", description: null, quantity_type: "flat", scope_component_key: null, quantity_multiplier: 1, waste_factor: 0, unit: "set", unit_cost_cents: 1500, store_section: null, sort_order: 0, is_optional: false, is_consumable: false, condition_factor_key: null, quantity_flat: 1, price_book_id: null }],
  },
];

describe("draft_estimate", () => {
  beforeEach(() => draftEstimate.mockReset());

  it("drafts through ai-fsm's estimator and prices each service with the route's code", async () => {
    draftEstimate.mockResolvedValue(draft([service({})]));
    const { exec, calls } = makeExec(CATALOG);

    const result = (await run(exec, TEST_SESSION, { description: "Replace two slab doors" })) as {
      services: Array<{ code: string; price: { cents: number }; materials: { cents: number }; labor_hours_typical: number | null }>;
      total: { cents: number };
      proposal_summary: string;
    };

    expect(draftEstimate.mock.calls[0][0]).toBe("Replace two slab doors");
    expect(result.services[0]).toMatchObject({ code: "1005", price: { cents: 25000 }, materials: { cents: 1500 }, labor_hours_typical: 1.5 });
    expect(result.total.cents).toBe(26500);
    expect(result.proposal_summary).toBe("Hang two doors");
    expect(calls.every((c) => /^\s*SELECT/i.test(c.text))).toBe(true);
  });

  it("adds the job's context only when a job_id is given, scoped to the caller's account", async () => {
    draftEstimate.mockResolvedValue(draft([]));
    const JOB = "33333333-3333-3333-3333-333333333333";
    const { exec, calls } = makeExec([
      ...CATALOG,
      { match: /FROM jobs j WHERE/, rows: [{ title: "Doors at the cottage", notes: null, client_id: "c1", property_id: null }] },
      { match: /FROM estimates e JOIN jobs/, rows: [] },
    ]);

    await run(exec, TEST_SESSION, { description: "two doors", job_id: JOB });

    expect(draftEstimate.mock.calls[0][4]).toContain("Job: Doors at the cottage");
    expect(calls.find((c) => /FROM jobs j WHERE/.test(c.text))?.params).toEqual([JOB, TEST_SESSION.accountId]);
  });

  it("charges no materials for a service the price book marks as needing none", async () => {
    draftEstimate.mockResolvedValue(draft([service({})]));
    const { exec } = makeExec([
      { match: /FROM price_book/, rows: [{ id: "pb-1005", code: "1005", name: "Door slab replacement", requires_materials: false }] },
      ...CATALOG.slice(1),
    ]);

    const result = (await run(exec, TEST_SESSION, { description: "Replace two slab doors" })) as {
      services: Array<{ materials: { cents: number } }>;
      total: { cents: number };
    };

    expect(result.services[0].materials.cents).toBe(0);
    expect(result.total.cents).toBe(25000);
  });

  it("adds named products with a price to the total, as the estimate screen does", async () => {
    const faucet = { name: "Moen faucet", sku: null, coverage_per_unit: null, unit_label: "each", unit_cost_cents: 18900, quantity_needed: 1, waste_factor: 1, units_to_order: 2, store_section: "Plumbing", service_code: "1005", notes: null };
    const unpriced = { ...faucet, name: "Supply lines", unit_cost_cents: null };
    draftEstimate.mockResolvedValue({ ...draft([service({})]), specified_materials: [faucet, unpriced] });
    const { exec } = makeExec(CATALOG);

    const result = (await run(exec, TEST_SESSION, { description: "Two Moen faucets" })) as {
      named_products: Array<{ name: string; units: number; cost: { cents: number } }>;
      total: { cents: number };
    };

    expect(result.named_products).toEqual([{ name: "Moen faucet", units: 2, unit_label: "each", cost: { cents: 37800, formatted: expect.any(String) } }]);
    expect(result.total.cents).toBe(25000 + 1500 + 37800);
  });

  it("prices an hourly service at the account's billing rate, rounded up to the quarter hour, one hour minimum", async () => {
    const hourly = (hours: number | string) =>
      service({ service_code: "1018", service_id: "pb-1018", service_name: "General repair — hourly", service_category: "general_repairs", unit_type: "per_hour", base_price_cents: 9999, scope_values: { hours } });
    draftEstimate.mockResolvedValue(draft([hourly(1.1), hourly(0.5), hourly("2")]));
    const { exec, calls } = makeExec([{ match: /FROM price_book/, rows: [{ id: "pb-1018", code: "1018", requires_materials: false }] }, ...CATALOG.slice(1)]);

    const result = (await run(exec, TEST_SESSION, { description: "Patch the gazebo roof" })) as {
      services: Array<{ price: { cents: number }; labor_hours_typical: number | null }>;
    };

    expect(result.services.map((s) => s.price.cents)).toEqual([14375, 11500, 23000]); // 1.25 h, 1 h minimum, 2 h
    expect(result.services.map((s) => s.labor_hours_typical)).toEqual([1.25, 1, 2]);
    expect(calls.find((c) => /FROM business_pricing_settings/.test(c.text))?.params).toEqual([TEST_SESSION.accountId]);
  });

  it("says plainly when the estimator returns nothing", async () => {
    draftEstimate.mockResolvedValue(null);
    const { exec } = makeExec(CATALOG);
    await expect(run(exec, TEST_SESSION, { description: "x" })).rejects.toThrow(/estimator/i);
  });
});
