import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";

const inputShape = {
  client_id: z.string().uuid().optional().describe("Limit to one customer"),
  property_id: z.string().uuid().optional().describe("Limit to one property"),
  job_id: z.string().uuid().optional().describe("Limit to one job"),
  visit_type: z
    .enum(["standard", "site_visit", "realtor_baseline", "membership_health_check", "punch_list", "sales_walkthrough"])
    .optional()
    .describe("Limit to one visit type, e.g. sales_walkthrough"),
  status: z.string().min(1).max(40).optional().describe("Limit to one visit status, e.g. scheduled or completed"),
  from: z.string().datetime({ offset: true }).optional().describe("Scheduled on or after (ISO timestamp)"),
  to: z.string().datetime({ offset: true }).optional().describe("Scheduled before (ISO timestamp)"),
  limit: z.number().int().min(1).max(200).default(50).describe("Max results (1-200, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  id: string;
  job_id: string;
  job_title: string;
  client_id: string;
  client_name: string;
  property_id: string | null;
  property_address: string | null;
  visit_type: string;
  status: string;
  scheduled_start: string;
  scheduled_end: string;
  arrived_at: string | null;
  completed_at: string | null;
  has_assessment: boolean;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const { rows } = await exec.query<Row>(
    `SELECT v.id, v.job_id, j.title AS job_title, j.client_id, c.name AS client_name,
            j.property_id, p.address AS property_address,
            v.visit_type, v.status, v.scheduled_start, v.scheduled_end,
            v.arrived_at, v.completed_at,
            EXISTS (SELECT 1 FROM site_visit_assessments s
                     WHERE s.visit_id = v.id AND s.account_id = v.account_id) AS has_assessment
       FROM visits v
       JOIN jobs j ON j.id = v.job_id AND j.account_id = v.account_id
       JOIN clients c ON c.id = j.client_id AND c.account_id = v.account_id
       LEFT JOIN properties p ON p.id = j.property_id AND p.account_id = v.account_id
      WHERE v.account_id = $1
        AND ($2::uuid IS NULL OR j.client_id = $2)
        AND ($3::uuid IS NULL OR j.property_id = $3)
        AND ($4::uuid IS NULL OR v.job_id = $4)
        AND ($5::text IS NULL OR v.visit_type = $5)
        AND ($6::text IS NULL OR v.status = $6)
        AND ($7::timestamptz IS NULL OR v.scheduled_start >= $7)
        AND ($8::timestamptz IS NULL OR v.scheduled_start < $8)
      ORDER BY v.scheduled_start DESC
      LIMIT $9`,
    [
      ctx.accountId,
      a.client_id ?? null,
      a.property_id ?? null,
      a.job_id ?? null,
      a.visit_type ?? null,
      a.status ?? null,
      a.from ?? null,
      a.to ?? null,
      a.limit,
    ],
  );
  return { count: rows.length, visits: rows };
}

const tool: ToolModule = {
  name: "list_visits",
  title: "Visits",
  description:
    "List visits (site visits, sales walkthroughs, standard visits and more), newest scheduled first. Filter by customer, property, job, visit type, status or date range. Use get_visit for the full assessment.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
