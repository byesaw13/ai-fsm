import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { woChecklist, woChecklistSchema, woMaterials, woMaterialSchema } from "./work-order-common";

const inputShape = {
  client_id: z.string().uuid(),
  job_id: z.string().uuid().optional().describe("The job it plans; without one it stays a draft"),
  property_id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200),
  scope: z.string().trim().max(5000).optional().describe("What gets done, for the field"),
  site_notes: z.string().trim().max(2000).optional(),
  safety_notes: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(2000).optional(),
  checklist: z.array(woChecklistSchema).max(50).optional().describe("Completion checklist"),
  materials: z.array(woMaterialSchema).max(100).optional(),
  ready: z.boolean().default(false).describe("Mark it ready to schedule (needs a job); default draft"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const status = a.ready && a.job_id ? "ready" : "draft";
  const { json } = await callRoute(ctx, "POST", "/api/v1/work-orders", {
    client_id: a.client_id,
    job_id: a.job_id ?? null,
    property_id: a.property_id ?? null,
    title: a.title,
    scope: a.scope ?? null,
    site_notes: a.site_notes ?? null,
    safety_notes: a.safety_notes ?? null,
    notes: a.notes ?? null,
    status,
    completion_criteria: woChecklist(a.checklist ?? []),
    materials: woMaterials(a.materials ?? []),
  });
  return {
    work_order_id: (json as { data: { id: string } }).data.id,
    status,
    ...(a.ready && !a.job_id ? { note: "Left as a draft: a work order without a job can't be ready." } : {}),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_work_order",
  title: "Create work order",
  description:
    "Create a work order (the field plan for a job): title, scope, site and safety notes, a completion checklist and materials. Draft unless ready is true and it has a job. Book its field days with book_visit. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/work-orders"],
  run,
};

export default tool;
