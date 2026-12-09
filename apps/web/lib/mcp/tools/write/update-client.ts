import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { ToolUserError } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  client_id: z.string().uuid().describe("The customer to change (from search_clients)"),
  name: z.string().trim().min(1).max(255).optional(),
  client_type: z.enum(["homeowner", "realtor"]).optional(),
  company_name: z.string().trim().min(1).max(255).optional().describe("Company or brokerage"),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(1).max(50).optional().describe("Main phone; texts go here"),
  address_line1: z.string().trim().min(1).max(500).optional().describe("Mailing or billing street address"),
  city: z.string().trim().min(1).max(100).optional(),
  state: z.string().trim().min(1).max(100).optional(),
  zip: z.string().trim().min(1).max(20).optional(),
  add_to_notes: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe("Text added on a new line at the end of the customer's notes; existing notes are kept"),
};
const schema = z.object(inputShape);

const FIELDS = ["name", "company_name", "email", "phone", "address_line1", "city", "state", "zip"] as const;

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const { json: got } = await callRoute(ctx, "GET", `/api/v1/clients/${args.client_id}`);
  const before = (got as { data: Record<string, unknown> }).data;

  const patch: Record<string, unknown> = {};
  for (const f of FIELDS) if (args[f] !== undefined && args[f] !== before[f]) patch[f] = args[f];
  if (args.client_type !== undefined) {
    const type = args.client_type === "realtor" ? "realtor" : "standard";
    if (type !== before.relationship_type) patch.relationship_type = type;
  }
  if (args.add_to_notes) {
    const old = typeof before.notes === "string" ? before.notes.trim() : "";
    const notes = old ? `${old}\n${args.add_to_notes}` : args.add_to_notes;
    if (notes.length > 5000) throw new ToolUserError("The customer's notes would pass 5000 characters; shorten the text to add");
    patch.notes = notes;
  }
  if (Object.keys(patch).length === 0) {
    return { client_id: args.client_id, changed: [], note: "Nothing to change; the customer already has these values." };
  }

  const { json } = await callRoute(ctx, "PATCH", `/api/v1/clients/${args.client_id}`, patch);
  const after = (json as { data: Record<string, unknown> }).data;
  const show = (k: string, row: Record<string, unknown>) =>
    k === "relationship_type" ? (row[k] === "realtor" ? "realtor" : "homeowner") : (row[k] ?? null);
  return {
    client_id: args.client_id,
    name: after.name,
    changed: Object.keys(patch).map((k) => ({
      field: k === "relationship_type" ? "client_type" : k,
      ...(k === "notes" ? { added: args.add_to_notes } : { from: show(k, before), to: show(k, after) }),
    })),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_client",
  title: "Update customer",
  description:
    "Change an existing customer's name, type (homeowner or realtor), company, email, phone or mailing address, or add a line to their notes. Only the fields given change; nothing is blanked and existing notes are kept. Travel and pricing terms are not changed here. Returns each change as from and to. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/clients/:id", "PATCH /api/v1/clients/:id"],
  run,
};

export default tool;
