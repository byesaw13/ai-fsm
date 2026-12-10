import { NextRequest, NextResponse } from "next/server";
import { enforceRevision, expectedRevision, RevisionConflict, revisionConflictResponse, clientRevision } from "@/lib/approvals/revision";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import type { AuthSession } from "@/lib/auth/middleware";
import { getPool, queryOneForSession } from "@/lib/db";
import { normalizeClientName } from "@/lib/crm/normalization";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";
import { getPathId } from "@/lib/route-utils";

export const dynamic = "force-dynamic";

const patchClientBody = z
  .object({
    name: z.string().min(1).max(255).optional(),
    email: z.string().email().optional().or(z.literal("")),
    phone: z.string().max(50).optional().or(z.literal("")),
    notes: z.string().max(5000).optional().or(z.literal("")),
    company_name: z.string().max(255).optional().or(z.literal("")),
    address_line1: z.string().max(500).optional().or(z.literal("")),
    city: z.string().max(100).optional().or(z.literal("")),
    state: z.string().max(100).optional().or(z.literal("")),
    zip: z.string().max(20).optional().or(z.literal("")),
    relationship_type: z
      .enum(["standard", "realtor", "preferred", "referral_partner"])
      .optional(),
    travel_rule: z
      .enum([
        "standard_policy",
        "mileage_waived",
        "travel_time_waived",
        "all_travel_waived",
        "custom_included_radius",
        "custom_mileage_rate",
        "custom_travel_time_rate",
        "minimum_project_value_exemption",
        "manual_review_required",
      ])
      .optional(),
    custom_included_one_way_miles: z.number().min(0).max(500).nullable().optional(),
    custom_mileage_rate_cents: z.number().int().min(0).nullable().optional(),
    custom_travel_time_rate_cents: z.number().int().min(0).nullable().optional(),
    minimum_project_value_exempt: z.boolean().optional(),
    primary_property_id: z.string().uuid().nullable().optional(),
    /** Added on a new line at the end of the notes inside the UPDATE, so concurrent appends and edits are not lost. */
    append_notes: z.string().trim().min(1).max(2000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" })
  .refine((v) => !(v.notes !== undefined && v.append_notes !== undefined), {
    message: "Send notes or append_notes, not both",
  });

export const GET = withRole(["owner", "admin"], async (_request: NextRequest, session: AuthSession) => {
  const id = getPathId(_request.nextUrl.pathname);
  const row = await queryOneForSession(
    session,
    `SELECT c.*, 
            COUNT(DISTINCT p.id)::int AS property_count,
            COUNT(DISTINCT j.id)::int AS job_count,
            COUNT(DISTINCT e.id)::int AS estimate_count,
            COUNT(DISTINCT i.id)::int AS invoice_count
     FROM clients c
     LEFT JOIN properties p ON p.client_id = c.id AND p.account_id = c.account_id
     LEFT JOIN jobs j ON j.client_id = c.id AND j.account_id = c.account_id
     LEFT JOIN estimates e ON e.client_id = c.id AND e.account_id = c.account_id
     LEFT JOIN invoices i ON i.client_id = c.id AND i.account_id = c.account_id
     WHERE c.id = $1 AND c.account_id = $2
     GROUP BY c.id`,
    [id, session.accountId]
  );

  if (!row) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Customer not found", traceId: session.traceId } },
      { status: 404 }
    );
  }

  return NextResponse.json({ data: row });
});

export const PATCH = withRole(["owner", "admin"], async (request: NextRequest, session: AuthSession) => {
  const id = getPathId(request.nextUrl.pathname);
  const body = await request.json().catch(() => null);
  const parsed = patchClientBody.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request body",
          details: parsed.error.flatten().fieldErrors,
          traceId: session.traceId,
        },
      },
      { status: 422 }
    );
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_account_id', $2, true), set_config('app.current_role', $3, true), set_config('app.client', $4, true)`,
      [session.userId, session.accountId, session.role, session.client ?? ""]
    );

    const before = await client.query(`SELECT * FROM clients WHERE id = $1 AND account_id = $2`, [id, session.accountId]);
    if (before.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Customer not found", traceId: session.traceId } },
        { status: 404 }
      );
    }

    const patch = parsed.data;
    if (patch.primary_property_id) {
      const mainProperty = await client.query(
        `SELECT id FROM properties WHERE id = $1 AND account_id = $2 AND client_id = $3`,
        [patch.primary_property_id, session.accountId, id]
      );
      if (mainProperty.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: { code: "VALIDATION_ERROR", message: "Main property must use this customer as its primary service contact", traceId: session.traceId } },
          { status: 422 }
        );
      }
    }
    const setClauses: string[] = [];
    const params: unknown[] = [];
    let idx = 1;
    if (patch.name !== undefined) {
      setClauses.push(`name = $${idx++}`);
      params.push(normalizeClientName(patch.name));
    }
    if (patch.email !== undefined) {
      setClauses.push(`email = $${idx++}`);
      params.push(patch.email || null);
    }
    if (patch.phone !== undefined) {
      setClauses.push(`phone = $${idx++}`);
      params.push(patch.phone || null);
    }
    if (patch.notes !== undefined) {
      setClauses.push(`notes = $${idx++}`);
      params.push(patch.notes || null);
    }
    if (patch.append_notes !== undefined) {
      setClauses.push(
        `notes = CASE WHEN NULLIF(btrim(notes), '') IS NULL THEN $${idx} ELSE btrim(notes) || chr(10) || $${idx} END`,
      );
      idx++;
      params.push(patch.append_notes);
    }
    if (patch.company_name !== undefined) {
      setClauses.push(`company_name = $${idx++}`);
      params.push(patch.company_name || null);
    }
    if (patch.address_line1 !== undefined) {
      setClauses.push(`address_line1 = $${idx++}`);
      params.push(patch.address_line1 || null);
    }
    if (patch.city !== undefined) {
      setClauses.push(`city = $${idx++}`);
      params.push(patch.city || null);
    }
    if (patch.state !== undefined) {
      setClauses.push(`state = $${idx++}`);
      params.push(patch.state || null);
    }
    if (patch.zip !== undefined) {
      setClauses.push(`zip = $${idx++}`);
      params.push(patch.zip || null);
    }
    if (patch.relationship_type !== undefined) {
      setClauses.push(`relationship_type = $${idx++}`);
      params.push(patch.relationship_type);
    }
    if (patch.travel_rule !== undefined) {
      setClauses.push(`travel_rule = $${idx++}`);
      params.push(patch.travel_rule);
    }
    if (patch.custom_included_one_way_miles !== undefined) {
      setClauses.push(`custom_included_one_way_miles = $${idx++}`);
      params.push(patch.custom_included_one_way_miles);
    }
    if (patch.custom_mileage_rate_cents !== undefined) {
      setClauses.push(`custom_mileage_rate_cents = $${idx++}`);
      params.push(patch.custom_mileage_rate_cents);
    }
    if (patch.custom_travel_time_rate_cents !== undefined) {
      setClauses.push(`custom_travel_time_rate_cents = $${idx++}`);
      params.push(patch.custom_travel_time_rate_cents);
    }
    if (patch.minimum_project_value_exempt !== undefined) {
      setClauses.push(`minimum_project_value_exempt = $${idx++}`);
      params.push(patch.minimum_project_value_exempt);
    }
    if (patch.primary_property_id !== undefined) {
      setClauses.push(`primary_property_id = $${idx++}`);
      params.push(patch.primary_property_id);
    }
    params.push(id, session.accountId);

    const result = await client.query(
      `UPDATE clients SET ${setClauses.join(", ")}, updated_at = now()
       WHERE id = $${idx++} AND account_id = $${idx}
       RETURNING *`,
      params
    );
    const updated = result.rows[0];
    if (typeof updated?.notes === "string" && updated.notes.length > 5000) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Notes would pass 5000 characters", traceId: session.traceId } },
        { status: 422 },
      );
    }

    await appendAuditLog(client, {
      account_id: session.accountId,
      entity_type: "client",
      entity_id: id,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      old_value: before.rows[0],
      new_value: updated,
    });

    await client.query("COMMIT");
    return NextResponse.json({ data: updated });
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error("[clients PATCH]", err, { traceId: session.traceId, clientId: id });
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Failed to update customer", traceId: session.traceId } },
      { status: 500 }
    );
  } finally {
    client.release();
  }
});

export const DELETE = withRole(["owner", "admin"], async (request: NextRequest, session: AuthSession) => {
  const id = getPathId(request.nextUrl.pathname);

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_user_id', $1, true), set_config('app.current_account_id', $2, true), set_config('app.current_role', $3, true), set_config('app.client', $4, true)`,
      [session.userId, session.accountId, session.role, session.client ?? ""]
    );

    await enforceRevision(expectedRevision(request), () => clientRevision(client, session.accountId, id, "update"));
    const existing = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM clients WHERE id = $1 AND account_id = $2`,
      [id, session.accountId]
    );
    if (existing.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Customer not found", traceId: session.traceId } },
        { status: 404 }
      );
    }

    // Check for dependencies
    const deps = await client.query<{
      job_count: string;
      estimate_count: string;
      invoice_count: string;
      property_count: string;
      property_contact_count: string;
      work_order_count: string;
      message_count: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM jobs WHERE client_id = $1) AS job_count,
         (SELECT COUNT(*) FROM estimates WHERE client_id = $1) AS estimate_count,
         (SELECT COUNT(*) FROM invoices WHERE client_id = $1) AS invoice_count,
         (SELECT COUNT(*) FROM properties WHERE client_id = $1) AS property_count,
         (SELECT COUNT(*) FROM property_contacts WHERE client_id = $1) AS property_contact_count,
         (SELECT COUNT(*) FROM work_orders WHERE client_id = $1) AS work_order_count,
         (SELECT COUNT(*) FROM communications_log WHERE client_id = $1) AS message_count`,
      [id]
    );
    const d = deps.rows[0];
    const blocked: string[] = [];
    if (Number(d.job_count) > 0) blocked.push(`${d.job_count} job(s)`);
    if (Number(d.estimate_count) > 0) blocked.push(`${d.estimate_count} estimate(s)`);
    if (Number(d.invoice_count) > 0) blocked.push(`${d.invoice_count} invoice(s)`);
    if (Number(d.property_count) > 0) blocked.push(`${d.property_count} propert(ies)`);
    if (Number(d.property_contact_count) > 0) blocked.push(`${d.property_contact_count} property contact(s)`);
    if (Number(d.work_order_count) > 0) blocked.push(`${d.work_order_count} work order(s)`);
    if (Number(d.message_count) > 0) blocked.push(`${d.message_count} message(s)`);

    if (blocked.length > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: {
            code: "DEPENDENT_RECORDS",
            message: `Cannot delete customer "${existing.rows[0].name}" — ${blocked.join(", ")} still reference it.`,
            traceId: session.traceId,
          },
        },
        { status: 409 }
      );
    }

    await client.query(`DELETE FROM clients WHERE id = $1`, [id]);
    await appendAuditLog(client, {
      account_id: session.accountId,
      entity_type: "client",
      entity_id: id,
      action: "delete",
      actor_id: session.userId,
      trace_id: session.traceId,
      old_value: { name: existing.rows[0].name },
    });

    await client.query("COMMIT");
    return NextResponse.json({ deleted: true });
  } catch (err) {
    await client.query("ROLLBACK");
    if (err instanceof RevisionConflict) return revisionConflictResponse(session.traceId);
    logger.error("[clients DELETE]", err, { traceId: session.traceId, clientId: id });
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Failed to delete customer", traceId: session.traceId } },
      { status: 500 }
    );
  } finally {
    client.release();
  }
});
