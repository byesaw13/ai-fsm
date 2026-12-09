import { NextResponse } from "next/server";
import { withRole } from "@/lib/auth/middleware";
import { withInvoiceContext } from "@/lib/invoices/db";
import { appendAuditLog } from "@/lib/db/audit";
import { logger } from "@/lib/logger";
import { getPathId } from "@/lib/route-utils";
import { enforceRevision, expectedRevision, paymentRevision, RevisionConflict, revisionConflictResponse } from "@/lib/approvals/revision";

export const dynamic = "force-dynamic";

// === Delete Payment (DELETE /api/v1/payments/[id]) ===
// Owner-only. Deletes the payment; the payment trigger updates the invoice.

export const DELETE = withRole(["owner"], async (request, session) => {
  const paymentId = getPathId(request.nextUrl.pathname);
  const expected = expectedRevision(request);

  try {
    await withInvoiceContext(session, async (client) => {
      await enforceRevision(expected, () => paymentRevision(client, session.accountId, paymentId, "update"));
      // Fetch the payment to get invoice_id
      const paymentResult = await client.query<{
        id: string;
        invoice_id: string;
        amount_cents: number;
        method: string;
      }>(
        `SELECT id, invoice_id, amount_cents, method
         FROM payments
         WHERE id = $1 AND account_id = $2`,
        [paymentId, session.accountId]
      );

      if (paymentResult.rowCount === 0) {
        throw Object.assign(new Error("Payment not found"), {
          code: "NOT_FOUND",
        });
      }

      const payment = paymentResult.rows[0];

      // Fetch current invoice state before deletion
      const invoiceBefore = await client.query<{
        status: string;
        paid_cents: number;
        total_cents: number;
        deposit_cents: number;
      }>(
        `SELECT status, paid_cents, total_cents, deposit_cents
         FROM invoices WHERE id = $1 FOR UPDATE`,
        [payment.invoice_id]
      );

      if (invoiceBefore.rowCount === 0) {
        throw Object.assign(new Error("Invoice not found"), {
          code: "NOT_FOUND",
        });
      }

      const invBefore = invoiceBefore.rows[0];

      // Don't allow deletion if invoice is paid or void (terminal states)
      if (invBefore.status === "paid" || invBefore.status === "void") {
        throw Object.assign(
          new Error(
            `Cannot delete payment on invoice with terminal status "${invBefore.status}"`
          ),
          { code: "IMMUTABLE_ENTITY" }
        );
      }

      // The payment trigger recalculates paid_cents and status (migration 217).
      await client.query(`DELETE FROM payments WHERE id = $1`, [paymentId]);

      const after = await client.query<{ status: string; paid_cents: number }>(
        `SELECT status, paid_cents FROM invoices WHERE id = $1`,
        [payment.invoice_id]
      );
      const { status: newStatus, paid_cents: newPaidCents } = after.rows[0];

      // Audit log for payment deletion
      await appendAuditLog(client, {
        account_id: session.accountId,
        entity_type: "payment",
        entity_id: paymentId,
        action: "delete",
        actor_id: session.userId,
        trace_id: session.traceId,
        old_value: {
          invoice_id: payment.invoice_id,
          amount_cents: payment.amount_cents,
          method: payment.method,
        },
      });

      // Audit log for invoice status change
      if (newStatus !== invBefore.status) {
        await appendAuditLog(client, {
          account_id: session.accountId,
          entity_type: "invoice",
          entity_id: payment.invoice_id,
          action: "update",
          actor_id: session.userId,
          trace_id: session.traceId,
          old_value: {
            status: invBefore.status,
            paid_cents: invBefore.paid_cents,
          },
          new_value: {
            status: newStatus,
            paid_cents: newPaidCents,
          },
        });
      }
    });

    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (error instanceof RevisionConflict) return revisionConflictResponse(session.traceId);
    const err = error as Error & { code?: string };
    if (err.code === "NOT_FOUND") {
      return NextResponse.json(
        {
          error: {
            code: "NOT_FOUND",
            message: err.message,
            traceId: session.traceId,
          },
        },
        { status: 404 }
      );
    }
    if (err.code === "IMMUTABLE_ENTITY") {
      return NextResponse.json(
        {
          error: {
            code: "IMMUTABLE_ENTITY",
            message: err.message,
            traceId: session.traceId,
          },
        },
        { status: 422 }
      );
    }
    logger.error("DELETE /api/v1/payments/[id] error", error, { traceId: session.traceId });
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "Failed to delete payment",
          traceId: session.traceId,
        },
      },
      { status: 500 }
    );
  }
});
