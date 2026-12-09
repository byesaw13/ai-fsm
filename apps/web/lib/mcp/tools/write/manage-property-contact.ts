import { z } from "zod";
import { ToolUserError, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { PROPERTY_CONTACT_ROLES } from "../../../properties/contacts";
import { withReadOnlySession } from "../../read-session";

const inputShape = {
  property_id: z.string().uuid(),
  action: z.enum(["add", "update", "remove"]),
  contact_id: z.string().uuid().optional().describe("For update and remove; leave out to pick the one contact with this role"),
  role: z.enum(PROPERTY_CONTACT_ROLES).optional().describe("Required for add and update"),
  client_id: z.string().uuid().optional().describe("A customer on file; or give external_name instead"),
  external_name: z.string().trim().min(1).max(255).optional().describe("Someone not on file, e.g. the seller"),
  external_phone: z.string().trim().max(50).optional(),
  external_email: z.string().trim().email().optional(),
  notes: z.string().trim().max(2000).optional(),
};
const schema = z.object(inputShape);

/** The one contact on the property with this role; otherwise a refusal listing the contacts. */
async function contactByRole(ctx: Session, propertyId: string, role: string | undefined): Promise<string> {
  const rows = await withReadOnlySession(ctx, async (exec) => {
    const r = await exec.query<{ id: string; role: string; name: string }>(
      `SELECT pc.id, pc.role, COALESCE(c.name, pc.external_name, '?') AS name
         FROM property_contacts pc LEFT JOIN clients c ON c.id = pc.client_id AND c.account_id = pc.account_id
        WHERE pc.property_id = $1 AND pc.account_id = $2
        ORDER BY pc.role, name`,
      [propertyId, ctx.accountId],
    );
    return r.rows;
  });
  const matches = role ? rows.filter((r) => r.role === role) : rows;
  if (matches.length === 1) return matches[0].id;
  const list = rows.map((r) => `${r.name} (${r.role}, ${r.id})`).join("; ") || "none";
  throw new ToolUserError(`Give contact_id; this property's contacts: ${list}`);
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const base = `/api/v1/properties/${a.property_id}/contacts`;
  const contactId = a.action === "add" ? undefined : (a.contact_id ?? (await contactByRole(ctx, a.property_id, a.role)));
  if (a.action === "remove") {
    await callRoute(ctx, "DELETE", `${base}/${contactId}`);
    return { property_id: a.property_id, contact_id: contactId, removed: true };
  }
  if (!a.role) throw new ToolUserError(`${a.action} needs role`);
  if (!a.client_id === !a.external_name) throw new ToolUserError("Give either client_id or external_name");
  const body = {
    role: a.role,
    client_id: a.client_id ?? null,
    external_name: a.external_name ?? null,
    external_phone: a.external_phone ?? null,
    external_email: a.external_email ?? null,
    notes: a.notes ?? null,
  };
  const { json } =
    a.action === "add"
      ? await callRoute(ctx, "POST", base, body)
      : await callRoute(ctx, "PATCH", `${base}/${contactId}`, body);
  const row = (json as { data: Record<string, unknown> }).data;
  return { property_id: a.property_id, contact_id: row.id, role: row.role, action: a.action };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "manage_property_contact",
  title: "Property contacts",
  description:
    "Add, update or remove a person on a property: a customer on file (client_id) or someone not on file (external_name, phone, email), with their role (owner, realtor, beneficiary, property manager, tenant, other). Update replaces that contact's details. Removing only unlinks them from the property. Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: [
    "POST /api/v1/properties/:id/contacts",
    "PATCH /api/v1/properties/:id/contacts/:contactId",
    "DELETE /api/v1/properties/:id/contacts/:contactId",
  ],
  run,
};

export default tool;
