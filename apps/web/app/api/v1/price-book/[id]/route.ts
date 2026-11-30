import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import type { AuthSession } from "@/lib/auth/middleware";
import { withDbSession } from "@/lib/db";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cents = z.number().int().nonnegative();
const hours = z.number().nonnegative().max(999).nullable();

/**
 * Editable price-book fields (TASK-261). Code, category and tier stay fixed.
 * price_book is global (no account_id): any owner/admin edit applies to every
 * estimate that uses the service.
 */
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    description: z.string().max(4000).nullable(),
    notes: z.string().max(4000).nullable(),
    price_min_cents: cents,
    price_max_cents: cents.nullable(),
    default_price_cents: cents.nullable(),
    add_on_price_cents: cents.nullable(),
    default_labor_hours: hours,
    labor_hours_low: hours,
    labor_hours_typical: hours,
    labor_hours_high: hours,
    scope_description: z.string().max(4000).nullable(),
    excluded_items: z.string().max(4000).nullable(),
    is_active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update" });

const COLUMNS = [
  "name", "description", "notes", "price_min_cents", "price_max_cents",
  "default_price_cents", "add_on_price_cents", "default_labor_hours",
  "labor_hours_low", "labor_hours_typical", "labor_hours_high",
  "scope_description", "excluded_items", "is_active",
] as const;
type Column = (typeof COLUMNS)[number];

function fail(status: number, code: string, message: string, traceId: string, details?: unknown) {
  return NextResponse.json({ error: { code, message, ...(details ? { details } : {}), traceId } }, { status });
}

// PATCH /api/v1/price-book/[id] — the owner edits one service (audit logged).
// Owner only: price_book has no account_id or RLS policy, so an edit here
// changes the shared book (TASK-146 tracks scoping it).
export const PATCH = withRole(["owner"], async (request: NextRequest, session: AuthSession) => {
  const id = request.nextUrl.pathname.split("/").pop() ?? "";
  if (!ID.test(id)) return fail(404, "NOT_FOUND", "Price-book item not found", session.traceId);

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "VALIDATION_ERROR", "Invalid request body", session.traceId, { issues: parsed.error.issues });
  }
  const patch = parsed.data as Partial<Record<Column, unknown>>;

  try {
    const result = await withDbSession(session, async (client) => {
      const { rows: before } = await client.query<Record<string, unknown>>(
        `SELECT * FROM price_book WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!before[0]) return null;
      const old = before[0];

      const next = { ...old, ...patch };
      const min = Number(next.price_min_cents);
      if (next.price_max_cents != null && Number(next.price_max_cents) < min) {
        return { error: "Maximum price cannot be below the minimum price" };
      }
      const max = next.price_max_cents == null ? null : Number(next.price_max_cents);
      if (next.default_price_cents != null) {
        const def = Number(next.default_price_cents);
        if (def < min || (max != null && def > max)) {
          return { error: "Default price must be within the minimum and maximum price" };
        }
      }
      const num = (v: unknown) => (v == null ? null : Number(v));
      const low = num(next.labor_hours_low);
      const typical = num(next.labor_hours_typical);
      const high = num(next.labor_hours_high);
      if (low != null && high != null && low > high) {
        return { error: "Labor hours low cannot be above high" };
      }
      if (typical != null && ((low != null && typical < low) || (high != null && typical > high))) {
        return { error: "Typical labor hours must be within low and high" };
      }

      const keys = COLUMNS.filter((c) => c in patch);
      const sets = keys.map((c, i) => `${c} = $${i + 2}`);
      const { rows } = await client.query(
        `UPDATE price_book SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, ...keys.map((c) => patch[c])],
      );

      await appendAuditLog(client, {
        account_id: session.accountId,
        entity_type: "price_book",
        entity_id: id,
        action: "update",
        actor_id: session.userId,
        trace_id: session.traceId,
        old_value: Object.fromEntries(keys.map((c) => [c, old[c]])),
        new_value: patch,
      });
      return { row: rows[0] };
    });

    if (!result) return fail(404, "NOT_FOUND", "Price-book item not found", session.traceId);
    if ("error" in result) return fail(400, "VALIDATION_ERROR", result.error as string, session.traceId);
    return NextResponse.json({ data: result.row });
  } catch (error) {
    logger.error("[price-book PATCH]", error, { traceId: session.traceId });
    return fail(500, "INTERNAL_ERROR", "Failed to update price-book item", session.traceId);
  }
});
