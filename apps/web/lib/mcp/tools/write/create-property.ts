import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { ToolUserError } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  client_id: z.string().uuid().describe("The customer this property belongs to or is handled by (their main contact for it)"),
  client_role: z
    .enum(["owner", "realtor", "property_manager"])
    .default("owner")
    .describe("How that customer relates to the property: owner (default), realtor (e.g. selling it) or property_manager"),
  address: z.string().trim().min(1).max(500).describe("Street address with unit, e.g. '30 Kendall Pond Rd #52'"),
  city: z.string().trim().max(100).optional().describe("Town; leave out rather than guess"),
  state: z.string().trim().max(100).optional(),
  zip: z.string().trim().max(20).optional(),
  name: z.string().trim().max(255).optional().describe("Short label, e.g. 'Mobile home for sale'"),
  notes: z.string().trim().max(4000).optional(),
  owner_name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe("When the customer is not the owner (e.g. a realtor's seller): the owner's name, saved on the property only"),
  owner_phone: z.string().trim().max(50).optional(),
  owner_email: z.string().trim().email().optional(),
};
const schema = z
  .object(inputShape)
  .refine((a) => !(a.client_role === "owner" && a.owner_name), {
    message: "owner_name is for a property whose owner is not this customer; with client_role owner, leave it out",
  })
  .refine((a) => a.owner_name || (!a.owner_phone && !a.owner_email), {
    message: "owner_phone and owner_email need owner_name",
  });

/** Lowercase, no punctuation, single spaces: "30 Kendall Pond #52" equals "30 kendall pond  52". */
export function sameAddress(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return norm(a) === norm(b);
}

/** Both known and different (case and spacing ignored); a missing value never conflicts. */
function conflicts(a: unknown, b: string | undefined): boolean {
  const norm = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/\s+/g, " ").trim() : "");
  return !!norm(a) && !!norm(b) && norm(a) !== norm(b);
}

/** Same street and no conflicting town, state or zip. */
export function sameProperty(
  existing: Record<string, unknown>,
  args: { address: string; city?: string; state?: string; zip?: string },
): boolean {
  return (
    sameAddress(String(existing.address ?? ""), args.address) &&
    !conflicts(existing.city, args.city) &&
    !conflicts(existing.state, args.state) &&
    !conflicts(existing.zip, args.zip)
  );
}

type Contact = { contact_id: unknown; role: unknown; name: string };

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);

  const { json: listed } = await callRoute(
    ctx,
    "GET",
    `/api/v1/properties?client_id=${encodeURIComponent(args.client_id)}&limit=200`,
  );
  const existing = (listed as { data: Array<Record<string, unknown>> }).data.find((p) => sameProperty(p, args));
  if (existing) {
    return {
      property_id: existing.id,
      address: existing.address,
      city: existing.city ?? null,
      client_id: args.client_id,
      already_existed: true,
      note: "This customer already has a property at that address; nothing new was created.",
    };
  }

  const { json } = await callRoute(ctx, "POST", "/api/v1/properties", {
    client_id: args.client_id,
    name: args.name,
    address: args.address,
    city: args.city,
    state: args.state,
    zip: args.zip,
    notes: args.notes,
  });
  const property = (json as { data: Record<string, unknown> }).data;
  const pid = String(property.id);

  const contacts: Contact[] = [];
  const addContact = async (body: Record<string, unknown>, name: string) => {
    try {
      const { json: c } = await callRoute(ctx, "POST", `/api/v1/properties/${pid}/contacts`, body);
      const row = (c as { data: Record<string, unknown> }).data;
      contacts.push({ contact_id: row.id, role: row.role, name });
    } catch (err) {
      throw new ToolUserError(
        `Property ${pid} was created, but saving the ${String(body.role)} contact failed: ${(err as Error).message}`,
      );
    }
  };
  await addContact({ client_id: args.client_id, role: args.client_role }, "customer");
  if (args.owner_name) {
    await addContact(
      { external_name: args.owner_name, external_phone: args.owner_phone, external_email: args.owner_email, role: "owner" },
      args.owner_name,
    );
  }

  return {
    property_id: pid,
    address: property.address,
    city: property.city ?? null,
    client_id: args.client_id,
    already_existed: false,
    contacts,
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_property",
  title: "Create property",
  description:
    "Add a property for a customer, with that customer's role (owner, realtor or property manager) and, when the customer is not the owner, the owner's name. Needed before an invoice or estimate can be realtor-sponsored (then use update_invoice with property_id). Returns the existing property instead if this customer already has one at the same address (and no different town, state or zip). Audit logged; nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["GET /api/v1/properties", "POST /api/v1/properties", "POST /api/v1/properties/:id/contacts"],
  run,
};

export default tool;
