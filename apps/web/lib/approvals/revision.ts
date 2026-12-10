/**
 * The approved-state precondition for risky writes (TASK-267 review fix).
 *
 * The approval executor compares the record's revision with the one the owner
 * approved, but that check holds only the approval row's lock. So the
 * executor also sends the approved revision to the mutation route
 * (x-expected-revision); the route recomputes the same revision, with the
 * same shared function, inside its own transaction after locking the rows
 * (see RowLock), and refuses with 409 before doing anything if it differs. Routes ignore the precondition when the header is absent, so app
 * users are unaffected.
 */
import { NextResponse } from "next/server";

export const CHANGED = "It changed since the request; ask again";
export const EXPECTED_REVISION_HEADER = "x-expected-revision";

/** Minimal query surface: a pg client inside the route's transaction, or a read-only MCP executor. */
export interface Querier {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/** A revision may be null (no updated_at); JSON keeps null distinct, URI-encoding keeps the header ASCII. */
export function encodeExpectedRevision(revision: string | null): string {
  return encodeURIComponent(JSON.stringify(revision));
}

/** Absent → undefined (no precondition). A malformed header never matches. */
export function expectedRevision(request: Request): { value?: string | null } | undefined {
  const raw = request.headers.get(EXPECTED_REVISION_HEADER);
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(raw));
    if (value === null || typeof value === "string") return { value };
  } catch {
    // fall through
  }
  return {};
}

export class RevisionConflict extends Error {
  readonly code = "REVISION_CONFLICT";
  constructor() {
    super(CHANGED);
  }
}

/** Throws RevisionConflict unless `actual` is the approved revision. */
export function assertRevision(expected: { value?: string | null }, actual: string | null): void {
  if (expected.value === undefined || expected.value !== actual) throw new RevisionConflict();
}

export function revisionConflictResponse(traceId: string) {
  return NextResponse.json({ error: { code: "CONFLICT", message: CHANGED, traceId } }, { status: 409 });
}

/**
 * The row lock a route takes while it checks and acts. A delete takes
 * FOR UPDATE (the DELETE needs it anyway). An update takes FOR NO KEY UPDATE:
 * it still blocks concurrent edits, but lets other connections insert rows
 * that reference this one (their FK check takes FOR KEY SHARE), so a route
 * that awaits such an insert elsewhere while holding the lock cannot wait on
 * itself.
 */
export type RowLock = "update" | "no key update";
const lock = (mode?: RowLock) => (mode ? ` FOR ${mode.toUpperCase()}` : "");

/** One revision per entity, read by the tool at filing/approval and by the route under its lock. Undefined = not found. */
export async function invoiceRevision(db: Querier, accountId: string, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT to_json(updated_at) #>> '{}' AS revision FROM invoices WHERE id = $1 AND account_id = $2${lock(mode)}`,
    [id, accountId],
  );
  return rows[0] ? ((rows[0].revision as string | null) ?? null) : undefined;
}

/** Payments have no updated_at: the revision also covers status and amount. */
export async function paymentRevision(db: Querier, accountId: string, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT concat_ws('|', to_json(created_at) #>> '{}', status, amount_cents) AS revision
       FROM payments WHERE id = $1 AND account_id = $2${lock(mode)}`,
    [id, accountId],
  );
  return rows[0] ? (rows[0].revision as string) : undefined;
}

export async function expenseRevision(db: Querier, accountId: string, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT to_json(updated_at) #>> '{}' AS revision FROM expenses WHERE id = $1 AND account_id = $2${lock(mode)}`,
    [id, accountId],
  );
  return rows[0] ? ((rows[0].revision as string | null) ?? null) : undefined;
}

/** price_book is global: no account filter. */
export async function priceBookRevision(db: Querier, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT to_json(updated_at) #>> '{}' AS revision FROM price_book WHERE id = $1${lock(mode)}`,
    [id],
  );
  return rows[0] ? ((rows[0].revision as string | null) ?? null) : undefined;
}

/** Null when the account has no settings row yet (defaults apply). */
export async function pricingSettingsRevision(db: Querier, accountId: string, mode?: RowLock): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT to_json(updated_at) #>> '{}' AS revision FROM business_pricing_settings WHERE account_id = $1${lock(mode)}`,
    [accountId],
  );
  return (rows[0]?.revision as string | null | undefined) ?? null;
}

/**
 * In a route's transaction: when the request carries an expected revision,
 * read the record's revision with its row locked (`read` must pass a RowLock)
 * and throw RevisionConflict unless it matches. A missing record is left to
 * the route's own not-found answer.
 */
/** Estimates (delete): updated_at and status. */
export async function estimateRevision(db: Querier, accountId: string, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT concat_ws('|', to_json(updated_at) #>> '{}', status) AS revision
       FROM estimates WHERE id = $1 AND account_id = $2${lock(mode)}`,
    [id, accountId],
  );
  return rows[0] ? ((rows[0].revision as string | null) ?? null) : undefined;
}

/**
 * Jobs (archive, merge): per job in id order, its updated_at and status plus
 * its visit and non-void invoice counts, so a visit booked or an invoice made
 * after the request counts as a change. Locks the job rows when `mode` is set.
 * Undefined when any job is missing.
 */
export async function jobsRevision(db: Querier, accountId: string, ids: string[], mode?: RowLock) {
  const sorted = [...new Set(ids)].sort();
  const { rows } = await db.query(
    `SELECT j.id, concat_ws('|', j.id, to_json(j.updated_at) #>> '{}', j.status,
              (SELECT count(*) FROM visits v WHERE v.job_id = j.id AND v.account_id = j.account_id),
              (SELECT count(*) FROM invoices i WHERE i.job_id = j.id AND i.account_id = j.account_id AND i.status <> 'void')
            ) AS revision
       FROM jobs j
      WHERE j.id = ANY($1::uuid[]) AND j.account_id = $2
      ORDER BY j.id${mode ? ` FOR ${mode.toUpperCase()} OF j` : ""}`,
    [sorted, accountId],
  );
  if (rows.length !== sorted.length) return undefined;
  return rows.map((r) => r.revision as string).join(";");
}

export async function enforceRevision(
  expected: { value?: string | null } | undefined,
  read: () => Promise<string | null | undefined>,
): Promise<void> {
  if (!expected) return;
  const actual = await read();
  if (actual !== undefined) assertRevision(expected, actual);
}

/** Work orders (delete): updated_at, status and visit count, so a field day booked after the request counts as a change. */
export async function workOrderRevision(db: Querier, accountId: string, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT concat_ws('|', to_json(w.updated_at) #>> '{}', w.status,
              (SELECT count(*) FROM visits v WHERE v.work_order_id = w.id)) AS revision
       FROM work_orders w WHERE w.id = $1 AND w.account_id = $2${mode ? ` FOR ${mode.toUpperCase()} OF w` : ""}`,
    [id, accountId],
  );
  return rows[0] ? (rows[0].revision as string) : undefined;
}

/** Customers (delete): updated_at and how many records still point at them. */
export async function clientRevision(db: Querier, accountId: string, id: string, mode?: RowLock) {
  const { rows } = await db.query(
    `SELECT concat_ws('|', to_json(c.updated_at) #>> '{}', c.name,
              (SELECT count(*) FROM jobs WHERE client_id = c.id),
              (SELECT count(*) FROM estimates WHERE client_id = c.id),
              (SELECT count(*) FROM invoices WHERE client_id = c.id),
              (SELECT count(*) FROM properties WHERE client_id = c.id),
              (SELECT count(*) FROM property_contacts WHERE client_id = c.id),
              (SELECT count(*) FROM work_orders WHERE client_id = c.id),
              (SELECT count(*) FROM communications_log WHERE client_id = c.id)) AS revision
       FROM clients c WHERE c.id = $1 AND c.account_id = $2${mode ? ` FOR ${mode.toUpperCase()} OF c` : ""}`,
    [id, accountId],
  );
  return rows[0] ? (rows[0].revision as string) : undefined;
}
