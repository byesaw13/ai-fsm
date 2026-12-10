import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { clientRevision } from "../../../approvals/revision";

const inputShape = { client_id: z.string().uuid() };
const schema = z.object(inputShape);

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { client_id } = schema.parse(input);
  const c = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<{ name: string; phone: string | null; email: string | null; jobs: number; estimates: number; invoices: number; properties: number; contacts: number; work_orders: number; messages: number }>(
      `SELECT c.name, c.phone, c.email,
              (SELECT count(*) FROM jobs WHERE client_id = c.id)::int AS jobs,
              (SELECT count(*) FROM estimates WHERE client_id = c.id)::int AS estimates,
              (SELECT count(*) FROM invoices WHERE client_id = c.id)::int AS invoices,
              (SELECT count(*) FROM properties WHERE client_id = c.id)::int AS properties,
              (SELECT count(*) FROM property_contacts WHERE client_id = c.id)::int AS contacts,
              (SELECT count(*) FROM work_orders WHERE client_id = c.id)::int AS work_orders,
              (SELECT count(*) FROM communications_log WHERE client_id = c.id)::int AS messages
         FROM clients c WHERE c.id = $1 AND c.account_id = $2`,
      [client_id, ctx.accountId],
    );
    return rows[0];
  });
  if (!c) throw new ToolUserError("Customer not found");
  const has = [
    c.jobs && `${c.jobs} job(s)`,
    c.estimates && `${c.estimates} estimate(s)`,
    c.invoices && `${c.invoices} invoice(s)`,
    c.properties && `${c.properties} propert${c.properties === 1 ? "y" : "ies"}`,
    c.contacts && `${c.contacts} property contact link(s)`,
    c.work_orders && `${c.work_orders} work order(s)`,
    c.messages && `${c.messages} message(s)`,
  ].filter(Boolean);
  if (has.length) throw new ToolUserError(`${c.name} still has ${has.join(", ")}; only an empty customer record can be deleted`);
  return {
    title: `Delete customer: ${c.name}`,
    body: `${[c.phone, c.email].filter(Boolean).join(" · ") || "no contact details"} · no jobs or records · permanent`,
    entity_type: "client",
    entity_id: client_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { client_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => clientRevision(exec, ctx.accountId, client_id));
  if (revision === undefined) throw new ToolUserError("Customer not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { client_id } = schema.parse(input);
  await callRoute(ctx, "DELETE", `/api/v1/clients/${client_id}`, undefined, { expectedRevision: ctx.approvedRevision });
  return { client_id, deleted: true };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "delete_client",
  title: "Delete customer",
  description:
    "Permanently delete an empty customer record (no jobs, estimates, invoices, properties, work orders or messages), e.g. a duplicate or test entry. A customer with history can't be deleted. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["DELETE /api/v1/clients/:id"],
  risk: "delete",
  summarize,
  readRevision,
  run,
};

export default tool;
