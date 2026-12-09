import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";

const inputShape = {
  property_id: z.string().uuid(),
  limit: z.number().int().min(1).max(200).default(50),
};
const schema = z.object(inputShape);

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { property_id, limit } = schema.parse(input);
  const { rows } = await exec.query(
    `SELECT id, source, body, pinned, visit_id, created_at
       FROM property_notes
      WHERE property_id = $1 AND account_id = $2
      ORDER BY pinned DESC, created_at DESC
      LIMIT $3`,
    [property_id, ctx.accountId, limit],
  );
  return { count: rows.length, notes: rows };
}

const tool: ToolModule = {
  name: "list_property_notes",
  title: "Property notes",
  description: "List a property's notes, pinned first, then newest first (office notes, visit notes and Claude's notes).",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
