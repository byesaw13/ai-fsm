import { z } from "zod";
import type { Executor, Session, ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { searchLikePattern } from "../../search/property-search";
import { ToolUserError } from "./types";

const KINDS = ["customer", "property", "job", "estimate", "invoice", "work_order", "booking_request"] as const;

const inputShape = {
  query: z.string().trim().min(2).max(80).describe("A name, address, phone number, email, job title, or estimate or invoice number"),
  kinds: z.array(z.enum(KINDS)).optional().describe("Only these kinds of record; default all"),
  limit: z.number().int().min(1).max(50).default(20).describe("Most hits per kind"),
};
const schema = z.object(inputShape);

type Hit = { kind: string; id: string; title: string; detail: string | null; status: string | null; updated_at: string | Date | null };

// Each block returns kind, id, title, detail, status, updated_at for its matches.
// $1 account, $2 ILIKE pattern, $3 digits of the query (phone match) or null, $4 per-kind limit.
const BLOCKS: Record<(typeof KINDS)[number], string> = {
  customer: `SELECT 'customer'::text, c.id, c.name, concat_ws(' · ', c.company_name, c.phone, c.email), c.relationship_type, c.updated_at
    FROM clients c WHERE c.account_id = $1 AND (c.name ILIKE $2 ESCAPE '\\' OR c.company_name ILIKE $2 ESCAPE '\\'
      OR c.nickname ILIKE $2 ESCAPE '\\' OR c.email ILIKE $2 ESCAPE '\\'
      OR ($3::text IS NOT NULL AND regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g') LIKE '%' || $3 || '%'))
    ORDER BY c.updated_at DESC LIMIT $4`,
  property: `SELECT 'property'::text, p.id, p.address, concat_ws(' · ', c.name, p.city), NULL::text, p.updated_at
    FROM properties p LEFT JOIN clients c ON c.id = p.client_id AND c.account_id = p.account_id
    WHERE p.account_id = $1 AND (p.address ILIKE $2 ESCAPE '\\' OR coalesce(p.name, '') ILIKE $2 ESCAPE '\\' OR p.city ILIKE $2 ESCAPE '\\')
    ORDER BY p.updated_at DESC LIMIT $4`,
  job: `SELECT 'job'::text, j.id, j.title, concat_ws(' · ', j.job_number, c.name), j.status, j.updated_at
    FROM jobs j LEFT JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
    WHERE j.account_id = $1 AND (j.title ILIKE $2 ESCAPE '\\' OR coalesce(j.job_number, '') ILIKE $2 ESCAPE '\\'
      OR coalesce(j.description, '') ILIKE $2 ESCAPE '\\')
    ORDER BY j.updated_at DESC LIMIT $4`,
  estimate: `SELECT 'estimate'::text, e.id, coalesce(e.estimate_number, 'Estimate'), concat_ws(' · ', c.name, to_char(e.total_cents / 100.0, 'FM$999,999,990.00')), e.status, e.updated_at
    FROM estimates e LEFT JOIN clients c ON c.id = e.client_id AND c.account_id = e.account_id
    WHERE e.account_id = $1 AND (coalesce(e.estimate_number, '') ILIKE $2 ESCAPE '\\' OR coalesce(e.notes, '') ILIKE $2 ESCAPE '\\')
    ORDER BY e.updated_at DESC LIMIT $4`,
  invoice: `SELECT 'invoice'::text, i.id, i.invoice_number, concat_ws(' · ', c.name, to_char(i.total_cents / 100.0, 'FM$999,999,990.00')), i.status, i.updated_at
    FROM invoices i LEFT JOIN clients c ON c.id = i.client_id AND c.account_id = i.account_id
    WHERE i.account_id = $1 AND (coalesce(i.invoice_number, '') ILIKE $2 ESCAPE '\\' OR coalesce(i.work_summary, '') ILIKE $2 ESCAPE '\\')
    ORDER BY i.updated_at DESC LIMIT $4`,
  work_order: `SELECT 'work_order'::text, w.id, w.title, c.name, w.status, w.updated_at
    FROM work_orders w LEFT JOIN clients c ON c.id = w.client_id AND c.account_id = w.account_id
    WHERE w.account_id = $1 AND (w.title ILIKE $2 ESCAPE '\\' OR coalesce(w.scope, '') ILIKE $2 ESCAPE '\\')
    ORDER BY w.updated_at DESC LIMIT $4`,
  booking_request: `SELECT 'booking_request'::text, b.id, b.name, concat_ws(' · ', b.service_category, b.address, b.phone), b.status, b.updated_at
    FROM booking_requests b WHERE b.account_id = $1 AND (b.name ILIKE $2 ESCAPE '\\' OR coalesce(b.email, '') ILIKE $2 ESCAPE '\\'
      OR coalesce(b.address, '') ILIKE $2 ESCAPE '\\' OR coalesce(b.service_description, '') ILIKE $2 ESCAPE '\\'
      OR ($3::text IS NOT NULL AND regexp_replace(coalesce(b.phone, ''), '\\D', '', 'g') LIKE '%' || $3 || '%'))
    ORDER BY b.updated_at DESC LIMIT $4`,
};

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const pattern = searchLikePattern(a.query);
  if (!pattern) throw new ToolUserError("Search for at least two characters");
  const digits = a.query.replace(/\D/g, "");
  const kinds = a.kinds ?? [...KINDS];
  const sql = kinds.map((k) => `(${BLOCKS[k]})`).join("\nUNION ALL\n");
  const { rows } = await exec.query<Hit>(
    // $3 is typed here too: a search of kinds that never use it would leave it untyped.
    `SELECT * FROM (${sql}) AS hits(kind, id, title, detail, status, updated_at) WHERE $3::text IS NULL OR TRUE`,
    [ctx.accountId, pattern, digits.length >= 4 ? digits : null, a.limit],
  );
  return { query: a.query, count: rows.length, hits: rows.map((r) => ({ ...r, detail: r.detail || null })) };
}

const tool: ToolModule = {
  name: "search_everything",
  title: "Search everything",
  description:
    "Find any record by text: customers (name, company, email, phone digits), properties (address, city), jobs (title, number), estimates and invoices (number), work orders and booking requests. Returns kind, id, title, detail and status, most recently changed first within each kind. Use the id with that kind's get or list tool.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
