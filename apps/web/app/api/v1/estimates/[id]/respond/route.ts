import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getPool } from "@/lib/db";
import { logger } from "@/lib/logger";
import { getEnv } from "@/lib/env";
import { writeWorkflowEvent } from "@/lib/workflow-events";
import { createJobFromEstimate, getAccountOwnerUserId } from "@/lib/estimates/create-job-db";
import { createApprovalArtifacts } from "@/lib/estimates/approve";
import { requestDepositAfterApproval } from "@/lib/estimates/deposit-request";
import { advanceBookingRequestForEstimate } from "@/lib/booking-requests/advance-stage";
import { readCappedText } from "@/lib/http/body";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/estimates/[id]/respond
 *
 * Public endpoint — no session required. Called by the /estimate/respond
 * confirmation page (the client clicks "Approve/Decline" there, which
 * submits a form POST, keeping GET read-only and safe from bot prefetch).
 *
 * Body (form-encoded or JSON): { action: "approve"|"decline", token: "<jwt>" }
 *
 * Uses an atomic UPDATE ... WHERE status IN ('draft','sent') RETURNING id
 * to enforce first-writer-wins with no TOCTOU race.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const parts = request.nextUrl.pathname.split("/");
  const id = parts.at(-2)!;

  const origin = (process.env.APP_URL ?? "").replace(/\/$/, "") || request.nextUrl.origin;
  const thanksUrl = (a: string) => `${origin}/estimate/thanks?action=${a}`;
  const errorUrl = `${origin}/estimate/thanks?action=error`;

  let action: string | null = null;
  let token: string | null = null;

  const read = await readCappedText(request);
  if (!read.ok && read.status === 413) return NextResponse.json({ error: "Request too large" }, { status: 413 });
  if (!read.ok) return NextResponse.redirect(errorUrl);

  const ct = request.headers.get("content-type") ?? "";
  if (ct.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(read.text);
    action = params.get("action");
    token = params.get("token");
  } else {
    try {
      const body = JSON.parse(read.text) as { action?: string; token?: string };
      action = typeof body?.action === "string" ? body.action : null;
      token = typeof body?.token === "string" ? body.token : null;
    } catch {
      return NextResponse.redirect(errorUrl);
    }
  }

  if (!token || (action !== "approve" && action !== "decline")) {
    return NextResponse.redirect(errorUrl);
  }

  try {
    const secret = new TextEncoder().encode(getEnv().AUTH_SECRET);
    const { payload } = await jwtVerify(token, secret);

    if (payload.estimateId !== id || payload.action !== action) {
      return NextResponse.redirect(errorUrl);
    }
  } catch {
    return NextResponse.redirect(errorUrl);
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    const newStatus = action === "approve" ? "approved" : "declined";

    // A Good/Better/Best estimate is approved in the portal, where the customer
    // picks an option. The email link never guesses one (TASK-181).
    if (action === "approve") {
      const { rows: modeRows } = await client.query<{ presentation_mode: string; share_token: string | null }>(
        `SELECT presentation_mode, share_token FROM estimates WHERE id = $1`,
        [id],
      );
      if (modeRows[0]?.presentation_mode === "multi_option") {
        await client.query("ROLLBACK");
        return NextResponse.redirect(
          modeRows[0].share_token ? `${origin}/portal/estimates/${modeRows[0].share_token}` : errorUrl,
        );
      }
    }

    // Atomic first-writer-wins: only transitions from draft/sent.
    // If status is already approved/declined/expired, RETURNING returns nothing
    // and we treat it as idempotent success.
    const { rows } = await client.query<{ id: string; account_id: string }>(
      `UPDATE estimates
       SET status = $1, updated_at = now()
       WHERE id = $2 AND status IN ('draft', 'sent')
       RETURNING id, account_id`,
      [newStatus, id]
    );

    if (rows.length > 0) {
      const { account_id } = rows[0];
      const eventType = action === "approve" ? "estimate.approved" : "estimate.declined";

      // Audit log + workflow event (non-critical)
      await Promise.all([
        client.query(
          `INSERT INTO audit_log
             (account_id, entity_type, entity_id, action, actor_id, old_value, new_value)
           VALUES ($1, 'estimate', $2, 'update', NULL, $3, $4)`,
          [
            account_id,
            id,
            JSON.stringify({ status: "draft_or_sent" }),
            JSON.stringify({ status: newStatus, responded_at: new Date().toISOString(), via: "email_link" }),
          ]
        ),
        writeWorkflowEvent(client, {
          accountId: account_id,
          eventType,
          entityType: "estimate",
          entityId: id,
        }),
      ]).catch((err) => logger.error("estimate respond: audit/event writes failed", err, { estimateId: id }));

      const { emitAttentionEvent } = await import("@/lib/attention");
      await emitAttentionEvent(client, {
        accountId: account_id,
        type: action === "approve" ? "estimate.approved" : "estimate.declined",
        entityType: "estimate",
        entityId: id,
        title: action === "approve" ? "Estimate approved" : "Estimate declined",
        href: `/app/estimates/${id}`,
        dedupeKey: `estimate.${newStatus}:${id}`,
      });

      // On approval: auto-create job + deposit invoice, matching portal and
      // admin paths. Uses savepoints so artifact failures never block the
      // customer's approval confirmation.
      if (action === "approve") {
        const ownerId = await getAccountOwnerUserId(client, account_id);
        if (ownerId) {
          // Set RLS session context so INSERT policies on jobs/invoices pass.
          await client.query(
            `SELECT set_config('app.current_user_id', $1, true),
                    set_config('app.current_account_id', $2, true),
                    set_config('app.current_role', 'owner', true)`,
            [ownerId, account_id]
          );

          // Auto-create or link job (non-fatal). CLIENT_RECENT_WORK skips spawn.
          await client.query("SAVEPOINT before_auto_job");
          try {
            await createJobFromEstimate({ client, estimateId: id, accountId: account_id, createdBy: ownerId });
            await client.query("RELEASE SAVEPOINT before_auto_job");
          } catch (jobErr) {
            await client.query("ROLLBACK TO SAVEPOINT before_auto_job");
            await client.query("RELEASE SAVEPOINT before_auto_job");
            const je = jobErr as Error & { code?: string; recentWork?: unknown };
            if (je.code === "CLIENT_RECENT_WORK") {
              logger.info("email approve: skipped job spawn — client recent work", {
                estimateId: id,
                recentWork: je.recentWork,
              });
            } else {
              logger.error("email approve: auto-create job failed (non-fatal)", jobErr, { estimateId: id });
            }
          }

          // Create deposit invoice + action item (non-fatal)
          await client.query("SAVEPOINT before_artifacts");
          try {
            await createApprovalArtifacts(client, { estimateId: id, accountId: account_id, userId: ownerId });
            await client.query("RELEASE SAVEPOINT before_artifacts");
          } catch (artifactErr) {
            await client.query("ROLLBACK TO SAVEPOINT before_artifacts");
            await client.query("RELEASE SAVEPOINT before_artifacts");
            logger.error("email approve: auto-create artifacts failed (non-fatal)", artifactErr, { estimateId: id });
          }

          // Won: convert linked booking request
          await advanceBookingRequestForEstimate(client, {
            accountId: account_id,
            estimateId: id,
            target: "converted",
            actorId: ownerId,
            note: "Estimate approved via email link",
          }).catch((err) =>
            logger.error("email approve: booking request convert failed (non-fatal)", err, { estimateId: id })
          );
        }
      } else if (action === "decline") {
        await advanceBookingRequestForEstimate(client, {
          accountId: account_id,
          estimateId: id,
          target: "lost",
          closedReason: "estimate_declined",
          note: "Estimate declined via email link",
        }).catch((err) =>
          logger.error("email decline: booking request lost failed (non-fatal)", err, { estimateId: id })
        );
      }
    }

    await client.query("COMMIT");
    // TASK-182: send the deposit request once the approval is committed.
    if (action === "approve") await requestDepositAfterApproval(id);
    return NextResponse.redirect(thanksUrl(action));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    logger.error("POST /api/v1/estimates/[id]/respond error", error, { estimateId: id, action });
    return NextResponse.redirect(errorUrl);
  } finally {
    client.release();
  }
}
