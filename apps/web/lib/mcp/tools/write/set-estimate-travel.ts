import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  estimate_id: z.string().uuid(),
  charge_mode: z
    .enum(["include_in_labor", "separate_line", "waive", "custom"])
    .describe("How travel shows: folded into labor, its own line, waived, or a custom total"),
  custom_total_cents: z.number().int().min(0).optional().describe("Only for custom"),
  planned_visits: z.number().int().min(1).max(60).optional(),
  trip_direction: z.enum(["round_trip", "one_way"]).optional(),
  override_reason: z.string().trim().max(1000).optional().describe("Why, when waiving or setting a custom total"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/estimates/${estimate_id}/travel`, { ...body, recalculate: true });
  return (json as { data?: unknown }).data ?? json;
}

const tool: WriteToolModule = {
  kind: "write",
  name: "set_estimate_travel",
  title: "Estimate travel",
  description:
    "Recalculate and set travel on a draft estimate from the account's travel rules: fold it into labor, show it as its own line, waive it or set a custom total (say why). Waiving or discounting travel is the owner's call (rule 7): only do it when the owner asks. Approved estimates are locked. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/estimates/:id/travel"],
  run,
};

export default tool;
