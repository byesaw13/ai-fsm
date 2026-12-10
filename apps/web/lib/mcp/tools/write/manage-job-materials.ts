import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const STATUSES = ["needed", "purchased", "on_truck", "not_needed"] as const;

const inputShape = {
  job_id: z.string().uuid(),
  action: z
    .enum(["list", "add", "update", "remove", "seed_from_estimate"])
    .describe("list the buy list; add, update or remove one line; seed_from_estimate fills it from the job's approved estimate"),
  line_id: z.string().uuid().optional().describe("For update and remove (from list)"),
  name: z.string().trim().min(1).max(500).optional().describe("For add (required) or update"),
  quantity: z.number().positive().max(100000).optional(),
  unit_label: z.string().trim().max(50).optional().describe("e.g. 'sheets', 'lf'"),
  store_section: z.string().trim().max(100).optional(),
  supplier: z.string().trim().min(1).max(100).optional(),
  status: z.enum(STATUSES).optional().describe("needed, purchased, on_truck or not_needed"),
  notes: z.string().trim().max(2000).optional(),
  reseed: z.boolean().default(false).describe("seed_from_estimate: replace lines seeded before"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const base = `/api/v1/jobs/${a.job_id}/materials`;
  const fields = {
    name: a.name, quantity: a.quantity, unit_label: a.unit_label, store_section: a.store_section,
    supplier: a.supplier, status: a.status, notes: a.notes,
  };
  const given = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));

  switch (a.action) {
    case "list": {
      const { json } = await callRoute(ctx, "GET", base);
      const d = (json as { data: { lines: unknown[]; seeded_at: string | null } }).data;
      return { job_id: a.job_id, count: d.lines.length, lines: d.lines, seeded_at: d.seeded_at };
    }
    case "add": {
      if (!a.name) throw new ToolUserError("add needs a name");
      const { supplier, ...create } = given;
      const { json } = await callRoute(ctx, "POST", base, create);
      const line = (json as { data: { id: string } }).data;
      if (supplier) await callRoute(ctx, "PATCH", `${base}/${line.id}`, { supplier });
      return { job_id: a.job_id, added: { ...line, ...(supplier ? { supplier } : {}) } };
    }
    case "update": {
      if (!a.line_id) throw new ToolUserError("update needs a line_id");
      if (Object.keys(given).length === 0) throw new ToolUserError("Nothing to change");
      const { json } = await callRoute(ctx, "PATCH", `${base}/${a.line_id}`, given);
      return { job_id: a.job_id, updated: (json as { data: unknown }).data };
    }
    case "remove": {
      if (!a.line_id) throw new ToolUserError("remove needs a line_id");
      await callRoute(ctx, "DELETE", `${base}/${a.line_id}`);
      return { job_id: a.job_id, removed: a.line_id };
    }
    case "seed_from_estimate": {
      const { json } = await callRoute(ctx, "POST", base, { action: a.reseed ? "reseed" : "seed" });
      return { job_id: a.job_id, ...(json as { data: object }).data };
    }
  }
}

const tool: WriteToolModule = {
  kind: "write",
  name: "manage_job_materials",
  title: "Job buy list",
  description:
    "A job's materials buy list: list it, add, update (quantity, status needed/purchased/on_truck/not_needed, supplier, notes) or remove a line, or fill it from the job's approved estimate. This is the shopping plan, not cost; expenses record what was spent. Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: [
    "GET /api/v1/jobs/:id/materials",
    "POST /api/v1/jobs/:id/materials",
    "PATCH /api/v1/jobs/:id/materials/:lineId",
    "DELETE /api/v1/jobs/:id/materials/:lineId",
  ],
  run,
};

export default tool;
