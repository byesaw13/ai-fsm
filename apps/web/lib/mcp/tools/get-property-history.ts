import { z } from "zod";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";

const inputShape = {
  property_id: z.string().uuid().optional().describe("Property UUID"),
  client_id: z
    .string()
    .uuid()
    .optional()
    .describe("Customer UUID: returns the history of each of the customer's properties"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("Max rows per list (jobs, visits, estimates, invoices); 1-200, default 50"),
};
const schema = z.object(inputShape);

type PropertyRow = {
  id: string;
  client_id: string | null;
  client_name: string | null;
  name: string | null;
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  property_type: string | null;
  notes: string | null;
  created_at: string;
};
type JobRow = { id: string; title: string; status: string; created_at: string };
type VisitRow = {
  id: string;
  job_id: string;
  job_title: string;
  visit_type: string;
  status: string;
  scheduled_start: string;
  completed_at: string | null;
};
type EstimateRow = {
  id: string;
  estimate_number: string | null;
  status: string;
  total_cents: number;
  created_at: string;
};
type InvoiceRow = {
  id: string;
  invoice_number: string;
  status: string;
  total_cents: number;
  created_at: string;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { property_id, client_id, limit } = schema.parse(input);
  if (!property_id && !client_id) {
    throw new ToolUserError("Provide property_id or client_id");
  }
  const acct = ctx.accountId;

  const { rows: props } = await exec.query<PropertyRow>(
    `SELECT p.id, p.client_id, c.name AS client_name, p.name, p.address, p.city, p.state, p.zip,
            p.property_type, p.notes, p.created_at
       FROM properties p
       LEFT JOIN clients c ON c.id = p.client_id AND c.account_id = p.account_id
      WHERE p.account_id = $1
        AND ($2::uuid IS NULL OR p.id = $2)
        AND ($3::uuid IS NULL OR p.client_id = $3)
      ORDER BY p.created_at DESC
      LIMIT $4`,
    [acct, property_id ?? null, client_id ?? null, limit],
  );
  if (property_id && props.length === 0) {
    throw new ToolUserError(`No property found with id ${property_id}`);
  }

  const properties = [];
  for (const p of props) {
    const [{ rows: jobs }, { rows: visits }, { rows: estimates }, { rows: invoices }] = await Promise.all([
      exec.query<JobRow>(
        `SELECT id, title, status, created_at FROM jobs
          WHERE property_id = $1 AND account_id = $2
          ORDER BY created_at DESC LIMIT $3`,
        [p.id, acct, limit],
      ),
      exec.query<VisitRow>(
        `SELECT v.id, v.job_id, j.title AS job_title, v.visit_type, v.status,
                v.scheduled_start, v.completed_at
           FROM visits v
           JOIN jobs j ON j.id = v.job_id AND j.account_id = v.account_id
          WHERE j.property_id = $1 AND v.account_id = $2
          ORDER BY v.scheduled_start DESC LIMIT $3`,
        [p.id, acct, limit],
      ),
      exec.query<EstimateRow>(
        `SELECT id, estimate_number, status, total_cents, created_at FROM estimates
          WHERE property_id = $1 AND account_id = $2
          ORDER BY created_at DESC LIMIT $3`,
        [p.id, acct, limit],
      ),
      exec.query<InvoiceRow>(
        `SELECT id, invoice_number, status, total_cents, created_at FROM invoices
          WHERE property_id = $1 AND account_id = $2
          ORDER BY created_at DESC LIMIT $3`,
        [p.id, acct, limit],
      ),
    ]);
    properties.push({
      id: p.id,
      client_id: p.client_id,
      client_name: p.client_name,
      name: p.name,
      address: p.address,
      city: p.city,
      state: p.state,
      zip: p.zip,
      property_type: p.property_type,
      notes: p.notes,
      created_at: p.created_at,
      jobs,
      visits,
      estimates: estimates.map(({ total_cents, ...e }) => ({ ...e, total: money(total_cents) })),
      invoices: invoices.map(({ total_cents, ...i }) => ({ ...i, total: money(total_cents) })),
    });
  }
  return { count: properties.length, properties };
}

const tool: ToolModule = {
  name: "get_property_history",
  title: "Property history",
  description:
    "Everything on file for a property (or all of a customer's properties): address and notes, jobs, visits (including site visits and sales walkthroughs), estimates and invoices, newest first.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
