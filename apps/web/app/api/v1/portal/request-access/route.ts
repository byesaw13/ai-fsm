import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { z } from "zod";
import { query } from "@/lib/db";
import { sendEmail, appUrl } from "@/lib/email/mailer";
import { normalizePhone } from "@/lib/phone";
import { isSmsGatewayConfigured, sendSmsViaGateway } from "@/lib/sms/gateway";
import { checkRateLimit, getClientIp, LOGIN_RATE_LIMIT, RECIPIENT_SEND_LIMIT } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { CLIENT_CAN_RECEIVE_REQUESTED_SMS_SQL } from "@/lib/sms/outbound";
import { readJsonCapped } from "@/lib/http/body";
import { escapeHtml } from "@ai-fsm/email-templates";

const schema = z.union([
  z.object({ email: z.string().email() }),
  z.object({ phone: z.string().min(7).max(30) }),
]);

type ClientMatch = { id: string; name: string; can_text: boolean };

// A client who texted STOP or opted out in the portal never gets a sign-in text.
const CAN_TEXT_SQL = CLIENT_CAN_RECEIVE_REQUESTED_SMS_SQL;

/**
 * At most RECIPIENT_SEND_LIMIT sign-in links per recipient, whichever client
 * asks (each text costs money; many addresses could otherwise spam one
 * customer). Over the cap nothing is sent and the response is unchanged, so
 * it reveals nothing about the account.
 */
function recipientAllowed(recipientKey: string, traceId: string): boolean {
  const allowed = checkRateLimit(`portal-access-to:${recipientKey}`, RECIPIENT_SEND_LIMIT).allowed;
  if (!allowed) logger.warn("portal sign-in link not sent: recipient hourly cap reached", { traceId, channel: recipientKey.split(":")[0] });
  return allowed;
}

export async function POST(request: NextRequest) {
  const traceId = randomUUID();

  const rl = checkRateLimit(`portal-access:${getClientIp(request)}`, LOGIN_RATE_LIMIT);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many requests. Try again later.", traceId } },
      { status: 429 }
    );
  }

  const read = await readJsonCapped(request);
  if (!read.ok) {
    return NextResponse.json(
      read.status === 413
        ? { error: { code: "PAYLOAD_TOO_LARGE", message: "Request too large", traceId } }
        : { error: { code: "INVALID_JSON", message: "Invalid request body", traceId } },
      { status: read.status }
    );
  }
  const body = read.value;

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "A valid email address or phone number is required", traceId } },
      { status: 400 }
    );
  }

  // The historical-import account shares names/emails with live clients; only
  // the live (booking) account signs in when it is configured.
  const accountId = process.env.BOOKING_ACCOUNT_ID || null;

  if ("email" in parsed.data) {
    const email = parsed.data.email;
    const [client] = await query<ClientMatch>(
      `SELECT c.id, c.name, ${CAN_TEXT_SQL} AS can_text FROM clients c
       WHERE lower(c.email) = lower($1) AND ($2::uuid IS NULL OR c.account_id = $2)
       ORDER BY c.created_at LIMIT 1`,
      [email, accountId]
    );
    if (client && recipientAllowed(`email:${email.trim().toLowerCase()}`, traceId)) {
      const verifyUrl = await createLoginLink(client.id);
      await sendEmail({
        to: email,
        subject: "Your Dovetails portal link",
        html: magicLinkHtml(client.name, verifyUrl),
        text: [
          `Hi ${client.name},`,
          "",
          "Click the link below to access your Dovetails account portal.",
          "This link expires in 1 hour and can only be used once.",
          "",
          verifyUrl,
          "",
          "If you didn't request this, you can safely ignore this email.",
        ].join("\n"),
      });
    }
  } else {
    const phone = normalizePhone(parsed.data.phone);
    if (phone && isSmsGatewayConfigured()) {
      const last10 = phone.replace(/\D/g, "").slice(-10);
      const [client] = await query<ClientMatch>(
        `SELECT c.id, c.name, ${CAN_TEXT_SQL} AS can_text FROM clients c
         WHERE right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 10) = $1
           AND ($2::uuid IS NULL OR c.account_id = $2)
         ORDER BY c.created_at LIMIT 1`,
        [last10, accountId]
      );
      if (client?.can_text && recipientAllowed(`phone:${last10}`, traceId)) {
        const verifyUrl = await createLoginLink(client.id);
        // ponytail: not logged to communications_log — the body is a live login token.
        const sent = await sendSmsViaGateway({
          phone,
          message: `Dovetails: your sign-in link (expires in 1 hour): ${verifyUrl} Reply STOP to opt out.`,
        });
        if (!sent.ok) logger.warn("portal sign-in SMS failed", { traceId, error: sent.error });
      }
    }
  }

  // Always respond OK — don't reveal whether the email or phone is registered
  return NextResponse.json({ ok: true });
}

async function createLoginLink(clientId: string): Promise<string> {
  const links = await query<{ token: string }>(
    `INSERT INTO portal_magic_links (client_id, expires_at)
     VALUES ($1, now() + interval '1 hour')
     RETURNING token::text`,
    [clientId]
  );
  return `${appUrl()}/api/v1/portal/auth/verify?token=${links[0].token}`;
}

function magicLinkHtml(name: string, url: string): string {
  const firstName = name.split(" ")[0];
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:520px;margin:48px auto;background:#fff;border-radius:10px;border:1px solid #e5e7eb;padding:40px;">
    <h1 style="margin:0 0 6px;font-size:22px;font-weight:700;color:#111;">Your portal link</h1>
    <p style="margin:0 0 24px;color:#6b7280;font-size:15px;">Hi ${escapeHtml(firstName)}, click below to access your account.</p>
    <a href="${url}"
       style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:13px 28px;border-radius:7px;font-size:15px;font-weight:600;letter-spacing:.01em;">
      Open my portal
    </a>
    <p style="margin:28px 0 0;font-size:12px;color:#9ca3af;line-height:1.5;">
      This link expires in 1 hour and can only be used once.<br>
      If you didn't request this, no action is needed.
    </p>
  </div>
</body>
</html>`;
}
