import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRole } from "@/lib/auth/middleware";
import type { AuthSession } from "@/lib/auth/middleware";
import { queryOneForSession, withDbSession } from "@/lib/db";
import { enforceRevision, expectedRevision, RevisionConflict, revisionConflictResponse } from "@/lib/approvals/revision";
import { textRevision } from "@/lib/sms/send-revision";
import { amountDueCents } from "@/lib/invoices/payments";
import { logger } from "@/lib/logger";
import { normalizePhone } from "@/lib/phone";
import { isSmsGatewayConfigured, sendSmsViaGateway } from "@/lib/sms/gateway";
import {
  findActiveJobForClient,
  logOutboundSms,
} from "@/lib/sms/outbound";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  message: z.string().min(1).max(1600),
  /** Optional job to attach the communication to */
  job_id: z.string().uuid().optional().nullable(),
  /** A billing text: the invoice it is about (must be this customer's, sent and unpaid). */
  invoice_id: z.string().uuid().optional(),
});

/**
 * POST /api/v1/clients/[id]/sms
 * Send an SMS to the client via Android SMS Gateway and log it outbound.
 */
export const POST = withRole(
  ["owner", "admin"],
  async (request: NextRequest, session: AuthSession) => {
    const clientId = request.url.match(/\/clients\/([^/]+)\/sms/)?.[1];
    if (!clientId) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Customer not found", traceId: session.traceId } },
        { status: 404 }
      );
    }

    if (!isSmsGatewayConfigured()) {
      return NextResponse.json(
        {
          error: {
            code: "NOT_CONFIGURED",
            message:
              "SMS gateway is not configured. Set SMS_GATEWAY_URL, SMS_GATEWAY_USERNAME, and SMS_GATEWAY_PASSWORD on the web service.",
            traceId: session.traceId,
          },
        },
        { status: 503 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Invalid JSON", traceId: session.traceId } },
        { status: 400 }
      );
    }
    const parsed = bodySchema.safeParse(body);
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

    // An approved chat text (x-expected-revision): refuse if the customer's
    // phone or consent, or the invoice, changed since the owner approved it.
    const invoiceId = parsed.data.invoice_id ?? null;
    try {
      await withDbSession(session, (db) =>
        enforceRevision(expectedRevision(request), () => textRevision(db, session.accountId, clientId, invoiceId, "no key update")),
      );
    } catch (err) {
      if (err instanceof RevisionConflict) return revisionConflictResponse(session.traceId);
      throw err;
    }

    const client = await queryOneForSession<{
      id: string;
      name: string;
      phone: string | null;
      sms_consent: boolean;
    }>(
        session,
      `SELECT id, name, phone, sms_consent FROM clients WHERE id = $1 AND account_id = $2`,
      [clientId, session.accountId]
    );
    if (!client) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Customer not found", traceId: session.traceId } },
        { status: 404 }
      );
    }
    if (!client.sms_consent) {
      return NextResponse.json(
        {
          error: {
            code: "SMS_OPTED_OUT",
            message:
              "This customer has not consented to SMS (or opted out via STOP). Use phone/email, or ask them to reply START / re-opt in on booking.",
            traceId: session.traceId,
          },
        },
        { status: 403 }
      );
    }
    if (!client.phone) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Customer has no phone number on file",
            traceId: session.traceId,
          },
        },
        { status: 422 }
      );
    }

    const phone = normalizePhone(client.phone);
    if (!phone) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: `Customer phone "${client.phone}" is not a valid mobile number`,
            traceId: session.traceId,
          },
        },
        { status: 422 }
      );
    }

    let invoiceJobId: string | null = null;
    if (invoiceId) {
      const inv = await queryOneForSession<{ status: string; job_id: string | null; total_cents: number; paid_cents: number; deposit_cents: number }>(
        session,
        `SELECT status, job_id, total_cents, paid_cents, deposit_cents FROM invoices
          WHERE id = $1 AND account_id = $2 AND client_id = $3`,
        [invoiceId, session.accountId, clientId]
      );
      const refusal = !inv
        ? "Invoice not found for this customer"
        : inv.status === "draft"
          ? "This invoice hasn't been sent yet; send it first"
          : inv.status === "void"
            ? "This invoice is void"
            : amountDueCents(inv.total_cents, Number(inv.paid_cents ?? 0), inv.deposit_cents) <= 0
              ? "Nothing is due on this invoice"
              : null;
      if (refusal) {
        return NextResponse.json(
          { error: { code: inv ? "REJECTED" : "NOT_FOUND", message: refusal, traceId: session.traceId } },
          { status: inv ? 422 : 404 }
        );
      }
      invoiceJobId = inv!.job_id;
    }

    let jobId = parsed.data.job_id ?? invoiceJobId;
    if (jobId) {
      const job = await queryOneForSession<{ id: string }>(
        session,
        `SELECT id FROM jobs WHERE id = $1 AND account_id = $2 AND client_id = $3`,
        [jobId, session.accountId, clientId]
      );
      if (!job) {
        return NextResponse.json(
          { error: { code: "NOT_FOUND", message: "Job not found for this customer", traceId: session.traceId } },
          { status: 404 }
        );
      }
    } else {
      jobId = await findActiveJobForClient(session.accountId, clientId);
    }

    const message = parsed.data.message.trim();
    const sendResult = await sendSmsViaGateway({ phone, message });

    if (!sendResult.ok) {
      await logOutboundSms({
      phone,
        accountId: session.accountId,
        clientId,
        jobId,
        bodyPreview: message,
        outcome: "failed",
        externalId: null,
        initiatedBy: session.userId,
      });
      logger.warn("[clients sms] gateway send failed", {
        traceId: session.traceId,
        clientId,
        error: sendResult.error,
        status: sendResult.status,
      });
      return NextResponse.json(
        {
          error: {
            code: "SMS_SEND_FAILED",
            message: sendResult.error,
            traceId: session.traceId,
          },
        },
        { status: 502 }
      );
    }

    const commsId = await logOutboundSms({
      phone,
      accountId: session.accountId,
      clientId,
      jobId,
      bodyPreview: message,
      outcome: "sent",
      externalId: sendResult.messageId,
      initiatedBy: session.userId,
    });

    logger.info("[clients sms] sent", {
      traceId: session.traceId,
      clientId,
      jobId,
      messageId: sendResult.messageId,
      communicationId: commsId,
    });

    return NextResponse.json({
      data: {
        communication_id: commsId,
        message_id: sendResult.messageId,
        phone,
        job_id: jobId,
        outcome: "sent",
      },
    });
  }
);
