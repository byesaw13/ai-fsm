import { z } from "zod";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import {
  mapRowToAssessmentSummary,
  type SiteVisitAssessmentRow,
} from "../../estimates/assessment-summary-loader";

const inputShape = {
  visit_id: z.string().uuid().describe("Visit UUID (from list_visits)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("Max checklist items and media references each (1-200, default 50)"),
};
const schema = z.object(inputShape);

type VisitRow = {
  id: string;
  job_id: string;
  job_title: string;
  client_id: string;
  client_name: string;
  property_id: string | null;
  property_address: string | null;
  visit_type: string;
  status: string;
  sub_status: string | null;
  scheduled_start: string;
  scheduled_end: string;
  arrived_at: string | null;
  completed_at: string | null;
  tech_notes: string | null;
  issue_description: string | null;
  materials_needed: string | null;
  materials_used: string | null;
};
type AssessmentRow = SiteVisitAssessmentRow & {
  completed_at: string | null;
  photo_count: number | string | null;
};
type ChecklistRow = {
  id: string;
  section: string;
  item_key: string;
  label: string;
  disposition: string | null;
  note: string | null;
  sort_order: number;
};
type MediaRow = {
  id: string;
  category: string;
  filename: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const { visit_id, limit } = schema.parse(input);
  const acct = ctx.accountId;

  const { rows: visitRows } = await exec.query<VisitRow>(
    `SELECT v.id, v.job_id, j.title AS job_title, j.client_id, c.name AS client_name,
            j.property_id, p.address AS property_address,
            v.visit_type, v.status, v.sub_status, v.scheduled_start, v.scheduled_end,
            v.arrived_at, v.completed_at, v.tech_notes, v.issue_description,
            v.materials_needed, v.materials_used
       FROM visits v
       JOIN jobs j ON j.id = v.job_id AND j.account_id = v.account_id
       JOIN clients c ON c.id = j.client_id AND c.account_id = v.account_id
       LEFT JOIN properties p ON p.id = j.property_id AND p.account_id = v.account_id
      WHERE v.id = $1 AND v.account_id = $2`,
    [visit_id, acct],
  );
  const visit = visitRows[0];
  if (!visit) throw new ToolUserError(`No visit found with id ${visit_id}`);

  const [{ rows: assessRows }, { rows: checklist }, { rows: media }] = await Promise.all([
    exec.query<AssessmentRow>(
      `SELECT a.id, a.visit_id, a.rooms, a.scope_notes, a.access_notes,
              a.has_pets, a.difficult_access, a.asbestos_risk, a.lead_paint_risk,
              a.total_sqft, a.work_items, a.prep_notes, a.trade_notes,
              a.customer_supplied_materials, a.completed_at,
              (SELECT COUNT(*) FROM visit_media m
                WHERE m.visit_id = a.visit_id AND m.account_id = a.account_id
                  AND m.category = 'assessment') AS photo_count
         FROM site_visit_assessments a
        WHERE a.visit_id = $1 AND a.account_id = $2`,
      [visit_id, acct],
    ),
    exec.query<ChecklistRow>(
      `SELECT id, section, item_key, label, disposition, note, sort_order
         FROM visit_checklist_items
        WHERE visit_id = $1 AND account_id = $2
        ORDER BY sort_order, created_at
        LIMIT $3`,
      [visit_id, acct, limit],
    ),
    exec.query<MediaRow>(
      `SELECT id, category, filename, original_name, mime_type, size_bytes, created_at
         FROM visit_media
        WHERE visit_id = $1 AND account_id = $2
        ORDER BY created_at
        LIMIT $3`,
      [visit_id, acct, limit],
    ),
  ]);

  const a = assessRows[0];
  const assessment = a
    ? {
        id: a.id,
        completed_at: a.completed_at,
        // Raw per-room data (names, dimensions, surfaces) as stored.
        rooms: a.rooms,
        scope_notes: a.scope_notes,
        access_notes: a.access_notes,
        has_pets: a.has_pets,
        difficult_access: a.difficult_access,
        asbestos_risk: a.asbestos_risk,
        lead_paint_risk: a.lead_paint_risk,
        total_sqft: a.total_sqft == null ? null : Number(a.total_sqft),
        work_items: a.work_items,
        prep_notes: a.prep_notes,
        trade_notes: a.trade_notes,
        customer_supplied_materials: a.customer_supplied_materials,
        photo_count: Number(a.photo_count ?? 0),
        summary: mapRowToAssessmentSummary(a),
      }
    : null;

  // Media are references only: fetch bytes through the app, never here.
  return { visit, assessment, checklist_items: checklist, media };
}

const tool: ToolModule = {
  name: "get_visit",
  title: "Visit detail",
  description:
    "One visit in full: schedule, notes, the site-visit or walkthrough assessment (rooms with dimensions, scope, hazards), checklist items, and photo references (ids and filenames, no image data).",
  inputShape,
  annotations: READ_ONLY,
  run,
};

export default tool;
