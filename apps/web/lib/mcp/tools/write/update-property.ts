import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";

const inputShape = {
  property_id: z.string().uuid(),
  name: z.string().trim().min(1).max(255).optional().describe("Short label, e.g. 'Mobile home for sale'"),
  address: z.string().trim().min(1).max(500).optional().describe("Street address with unit"),
  city: z.string().trim().min(1).max(100).optional().describe("Town; leave out rather than guess"),
  state: z.string().trim().min(1).max(100).optional(),
  zip: z.string().trim().min(1).max(20).optional(),
};
const schema = z.object(inputShape);
const FIELDS = ["name", "address", "city", "state", "zip"] as const;

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const before = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Record<string, unknown>>(
      `SELECT name, address, city, state, zip FROM properties WHERE id = $1 AND account_id = $2`,
      [args.property_id, ctx.accountId],
    );
    return rows[0];
  });
  if (!before) throw new ToolUserError("Property not found");
  const patch: Record<string, unknown> = {};
  for (const f of FIELDS) if (args[f] !== undefined && args[f] !== before[f]) patch[f] = args[f];
  if (Object.keys(patch).length === 0) return { property_id: args.property_id, changed: [] };
  const { json } = await callRoute(ctx, "PATCH", `/api/v1/properties/${args.property_id}`, patch);
  const after = (json as { data: Record<string, unknown> }).data;
  return {
    property_id: args.property_id,
    changed: Object.keys(patch).map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null })),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_property",
  title: "Update property",
  description:
    "Change a property's label, street address, town, state or zip. Only the fields given change; nothing is blanked. Returns each change as from and to. Office notes go through add_note. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["PATCH /api/v1/properties/:id"],
  run,
};

export default tool;
