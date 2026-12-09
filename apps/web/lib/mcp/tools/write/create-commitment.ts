import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  title: z.string().describe("What was promised, e.g. 'Call Sarah back' (1-200 characters)"),
  due_at: z.string().optional().describe("When it is due, ISO 8601 datetime with offset (e.g. 2026-12-11T14:00:00-05:00)"),
  entity_type: z
    .enum(["client", "property", "visit", "job", "estimate", "invoice", "booking_request", "none"])
    .optional()
    .describe("What the commitment is about (default none)"),
  entity_id: z.string().uuid().optional().describe("UUID of that entity; required unless entity_type is none"),
  notes: z.string().optional().describe("Extra detail, up to 2000 characters"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const body = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/action-items", body);
  const item = (json as { data: Record<string, unknown> }).data;
  return {
    commitment_id: item.id,
    title: item.title,
    due_at: item.due_at,
    entity_type: item.entity_type,
    entity_id: item.entity_id,
    created_at: item.created_at,
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_commitment",
  title: "Record owner commitment",
  description:
    "Record something the owner has committed to do (e.g. 'call Sarah back Thursday') so later runs can check follow-through. Audit logged. Internal only; nothing is sent to anyone.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/action-items"],
  run,
};

export default tool;
