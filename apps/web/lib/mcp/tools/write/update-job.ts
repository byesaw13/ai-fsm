import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";

const inputShape = {
  job_id: z.string().uuid(),
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().min(1).max(5000).optional(),
  property_id: z.string().uuid().optional().describe("Link the job to this property (links a job to a property)"),
};
const schema = z.object(inputShape);
const FIELDS = ["title", "description", "property_id"] as const;

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const before = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Record<string, unknown>>(
      `SELECT j.title, j.description, j.property_id, j.client_id,
              (SELECT p.client_id FROM properties p WHERE p.id = $3 AND p.account_id = j.account_id) AS property_client_id,
              (SELECT p.id FROM properties p WHERE p.id = $3 AND p.account_id = j.account_id) AS property_found
         FROM jobs j WHERE j.id = $1 AND j.account_id = $2`,
      [args.job_id, ctx.accountId, args.property_id ?? null],
    );
    return rows[0];
  });
  if (!before) throw new ToolUserError("Job not found");
  if (args.property_id && !before.property_found) throw new ToolUserError("Property not found");

  const patch: Record<string, unknown> = {};
  for (const f of FIELDS) if (args[f] !== undefined && args[f] !== before[f]) patch[f] = args[f];
  if (Object.keys(patch).length === 0) return { job_id: args.job_id, changed: [] };

  const { json } = await callRoute(ctx, "PATCH", `/api/v1/jobs/${args.job_id}`, patch);
  const after = (json as { data: Record<string, unknown> }).data;
  return {
    job_id: args.job_id,
    changed: Object.keys(patch).map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null })),
    ...(args.property_id && before.property_client_id && before.property_client_id !== before.client_id
      ? { note: "That property is filed under a different customer; check this is the right one." }
      : {}),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_job",
  title: "Update job",
  description:
    "Change a job's title or description, or link it to a property. Only the fields given change. Returns each change as from and to. For status use change_job_status; to retire a job use archive_job or merge_jobs. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/jobs/:id"],
  run,
};

export default tool;
