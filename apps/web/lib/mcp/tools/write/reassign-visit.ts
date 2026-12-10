import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  visit_id: z.string().uuid(),
  job_id: z.string().uuid().optional().describe("The job this visit really belonged to (its customer and property follow)"),
  work_order_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Standard and punch-list visits must sit on a work order of their job: left out on a move, the new job's only open work order is used; pass one when it has several. Other visit types have none"),
  arrived_at: z.string().datetime({ offset: true }).optional().describe("Actual arrival (ISO with offset), e.g. from get_vehicle_history"),
  departed_at: z.string().datetime({ offset: true }).optional().describe("Actual departure; completed visits only"),
  reason: z.string().trim().min(3).max(500).describe("Why, for the audit log, e.g. 'van stop 8:12-11:40 at 12 Elm St'"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { visit_id, ...rest } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/visits/${visit_id}/reassign`, rest);
  const d = (json as { data: { changes: Record<string, unknown>; other_customer: boolean; left_unchanged: Record<string, number> } }).data;
  const l = d.left_unchanged;
  const notes = [
    ...(d.other_customer ? ["The visit now belongs to a different customer."] : []),
    ...(l.invoices_other_job ? [`${l.invoices_other_job} invoice(s) made from this visit stay on their own job and customer; nothing on them changed.`] : []),
    ...(l.time_entries ? [`${l.time_entries} time entr${l.time_entries === 1 ? "y" : "ies"} on this visit keep their own clock times; correct those in the day review if needed.`] : []),
  ];
  return { ...d, ...(Object.keys(d.changes).length === 0 ? { note: "Already recorded that way; nothing changed." } : {}), ...(notes.length ? { notes } : {}) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "reassign_visit",
  title: "Correct a past visit",
  description:
    "Correct a past visit's record: move it to the job it really belonged to (its customer and property follow), fix its work order, and/or set its actual arrival and departure (use get_vehicle_history to find them). Only the visit changes: invoices made from it, payments, time entries, mileage and messages stay exactly as they are, and the result says what still points elsewhere. Its status is not changed and nothing is sent. A reason is required and audit logged.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/visits/:id/reassign"],
  run,
};

export default tool;
