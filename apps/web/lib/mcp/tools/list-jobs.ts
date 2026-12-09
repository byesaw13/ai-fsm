import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";

const STATUSES = ["draft", "quoted", "scheduled", "in_progress", "completed", "invoiced", "cancelled"] as const;

const inputShape = {
  client_id: z.string().uuid().optional().describe("Only this customer's jobs"),
  property_id: z.string().uuid().optional().describe("Only jobs at this property"),
  status: z.array(z.enum(STATUSES)).optional().describe("Only these statuses"),
  include_archived: z.boolean().default(false).describe("Include archived (cancelled) jobs; default false"),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  job_number: string | null;
  title: string;
  status: string;
  client_id: string;
  client_name: string;
  property_id: string | null;
  address: string | null;
  city: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  visits: number;
  next_visit: Date | string | null;
  texts: number;
  estimates: number;
  open_invoice: string | null;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input ?? {});
  const statuses = a.status ?? (a.include_archived ? null : STATUSES.filter((s) => s !== "cancelled"));
  const { rows } = await exec.query<Row>(
    `SELECT j.id, j.job_number, j.title, j.status, j.client_id, c.name AS client_name,
            j.property_id, p.address, p.city, j.created_at, j.updated_at,
            (SELECT count(*) FROM visits v WHERE v.job_id = j.id AND v.account_id = j.account_id)::int AS visits,
            (SELECT min(v.scheduled_start) FROM visits v
              WHERE v.job_id = j.id AND v.account_id = j.account_id
                AND v.status NOT IN ('completed', 'cancelled') AND v.scheduled_start >= now()) AS next_visit,
            (SELECT count(*) FROM communications_log m WHERE m.job_id = j.id AND m.account_id = j.account_id)::int AS texts,
            (SELECT count(*) FROM estimates e WHERE e.job_id = j.id AND e.account_id = j.account_id)::int AS estimates,
            (SELECT i.invoice_number FROM invoices i
              WHERE i.job_id = j.id AND i.account_id = j.account_id AND i.status NOT IN ('void', 'paid')
              ORDER BY i.created_at DESC LIMIT 1) AS open_invoice
       FROM jobs j
       JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
       LEFT JOIN properties p ON p.id = j.property_id AND p.account_id = j.account_id
      WHERE j.account_id = $1
        AND ($2::uuid IS NULL OR j.client_id = $2)
        AND ($3::uuid IS NULL OR j.property_id = $3)
        AND ($4::text[] IS NULL OR j.status = ANY($4))
      ORDER BY j.created_at DESC
      LIMIT $5 OFFSET $6`,
    [ctx.accountId, a.client_id ?? null, a.property_id ?? null, statuses, a.limit, a.offset],
  );
  return { count: rows.length, offset: a.offset, jobs: rows };
}

const tool: ToolModule = {
  name: "list_jobs",
  title: "List jobs",
  description:
    "List jobs, newest first, optionally for one customer or property or by status, with address, visit count, next booked visit, texts, estimates and the open invoice. Archived (cancelled) jobs are left out unless include_archived is true. Use it to spot duplicates before merge_jobs or archive_job.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
