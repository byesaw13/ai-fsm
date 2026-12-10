import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { woChecklist, woChecklistSchema, woMaterials, woMaterialSchema } from "./work-order-common";

const inputShape = {
  work_order_id: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  scope: z.string().trim().max(5000).optional(),
  site_notes: z.string().trim().max(2000).optional(),
  safety_notes: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(2000).optional(),
  status: z.enum(["draft", "ready", "cancelled"]).optional().describe("Completed is complete_work_order; scheduled and dispatched follow its visits"),
  job_id: z.string().uuid().optional().describe("Link it to this job (same customer)"),
  property_id: z.string().uuid().optional(),
  add_checklist: z.array(woChecklistSchema).max(50).optional().describe("Checklist items to add"),
  materials: z.array(woMaterialSchema).max(100).optional().describe("Replaces the whole materials list"),
};
const schema = z.object(inputShape);
const FIELDS = ["title", "scope", "site_notes", "safety_notes", "notes", "status", "job_id", "property_id"] as const;

type Criterion = { id: string; label: string; required: boolean; completed: boolean };

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const before = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Record<string, unknown>>(
      `SELECT title, scope, site_notes, safety_notes, notes, status, job_id, property_id
         FROM work_orders WHERE id = $1 AND account_id = $2`,
      [a.work_order_id, ctx.accountId],
    );
    if (!rows[0]) return undefined;
    // The checklist lives in work_order_tasks; the route keeps rows whose uuid it is sent
    // (with their completion) and inserts the rest, so send every task as it stands.
    const tasks = await exec.query<Criterion>(
      `SELECT id, label, required, completed FROM work_order_tasks
        WHERE work_order_id = $1 AND account_id = $2 ORDER BY sort_order, created_at`,
      [a.work_order_id, ctx.accountId],
    );
    return { ...rows[0], tasks: tasks.rows } as Record<string, unknown> & { tasks: Criterion[] };
  });
  if (!before) throw new ToolUserError("Work order not found");
  if (before.status === "completed") throw new ToolUserError("This work order is completed; it can't be edited");

  const patch: Record<string, unknown> = {};
  for (const f of FIELDS) if (a[f] !== undefined && a[f] !== before[f]) patch[f] = a[f];
  if (a.add_checklist?.length) {
    const existing = before.tasks;
    patch.completion_criteria = [...existing, ...woChecklist(a.add_checklist, new Set(existing.map((c) => c.id)))];
  }
  if (a.materials) patch.materials = woMaterials(a.materials);
  if (Object.keys(patch).length === 0) return { work_order_id: a.work_order_id, changed: [] };

  await callRoute(ctx, "PATCH", `/api/v1/work-orders/${a.work_order_id}`, patch);
  return {
    work_order_id: a.work_order_id,
    changed: Object.keys(patch).map((field) =>
      field === "materials" || field === "completion_criteria"
        ? { field, to: field === "materials" ? `${a.materials!.length} lines` : `${a.add_checklist!.length} items added` }
        : { field, from: before[field] ?? null, to: patch[field] },
    ),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_work_order",
  title: "Update work order",
  description:
    "Edit a work order: title, scope, notes, status (draft, ready or cancelled), its job or property, add checklist items, or replace its materials. Only the fields given change; returns each change. Completed work orders can't be edited. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/work-orders/:id"],
  run,
};

export default tool;
