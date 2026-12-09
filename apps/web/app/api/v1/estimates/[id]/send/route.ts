import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { withRole } from "@/lib/auth/middleware";
import { withEstimateContext } from "@/lib/estimates/db";
import { CHANGED, expectedRevision } from "@/lib/approvals/revision";
import { estimateSendRevision, loadEstimateSendPlan } from "@/lib/estimates/send-revision";
import { ToolUserError } from "@/lib/mcp/tools/types";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";
import { sendEmail, appUrl, isEmailConfigured } from "@/lib/email/mailer";
import { estimateEmailHtml, estimateEmailText } from "@ai-fsm/email-templates";
import { getEnv } from "@/lib/env";
import { reviewEstimateGuardrails } from "@/lib/estimates/guardrails";
import { loadPricingRules } from "@/lib/pricing/settings";
import { logCommunication } from "@/lib/communications-log";
import { sendSmsViaGateway } from "@/lib/sms/gateway";
import { quoteReadyText, serviceSmsPhone } from "@/lib/sms/messages";
import { logOutboundSms } from "@/lib/sms/outbound";
import { loadEstimatePdf } from "@/lib/pdf/load";
import {
  baselineSnapshot,
  beforeSendChecklist,
  loadEstimateBaseline,
  sendBaselineGate,
} from "@/lib/estimates/baseline";
import {
  resolveEstimateExpiryDays,
  sendEstimateCascade,
} from "@/lib/workflow/cascades";

export const dynamic = "force-dynamic";

async function signToken(payload: Record<string, string>, secret: Uint8Array): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(secret);
}

export const POST = withRole(["owner", "admin"], async (request, session) => {
  const id = request.nextUrl.pathname.split("/").at(-2)!;

  // Optional body: { markOnly: true } marks the estimate sent without emailing
  // (in-person delivery, no client email, or staff override).
  // { acknowledgeCostFloor: true } sends a complete quote whose effective rate is
  // below the cost floor (TASK-194).
  const approved = expectedRevision(request);
  let markOnly = false;
  let acknowledgeCostFloor = false;
  try {
    const body = (await request.json()) as { markOnly?: unknown; acknowledgeCostFloor?: unknown };
    markOnly = body?.markOnly === true;
    acknowledgeCostFloor = body?.acknowledgeCostFloor === true;
  } catch {
    /* empty body is fine — email delivery when possible */
  }

  try {
    const result = await withEstimateContext(session, async (client) => {
      // send_estimate approval (TASK-270): the send must still be the one the
      // owner approved (same updated_at, recipient and total), checked under lock.
      if (approved) {
        let current: string | null = null;
        try {
          current = estimateSendRevision(await loadEstimateSendPlan(client, session.accountId, id, true));
        } catch (err) {
          if (!(err instanceof ToolUserError)) throw err;
        }
        if (current === null || approved.value === undefined || approved.value !== current) {
          return { status: 409, code: "CONFLICT", message: CHANGED };
        }
      }

      const { rows, rowCount } = await client.query(
        `SELECT e.id, e.status, e.job_id, e.total_cents, e.deposit_cents, e.balance_cents,
                e.expires_at, e.notes, e.sent_at, e.share_token,
                e.trip_count, e.requires_drying_or_curing, e.difficult_access,
                e.old_house_risk, e.coordination_required, e.finish_expectation,
                e.travel_surcharge_cents, e.risk_adjustment_cents,
                e.minimum_service_override_reason,
                c.id AS client_id, c.name AS client_name, c.email AS client_email,
                c.phone AS client_phone, c.sms_consent, c.preferred_contact,
                (SELECT COUNT(*)::int FROM estimate_line_items eli
                 WHERE eli.estimate_id = e.id AND eli.visible_to_customer = true) AS line_item_count
         FROM estimates e
         JOIN clients c ON c.id = e.client_id
         WHERE e.id = $1 AND e.account_id = $2`,
        [id, session.accountId]
      );

      if (!rowCount || rowCount === 0) return { status: 404 };

      const est = rows[0] as {
        id: string; status: string; job_id: string | null; total_cents: number;
        deposit_cents: number; balance_cents: number;
        expires_at: string | null; notes: string | null; sent_at: string | null;
        share_token: string;
        trip_count: "one_trip" | "multi_trip";
        requires_drying_or_curing: boolean;
        difficult_access: boolean;
        old_house_risk: boolean;
        coordination_required: boolean;
        finish_expectation: "basic" | "clean" | "premium";
        travel_surcharge_cents: number;
        risk_adjustment_cents: number;
        minimum_service_override_reason: "bundled" | "membership_included" | "promo" | "owner_approved" | null;
        client_id: string; client_name: string; client_email: string | null;
        client_phone: string | null; sms_consent: boolean; preferred_contact: string | null;
        line_item_count: number;
      };

      if (["approved", "declined", "expired"].includes(est.status)) {
        return { status: 422, message: `Cannot send a ${est.status} estimate` };
      }

      // Hourly baseline (TASK-194): missing hours or costs block a first send; a price
      // below the cost floor needs an acknowledgment; the result is frozen at send.
      let frozenBaseline: string | null = null;
      if (est.status === "draft") {
        const baseline = await loadEstimateBaseline(client, id, session.accountId);
        if (baseline) {
          const gate = sendBaselineGate({
            optionQuote: baseline.optionQuote,
            input: baseline.input,
            result: baseline.result,
            acknowledged: acknowledgeCostFloor || baseline.costFloorAckAt != null,
          });
          if (gate.kind === "incomplete") {
            const checklist = beforeSendChecklist(gate.missing, baseline.lines);
            return {
              status: 422,
              code: "BASELINE_INCOMPLETE",
              message: `Before you can send: ${checklist.map((row) => row.label).join("; ")}.`,
              details: { missing: gate.missing, checklist },
            };
          }
          if (gate.kind === "ack_required") {
            return {
              status: 409,
              code: "COST_FLOOR_ACK_REQUIRED",
              message: `This price pays $${(gate.effectiveRateCents / 100).toFixed(2)}/h after costs, below your $${(gate.costFloorCents / 100).toFixed(2)}/h cost floor. Confirm to send it anyway.`,
              details: { effectiveRateCents: gate.effectiveRateCents, costFloorCents: gate.costFloorCents },
            };
          }
          if (gate.kind === "ok") {
            if (baseline.result.belowCostFloor && baseline.costFloorAckAt == null) {
              await client.query(
                `UPDATE estimates SET cost_floor_ack_at = now(), cost_floor_ack_by = $2 WHERE id = $1`,
                [id, session.userId],
              );
            }
            frozenBaseline = JSON.stringify(baselineSnapshot(baseline.input, baseline.result));
          }
        }
      }

      const { rules: pricingRules } = await loadPricingRules(client, session.accountId);
      const pricingReview = reviewEstimateGuardrails({
        ...est,
        margin_pct: null,
        has_ma_regulated_items: false,
        line_item_count: est.line_item_count,
      }, pricingRules);
      await client.query(
        `UPDATE estimates
         SET pricing_review_status = $1,
             pricing_reviewed_at = now(),
             pricing_reviewed_by = $2,
             updated_at = now()
         WHERE id = $3`,
        [pricingReview.status, session.userId, id]
      );

      if (pricingReview.blockers.length > 0) {
        return {
          status: 409,
          code: "PRICING_REVIEW_BLOCKED",
          message: pricingReview.blockers.map((b) => b.message).join(" "),
          details: pricingReview,
        };
      }

      // Mark-as-sent without email: no client email, explicit markOnly, or SMTP off.
      // Staff must be able to progress the workflow after in-person / verbal delivery.
      const textPhone = serviceSmsPhone({
        sms_consent: est.sms_consent,
        preferred_contact: est.preferred_contact,
        phone: est.client_phone,
      });
      const skipEmail =
        markOnly ||
        !est.client_email ||
        process.env.E2E_SKIP_EMAIL_DELIVERY === "1" ||
        !isEmailConfigured();

      // No email, but they asked for texts: the quote link goes out as a text.
      // markOnly stays a silent handoff (in person).
      if (skipEmail && textPhone && !markOnly) {
        const viewUrl = `${appUrl()}/portal/estimates/${est.share_token}`;
        const estimateRef = id.slice(0, 8).toUpperCase();
        const sms = await sendSmsViaGateway({ phone: textPhone, message: quoteReadyText(estimateRef, viewUrl) });
        await logOutboundSms({
          phone: textPhone,
          accountId: session.accountId,
          clientId: est.client_id,
          jobId: est.job_id,
          bodyPreview: quoteReadyText(estimateRef, viewUrl),
          outcome: sms.ok ? "sent" : "failed",
          externalId: sms.ok ? sms.messageId : null,
          initiatedBy: session.userId, isAutomated: true,
        });
        if (!sms.ok) return { status: 502, message: `Text send failed: ${sms.error}` };
        if (est.status === "draft") {
          await sendEstimateCascade(client, {
            estimateId: id,
            accountId: session.accountId,
            userId: session.userId,
            traceId: session.traceId,
            jobId: est.job_id,
          });
          await client.query(
            `UPDATE estimates SET status = 'sent', sent_at = now(), updated_at = now(),
                    baseline_snapshot = COALESCE($2::jsonb, baseline_snapshot)
             WHERE id = $1`,
            [id, frozenBaseline],
          );
        }
        await appendAuditLog(client, {
          account_id: session.accountId,
          entity_type: "estimate",
          entity_id: id,
          action: "update",
          actor_id: session.userId,
          trace_id: session.traceId,
          old_value: { status: est.status },
          new_value: { status: est.status === "draft" ? "sent" : est.status, sent_via: "sms" },
        });
        return { status: 200, sentTo: textPhone, emailSkipped: true };
      }

      if (skipEmail) {
        if (est.status === "draft") {
          await sendEstimateCascade(client, {
            estimateId: id,
            accountId: session.accountId,
            userId: session.userId,
            traceId: session.traceId,
            jobId: est.job_id,
          });
          await client.query(
            `UPDATE estimates SET status = 'sent', sent_at = now(), updated_at = now(),
                    baseline_snapshot = COALESCE($2::jsonb, baseline_snapshot)
             WHERE id = $1`,
            [id, frozenBaseline],
          );
        }
        await appendAuditLog(client, {
          account_id: session.accountId,
          entity_type: "estimate",
          entity_id: id,
          action: "update",
          actor_id: session.userId,
          trace_id: session.traceId,
          old_value: { status: est.status },
          new_value: {
            status: est.status === "draft" ? "sent" : est.status,
            email_skipped: true,
            mark_only: markOnly || !est.client_email,
          },
        });
        return { status: 200, sentTo: null, emailSkipped: true };
      }

      const secret = new TextEncoder().encode(getEnv().AUTH_SECRET);
      const [approveToken, declineToken] = await Promise.all([
        signToken({ estimateId: id, action: "approve" }, secret),
        signToken({ estimateId: id, action: "decline" }, secret),
      ]);

      const base = appUrl();
      // Links go to the confirmation page (GET read-only), not the API.
      // The confirmation page renders a POST form to do the actual mutation.
      const approveUrl = `${base}/estimate/respond?action=approve&token=${encodeURIComponent(approveToken)}`;
      const declineUrl = `${base}/estimate/respond?action=decline&token=${encodeURIComponent(declineToken)}`;
      const viewUrl = `${base}/portal/estimates/${est.share_token}`;
      const estimateRef = id.slice(0, 8).toUpperCase();

      // Attach the estimate as a PDF (best-effort — never block the email).
      let pdf: Awaited<ReturnType<typeof loadEstimatePdf>> = null;
      try {
        pdf = await loadEstimatePdf(client, session.accountId, id);
      } catch (err) {
        logger.warn("[estimates/send] PDF render failed; sending without attachment", {
          estimateId: id,
          error: (err as Error).message,
        });
      }

      const expiresStr = est.expires_at
        ? new Date(est.expires_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
        : est.status === "draft"
          ? new Date(
              Date.now() +
                (await resolveEstimateExpiryDays(client, session.accountId)) * 86_400_000
            ).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
          : null;

      // Narrowed: skipEmail returned early when client_email was missing.
      const toEmail = est.client_email as string;
      const emailResult = await sendEmail({
        to: toEmail,
        subject: `Estimate ${estimateRef} from Dovetails Services LLC`,
        html: estimateEmailHtml({
          estimateRef,
          clientName: est.client_name,
          totalCents: est.total_cents,
          depositCents: est.deposit_cents,
          balanceCents: est.balance_cents,
          expiresStr,
          notes: est.notes,
          approveUrl,
          declineUrl,
          viewUrl,
        }),
        text: estimateEmailText({
          estimateRef,
          clientName: est.client_name,
          totalCents: est.total_cents,
          depositCents: est.deposit_cents,
          balanceCents: est.balance_cents,
          expiresStr,
          notes: est.notes,
          approveUrl,
          declineUrl,
          viewUrl,
        }),
        attachments: pdf
          ? [{ filename: pdf.filename, content: pdf.bytes, contentType: "application/pdf" }]
          : undefined,
      });

      if (!emailResult.ok) {
        await logCommunication({
          accountId: session.accountId,
          channel: "email",
          direction: "outbound",
          outcome: "failed",
          clientId: est.client_id,
          bodyPreview: `Estimate ${estimateRef} from Dovetails Services LLC`,
          initiatedBy: session.userId, isAutomated: true,
          externalId: emailResult.error ?? null,
        });
        return { status: 502, message: `Email send failed: ${emailResult.error}` };
      }

      await logCommunication({
        accountId: session.accountId,
        channel: "email",
        direction: "outbound",
        outcome: "sent",
        clientId: est.client_id,
        bodyPreview: `Estimate ${estimateRef} from Dovetails Services LLC`,
        initiatedBy: session.userId, isAutomated: true,
      });

      if (textPhone) {
        const smsBody = quoteReadyText(estimateRef, viewUrl);
        const sms = await sendSmsViaGateway({ phone: textPhone, message: smsBody });
        await logOutboundSms({
          phone: textPhone,
          accountId: session.accountId,
          clientId: est.client_id,
          jobId: est.job_id,
          bodyPreview: smsBody,
          outcome: sms.ok ? "sent" : "failed",
          externalId: sms.ok ? sms.messageId : null,
          initiatedBy: session.userId, isAutomated: true,
        });
        if (!sms.ok) {
          logger.warn("[estimates/send] text failed after email", { estimateId: id, error: sms.error });
        }
      }

      // Only the draft→sent transition writes sent_at. The estimate
      // immutability invariant (migration 004) forbids changing sent_at once
      // the estimate is in sent state, so a re-send must not touch it — the
      // send is recorded via the communications + audit log.
      if (est.status === "draft") {
        await sendEstimateCascade(client, {
          estimateId: id,
          accountId: session.accountId,
          userId: session.userId,
          traceId: session.traceId,
          jobId: est.job_id,
        });
        await client.query(
          `UPDATE estimates SET status = 'sent', sent_at = now(), updated_at = now(),
                  baseline_snapshot = COALESCE($2::jsonb, baseline_snapshot)
           WHERE id = $1`,
          [id, frozenBaseline],
        );
      }

      await appendAuditLog(client, {
        account_id: session.accountId,
        entity_type: "estimate",
        entity_id: id,
        action: "update",
        actor_id: session.userId,
        trace_id: session.traceId,
        old_value: { status: est.status, sent_at: est.sent_at },
        new_value: { sent_to: toEmail, status: est.status === "draft" ? "sent" : est.status },
      });

      return { status: 200, sentTo: toEmail };
    });

    if (result.status === 404) {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Estimate not found" } }, { status: 404 });
    }
    if (result.status !== 200) {
      return NextResponse.json(
        {
          error: {
            code: result.code ?? "SEND_ERROR",
            message: result.message,
            details: result.details,
          },
        },
        { status: result.status }
      );
    }

    return NextResponse.json({
      sent: true,
      sentTo: result.sentTo ?? null,
      emailSkipped: result.emailSkipped === true,
    });
  } catch (error) {
    logger.error("POST /api/v1/estimates/[id]/send error", error, { traceId: session.traceId });
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Failed to send estimate", traceId: session.traceId } },
      { status: 500 }
    );
  }
});
