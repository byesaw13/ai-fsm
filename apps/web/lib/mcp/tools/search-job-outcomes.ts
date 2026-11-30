import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { money, READ_ONLY } from "./shared";
import { rowToPricingSettings } from "../../pricing/settings";
import { TRACKED_LABOR_JOB_WORK_WHERE } from "../../invoices/tracked-labor";

const inputShape = {
  keywords: z
    .array(z.string().trim().min(1).max(100))
    .max(20)
    .optional()
    .describe("Any-match on job title, job description or the job's estimate line descriptions"),
  job_type: z.string().trim().min(1).max(50).optional().describe("Limit to one job type (e.g. painting, repair, custom)"),
  completed_since: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "completed_since must be an ISO date")
    .optional()
    .describe("ISO date: only jobs completed (or invoiced) on or after it"),
  limit: z.number().int().min(1).max(200).default(50).describe("Max jobs (1-200, default 50)"),
};
const schema = z.object(inputShape);

type Row = {
  job_id: string;
  title: string;
  job_type: string;
  status: string;
  completed_at: string | null;
  estimate_id: string | null;
  estimate_total_cents: number | null;
  line_item_hours: string | null;
  estimate_hours: string | null;
  labor_line_cents: number | null;
  internal_material_cents: number | null;
  material_line_cents: number | null;
  tracked_minutes: string | null;
  material_expense_cents: number | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: string | null) => (v == null ? null : Number(v));
const opt = (c: number | null) => (c == null ? null : money(c));
const like = (k: string) => `%${k.replace(/[\\%_]/g, "\\$&")}%`;

// Tracked billable job_work time for the job: ai-fsm's own rule (voided, open,
// non-billable buckets and site_visit visits excluded). The shared WHERE binds
// the job as $2; here the job is the outer row.
const TRACKED_FOR_ROW = TRACKED_LABOR_JOB_WORK_WHERE.replaceAll("$2", "d.job_id");

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const acct = ctx.accountId;
  const patterns = a.keywords?.length ? a.keywords.map(like) : null;

  const [{ rows: settings }, { rows }] = await Promise.all([
    exec.query<Record<string, unknown>>(`SELECT * FROM business_pricing_settings WHERE account_id = $1`, [acct]),
    exec.query<Row>(
      `WITH d AS (
         SELECT j.id AS job_id, j.title, j.job_type, j.status, j.created_at,
                CASE WHEN j.status IN ('completed','invoiced') THEN j.updated_at END AS completed_at,
                (SELECT e.id FROM estimates e
                  WHERE e.job_id = j.id AND e.account_id = $1 AND e.status = 'approved'
                  ORDER BY e.created_at DESC LIMIT 1) AS estimate_id
           FROM jobs j
          WHERE j.account_id = $1
            AND ($2::text IS NULL OR j.job_type = $2)
            AND ($3::timestamptz IS NULL OR (j.status IN ('completed','invoiced') AND j.updated_at >= $3))
            AND ($4::text[] IS NULL
                 OR j.title ILIKE ANY($4) OR COALESCE(j.description, '') ILIKE ANY($4)
                 OR EXISTS (SELECT 1 FROM estimates e
                              JOIN estimate_line_items li ON li.estimate_id = e.id
                             WHERE e.job_id = j.id AND e.account_id = $1
                               AND li.description ILIKE ANY($4)))
          ORDER BY j.created_at DESC
          LIMIT $5
       )
       SELECT d.job_id, d.title, d.job_type, d.status, d.completed_at, d.estimate_id,
              e.total_cents AS estimate_total_cents,
              (SELECT SUM((COALESCE(li.hours_low, li.hours_high) + COALESCE(li.hours_high, li.hours_low)) / 2)
                 FROM estimate_line_items li
                WHERE li.estimate_id = e.id AND li.option_id IS NULL AND li.line_item_type = 'labor'
                  AND (li.hours_low IS NOT NULL OR li.hours_high IS NOT NULL))::text AS line_item_hours,
              ((COALESCE(e.labor_hours_low, e.labor_hours_high) + COALESCE(e.labor_hours_high, e.labor_hours_low)) / 2)::text
                AS estimate_hours,
              (SELECT SUM(li.total_cents)::int FROM estimate_line_items li
                WHERE li.estimate_id = e.id AND li.option_id IS NULL AND li.line_item_type = 'labor') AS labor_line_cents,
              e.internal_material_cost_cents AS internal_material_cents,
              (SELECT SUM(li.total_cents)::int FROM estimate_line_items li
                WHERE li.estimate_id = e.id AND li.option_id IS NULL AND li.line_item_type = 'materials') AS material_line_cents,
              (SELECT (SUM(EXTRACT(EPOCH FROM (ae.ended_at - ae.started_at))) / 60)::text
                 FROM activity_entries ae WHERE ${TRACKED_FOR_ROW}) AS tracked_minutes,
              (SELECT SUM(x.amount_cents)::int FROM expenses x
                WHERE x.account_id = $1 AND x.job_id = d.job_id AND x.category = 'materials') AS material_expense_cents
         FROM d
         LEFT JOIN estimates e ON e.id = d.estimate_id AND e.account_id = $1
        ORDER BY d.created_at DESC`,
      [acct, a.job_type ?? null, a.completed_since ?? null, patterns, a.limit],
    ),
  ]);
  const rate = rowToPricingSettings(settings[0]).labor_billing_cents_per_hour;

  const jobs = rows.map((r) => {
    // Estimated hours, first that exists: hours stamped on the base labor lines,
    // the estimate's labor_hours_low/high midpoint, then labor-line dollars at the
    // account's billing rate. Option lines are never base scope.
    let estimatedHours: number | null = null;
    let laborSource = "none";
    if (r.line_item_hours != null) [estimatedHours, laborSource] = [round2(Number(r.line_item_hours)), "line_item_hours"];
    else if (r.estimate_hours != null) [estimatedHours, laborSource] = [round2(Number(r.estimate_hours)), "estimate_hours"];
    else if (r.labor_line_cents != null && rate > 0)
      [estimatedHours, laborSource] = [round2(r.labor_line_cents / rate), "labor_line_cents"];

    let estimatedMaterial: number | null = null;
    let materialSource = "none";
    if (r.internal_material_cents != null) [estimatedMaterial, materialSource] = [r.internal_material_cents, "internal_material_cost"];
    else if (r.material_line_cents != null) [estimatedMaterial, materialSource] = [r.material_line_cents, "material_lines"];

    const minutes = num(r.tracked_minutes);
    return {
      job_id: r.job_id,
      title: r.title,
      job_type: r.job_type,
      status: r.status,
      completed_at: r.completed_at,
      estimate_id: r.estimate_id,
      estimate_total: opt(r.estimate_total_cents),
      estimated_labor_hours: estimatedHours,
      actual_labor_hours: minutes == null ? null : round2(minutes / 60),
      estimated_material: opt(estimatedMaterial),
      actual_material: opt(r.material_expense_cents),
      labor_hours_source: laborSource,
      material_source: materialSource,
    };
  });
  return { jobs };
}

const tool: ToolModule = {
  name: "search_job_outcomes",
  title: "Job outcomes",
  description:
    "Past jobs with their approved estimate against what actually happened: estimated vs tracked labor hours (billable job time only) and estimated vs actual materials (materials expenses). Filter by keyword (title, description, estimate lines), job type, or completion date. Newest first. completed_at is set only for completed or invoiced jobs.",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
