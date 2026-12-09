import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";

const inputShape = {
  open: z.boolean().default(true).describe("Only unresolved commitments (default true); false returns resolved ones too"),
  due_before: z.string().optional().describe("Only commitments due before this ISO 8601 datetime"),
  limit: z.number().int().min(1).max(200).default(100).describe("Max results (1-200, default 100)"),
};
const schema = z.object({
  ...inputShape,
  due_before: z.string().datetime({ offset: true }).optional(),
});

type Row = {
  id: string;
  title: string;
  due_at: string | Date | null;
  entity_type: string;
  entity_id: string | null;
  notes: string | null;
  created_at: string | Date;
  resolved_at: string | Date | null;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { open, due_before, limit } = schema.parse(input ?? {});
  const { rows } = await exec.query<Row>(
    `SELECT id, title, due_at, entity_type, entity_id, notes, created_at, resolved_at
       FROM action_items
      WHERE account_id = $1
        AND action_type = 'commitment'
        AND ($2::boolean = false OR resolved_at IS NULL)
        AND ($3::timestamptz IS NULL OR due_at < $3)
      ORDER BY due_at ASC NULLS LAST, created_at ASC
      LIMIT $4`,
    [ctx.accountId, open, due_before ?? null, limit],
  );
  const commitments = rows.map((r) => ({
    id: r.id,
    title: r.title,
    due_at: r.due_at,
    entity_type: r.entity_type,
    entity_id: r.entity_id,
    notes: r.notes,
    created_at: r.created_at,
    resolved_at: r.resolved_at,
  }));
  return { count: commitments.length, commitments };
}

const tool: ToolModule = {
  name: "list_commitments",
  title: "Owner commitments",
  description:
    "List the commitments the owner has recorded (action items of type commitment), soonest due first. Open ones by default; set open=false to include resolved ones. due_before limits to those due before a datetime.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
