import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  name: z.string().trim().min(1).max(255).describe("Customer name, e.g. 'Karen Cronin'"),
  client_type: z
    .enum(["homeowner", "realtor"])
    .default("homeowner")
    .describe("homeowner (default) or realtor; a realtor can pay for work at a seller's property"),
  company_name: z.string().trim().max(255).optional().describe("Company or brokerage"),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().max(50).optional().describe("Main phone; texts go here"),
  other_phones: z
    .array(z.string().trim().min(1).max(50))
    .max(5)
    .optional()
    .describe("Extra numbers; kept in the customer's notes (one phone field per customer)"),
  notes: z.string().trim().max(4000).optional(),
};
const schema = z.object(inputShape);

/** The customer's notes, with any extra phone numbers on their own line. */
export function clientNotes(notes: string | undefined, otherPhones: string[] | undefined): string | undefined {
  const parts = [notes, otherPhones?.length ? `Other phones: ${otherPhones.join(", ")}` : undefined].filter(
    (p): p is string => !!p,
  );
  return parts.length ? parts.join("\n") : undefined;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const args = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", "/api/v1/clients", {
    name: args.name,
    company_name: args.company_name,
    email: args.email,
    phone: args.phone,
    notes: clientNotes(args.notes, args.other_phones),
    relationship_type: args.client_type === "realtor" ? "realtor" : "standard",
  });
  const res = json as { data: Record<string, unknown>; matched?: boolean };
  const c = res.data;
  return {
    client_id: c.id,
    name: c.name,
    client_type: c.relationship_type === "realtor" ? "realtor" : "homeowner",
    company_name: c.company_name ?? null,
    phone: c.phone ?? null,
    email: c.email ?? null,
    already_existed: res.matched === true,
    ...(res.matched
      ? { note: "A customer with this phone or email was already on file; nothing new was created and nothing was changed." }
      : {}),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_client",
  title: "Create customer",
  description:
    "Add a customer: name, type (homeowner or realtor), company, email, phone, extra phones and notes. If a customer with the same phone or email exists, returns that one instead (already_existed). Audit logged; nothing is sent to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/clients"],
  run,
};

export default tool;
