import { z } from "zod";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";
import { runAiDraft } from "../../estimates/ai-draft-run";

const inputShape = {
  description: z.string().min(1).max(5000).describe("The job in plain words: what to do, how many, where, any condition notes."),
  job_id: z.string().uuid().optional().describe("Optional ai-fsm job, to add its title, notes, property and the customer's recent estimates."),
};
const schema = z.object(inputShape);

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { description, job_id } = schema.parse(input);
  const { draft, shopping_list } = await runAiDraft(exec, ctx.accountId, description, job_id, ctx.traceId);
  if (!draft) throw new ToolUserError("ai-fsm's estimator returned no draft (it may be unavailable). Try again, or build the estimate in ai-fsm.");
  const services = draft.services.map((s) => {
    const price = s.adjusted_price_cents ?? s.base_price_cents;
    const materials = s.material_total_cents ?? 0;
    return {
      code: s.service_code,
      name: s.service_name,
      category: s.service_category,
      unit_type: s.unit_type,
      scope_values: s.scope_values,
      complexity_factors: s.complexity_factor_keys,
      price: money(price),
      materials: money(materials),
      labor_hours_typical: s.labor_hours_typical ?? s.default_labor_hours ?? null,
      reasons: s.detection_reasons,
    };
  });
  // Products named in the description, with a price: the estimate screen adds each
  // as its own material line (units to order × unit cost); unpriced ones are skipped.
  const named_products = (draft.specified_materials ?? []).flatMap((m) =>
    m.unit_cost_cents ? [{ name: m.name, units: m.units_to_order, unit_label: m.unit_label, cost: money(m.units_to_order * m.unit_cost_cents) }] : [],
  );
  return {
    total: money(
      services.reduce((sum, s) => sum + s.price.cents + s.materials.cents, 0) +
        named_products.reduce((sum, p) => sum + p.cost.cents, 0),
    ),
    services,
    named_products,
    proposal_summary: draft.proposal_summary,
    confidence: draft.confidence,
    confidence_notes: draft.confidence_notes,
    notes: draft.notes,
    schedule_notes: draft.schedule_notes,
    guardrails: draft.guardrails,
    estimated_measurements: draft.estimated_measurements,
    shopping_list,
  };
}

const tool: ToolModule = {
  name: "draft_estimate",
  title: "Draft an estimate with ai-fsm's estimator",
  description:
    "Turn a job description into a priced draft using ai-fsm's own estimator: it picks price-book services and fills their scope, then ai-fsm's code prices each one (unit counts, scope modifiers, materials). Returns services, products named in the description, the total, confidence and assumptions. Saves nothing; to save, pass the services' codes to create_draft_estimate. Takes up to a minute.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
