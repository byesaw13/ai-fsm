import { NextRequest, NextResponse } from "next/server";
import { createJob } from "@/lib/jobs/create-job";
import { z } from "zod";
import { getPool, query, queryOne } from "@/lib/db";
import { logger } from "@/lib/logger";
import { randomUUID } from "crypto";
import { normalizePhone } from "@/lib/phone";
import { getClientContext } from "@/lib/sms/context";
import { classifySms, type SmsClassification } from "@/lib/sms/classify";
import { phoneDigits } from "@/lib/clients/match";
import { logCommunication, phoneEventLogged } from "@/lib/communications-log";
import { phoneEventTime } from "@/lib/phone-app/event-key";
import { detectSmsKeyword, replyForSmsKeyword, type SmsKeyword } from "@/lib/sms/keywords";
import { MARKETING_CONSENT_TEXT, MARKETING_YES_REPLY, SMS_CONSENT_TEXT } from "@/lib/sms/consent";
import { marketingAskPending } from "@/lib/sms/marketing";
import {
  appointmentWhen,
  confirmReply,
  isBareYes,
  nothingToConfirmReply,
} from "@/lib/sms/messages";
import { isSmsGatewayConfigured, sendSmsViaGateway } from "@/lib/sms/gateway";
import { logOutboundSms } from "@/lib/sms/outbound";
import { phoneAppAuthorized } from "@/lib/phone-app/ingest";

export const dynamic = "force-dynamic";

const SMS_KEY = process.env.SMS_INTERNAL_KEY;

const bodySchema = z.object({
  phone: z.string().min(7).max(20),
  message: z.string().min(1).max(2000),
  external_id: z.string().max(255).optional(),
});

const ACTIVE_JOB_STATUSES = ["draft", "quoted", "scheduled", "in_progress"];

// ── owner account discovery (cached) ───────────────────────────────────────
let _accountId: string | null = null;
let _userId: string | null = null;
async function getOwnerContext(): Promise<{ accountId: string; userId: string }> {
  if (_accountId && _userId) return { accountId: _accountId, userId: _userId };
  const row = await queryOne<{ account_id: string; user_id: string }>(
    `SELECT a.id AS account_id, u.id AS user_id
     FROM accounts a JOIN users u ON u.account_id = a.id
     WHERE u.role = 'owner' ORDER BY u.created_at LIMIT 1`
  );
  if (!row) throw new Error("No owner account found in database");
  _accountId = row.account_id;
  _userId = row.user_id;
  return { accountId: _accountId, userId: _userId };
}

/** Match all client rows for a phone (E.164 or last-10 national). */
function phoneMatchParams(phone: string): { phone: string; digits: string; last10: string } {
  const digits = phone.replace(/\D/g, "");
  const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
  return { phone, digits, last10 };
}

/**
 * Carrier-required STOP / HELP / START — handled before AI classification.
 * Claims external_id first, updates consent on all phone matches, auto-replies.
 */
async function handleSmsKeyword(opts: {
  accountId: string;
  phone: string;
  message: string;
  keyword: SmsKeyword;
  externalId?: string;
  existing: { id: string; name: string; sms_consent: boolean } | null;
  traceId: string;
}): Promise<NextResponse> {
  const { accountId, phone, message, keyword, externalId, existing, traceId } = opts;
  const reply = replyForSmsKeyword(keyword);

  let clientId: string | null = existing?.id ?? null;
  let clientName = existing?.name ?? phone;
  let isNewClient = false;

  // STOP/START need a client row to persist consent; create a minimal lead if new.
  if (!clientId && (keyword === "stop" || keyword === "start")) {
    const [created] = await query<{ id: string }>(
      `INSERT INTO clients (account_id, name, phone, notes)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        accountId,
        `SMS Lead (${phone})`,
        phone,
        `Created from SMS keyword (${keyword}).\nFirst message: "${message}"`,
      ]
    );
    clientId = created.id;
    clientName = `SMS Lead (${phone})`;
    isNewClient = true;
  }

  // Claim idempotency BEFORE consent updates / auto-reply (same pattern as normal path).
  const claimId = await logCommunication({
    counterpartAddress: phoneDigits(phone),
    accountId,
    channel: "sms",
    direction: "inbound",
    outcome: "received",
    clientId,
    jobId: null,
    bodyPreview: message.slice(0, 1000),
    externalId: externalId ?? null,
    occurredAt: phoneEventTime(externalId),
  });
  if (externalId && claimId === null) {
    logger.info("SMS keyword duplicate ignored (claim)", { traceId, externalId, keyword });
    return NextResponse.json({ duplicate: true });
  }

  const { last10 } = phoneMatchParams(phone);
  if (keyword === "stop") {
    // Opt out every client row that shares this phone number.
    await query(
      `UPDATE clients
       SET sms_consent = false,
           sms_consent_at = NOW(),
           sms_consent_source = 'sms_stop',
           marketing_consent_source = CASE WHEN marketing_consent THEN 'sms_stop' ELSE marketing_consent_source END,
           marketing_consent_at = CASE WHEN marketing_consent THEN NOW() ELSE marketing_consent_at END,
           marketing_consent = false,
           preferred_contact = CASE WHEN preferred_contact = 'sms' THEN 'email' ELSE preferred_contact END
       WHERE account_id = $1
         AND (
           phone = $2
           OR phone = $3
           OR right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $4
         )`,
      [accountId, phone, `+${phone.replace(/\D/g, "")}`, last10]
    );
  } else if (keyword === "start") {
    await query(
      `UPDATE clients
       SET sms_consent = true,
           sms_consent_at = NOW(),
           sms_consent_source = 'sms_start',
           sms_consent_text = $5,
           preferred_contact = 'sms'
       WHERE account_id = $1
         AND (
           phone = $2
           OR phone = $3
           OR right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $4
         )`,
      [accountId, phone, `+${phone.replace(/\D/g, "")}`, last10, SMS_CONSENT_TEXT]
    );
  }

  let autoReplied = false;
  if (isSmsGatewayConfigured()) {
    const sendResult = await sendSmsViaGateway({ phone, message: reply });
    autoReplied = sendResult.ok;
    if (sendResult.ok) {
      await logOutboundSms({
        phone,
        accountId,
        clientId,
        bodyPreview: reply.slice(0, 1000),
        outcome: "sent",
        externalId: sendResult.messageId,
        isAutomated: true,
      });
    } else {
      logger.warn("SMS keyword auto-reply failed", {
        traceId,
        keyword,
        error: sendResult.error,
      });
    }
  }

  logger.info("SMS keyword handled", {
    traceId,
    keyword,
    phone,
    clientId,
    autoReplied,
  });

  const emoji = keyword === "stop" ? "🛑" : keyword === "help" ? "ℹ️" : "✅";
  const label =
    keyword === "stop"
      ? "SMS opt-out (STOP)"
      : keyword === "help"
        ? "SMS help request"
        : "SMS re-subscribe (START)";

  return NextResponse.json({
    keyword,
    client_id: clientId,
    job_id: null,
    message_type: "keyword",
    confidence: "high",
    is_new_client: isNewClient,
    client_name: clientName,
    estimate_to_confirm: null,
    needs_review: false,
    auto_replied: autoReplied,
    // n8n: if auto_replied, do not send reply again
    notification: {
      title: `${emoji} ${label}: ${clientName}`,
      body: [
        `📞 ${phone}`,
        `Keyword: ${keyword.toUpperCase()}`,
        autoReplied ? "✅ Auto-reply sent" : "⚠️ Auto-reply queued for n8n (gateway not configured or send failed)",
        "",
        `💬 Reply: "${reply}"`,
      ].join("\n"),
    },
    reply,
  });
}

async function createDraftJob(
  accountId: string,
  clientId: string,
  userId: string,
  ai: SmsClassification,
  message: string
): Promise<string> {
  const job = await createJob(getPool(), {
    account_id: accountId,
    client_id: clientId,
    title: ai.job_title ?? "SMS Inquiry",
    description: [`Original SMS: "${message}"`, ai.description ? `\nDetails: ${ai.description}` : ""]
      .filter(Boolean)
      .join(""),
    status: "draft",
    job_type: ai.job_type,
    created_by: userId,
  });
  return job.id;
}

// ── notification rendering ──────────────────────────────────────────────────
const TYPE_LABEL: Record<SmsClassification["message_type"], [string, string]> = {
  new_inquiry: ["🆕", "New inquiry"],
  cancellation: ["❌", "Cancellation"],
  approval: ["✅", "Approval"],
  follow_up: ["🔁", "Follow-up"],
  scheduling: ["📅", "Scheduling"],
  question: ["❓", "Question"],
  other_business: ["💬", "Message"],
};

function buildNotification(
  ai: SmsClassification,
  opts: { phone: string; clientName: string; isNewClient: boolean; actionLine: string }
): { title: string; body: string } {
  const [emoji, label] = TYPE_LABEL[ai.message_type];
  const who = opts.isNewClient ? "New customer" : "Existing customer";
  const detail =
    ai.message_type === "new_inquiry"
      ? `🔧 ${ai.job_title ?? "Inquiry"} (${ai.job_type})`
      : `💬 ${ai.description}`;
  const title = `${emoji} ${label}: ${ai.job_title ?? opts.clientName ?? opts.phone}`;
  const body = [
    `${who}: ${opts.clientName}`,
    `📞 ${opts.phone}`,
    detail,
    ai.urgency === "asap" ? "🔴 URGENT" : `⏱ ${ai.urgency}`,
    opts.actionLine,
    "",
    `💬 Reply: "${ai.reply}"`,
  ].join("\n");
  return { title, body };
}

// ── POST /api/internal/sms ───────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const traceId = randomUUID();

  // TASK-260: the Dovetails Phone app posts customer texts here with its own key.
  const key = req.headers.get("x-api-key");
  if (!(SMS_KEY && key === SMS_KEY) && !phoneAppAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }
  const { phone: rawPhone, message, external_id } = parsed.data;
  const phone = normalizePhone(rawPhone) ?? rawPhone;

  let accountId: string, userId: string;
  try {
    ({ accountId, userId } = await getOwnerContext());
  } catch (err) {
    logger.error("Failed to resolve owner context", err as Error, { traceId });
    return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
  }

  // Idempotency: already-seen message → no re-action, no Claude call.
  // The unique index on (account_id, external_id) is the hard backstop.
  if (external_id) {
    const seen = await queryOne<{ id: string }>(
      `SELECT id FROM communications_log WHERE account_id = $1 AND external_id = $2 LIMIT 1`,
      [accountId, external_id]
    );
    // A reinstalled or moved phone app re-sends recent texts under a new
    // device id; phoneEventLogged matches them on the phone-side time.
    if (seen || (await phoneEventLogged(accountId, external_id, phoneDigits(phone)))) {
      logger.info("SMS duplicate ignored", { traceId, external_id });
      return NextResponse.json({ duplicate: true });
    }
  }

  // Existing client (don't create until we know it's business)
  const { last10 } = phoneMatchParams(phone);
  const existing = await queryOne<{
    id: string;
    name: string;
    sms_consent: boolean;
    sms_consent_at: string | null;
  }>(
    `SELECT id, name, sms_consent, sms_consent_at FROM clients
     WHERE account_id = $1
       AND (
         phone = $2
         OR phone = $3
         OR right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $4
       )
     ORDER BY
       CASE WHEN phone = $2 THEN 0 WHEN phone = $3 THEN 1 ELSE 2 END,
       CASE WHEN sms_consent THEN 0 ELSE 1 END,
       created_at DESC
     LIMIT 1`,
    [accountId, phone, `+${phone.replace(/\D/g, "")}`, last10]
  );

  // TASK-273: a bare YES right after we asked the marketing question is a yes
  // to marketing (only the customer turns it on). Otherwise YES keeps its
  // meanings below: confirm the next appointment, or re-subscribe.
  if (existing?.sms_consent && isBareYes(message) && (await marketingAskPending(accountId, existing.id))) {
    const claimId = await logCommunication({
      counterpartAddress: phoneDigits(phone),
      accountId,
      channel: "sms",
      direction: "inbound",
      outcome: "received",
      clientId: existing.id,
      bodyPreview: message.slice(0, 1000),
      externalId: external_id ?? null,
      occurredAt: phoneEventTime(external_id),
    });
    if (external_id && claimId === null) {
      logger.info("SMS marketing YES duplicate ignored (claim)", { traceId, external_id });
      return NextResponse.json({ duplicate: true });
    }
    await query(
      `UPDATE clients
          SET marketing_consent = true, marketing_consent_at = now(), marketing_consent_source = 'sms_yes',
              marketing_consent_text = $3, updated_at = now()
        WHERE id = $1 AND account_id = $2`,
      [existing.id, accountId, MARKETING_CONSENT_TEXT]
    );
    let autoReplied = false;
    if (isSmsGatewayConfigured()) {
      const sendResult = await sendSmsViaGateway({ phone, message: MARKETING_YES_REPLY });
      autoReplied = sendResult.ok;
      if (sendResult.ok) {
        await logOutboundSms({
          phone,
          accountId,
          clientId: existing.id,
          bodyPreview: MARKETING_YES_REPLY,
          outcome: "sent",
          externalId: sendResult.messageId,
          isAutomated: true,
        });
      }
    }
    return NextResponse.json({
      keyword: "yes",
      client_id: existing.id,
      job_id: null,
      message_type: "marketing_opt_in",
      confidence: "high",
      is_new_client: false,
      client_name: existing.name,
      estimate_to_confirm: null,
      needs_review: false,
      auto_replied: autoReplied,
      notification: {
        title: `✅ Agreed to marketing: ${existing.name}`,
        body: [`📞 ${phone}`, MARKETING_YES_REPLY].join("\n"),
      },
      reply: MARKETING_YES_REPLY,
    });
  }

  // Reply YES confirms the next appointment when they are already subscribed.
  // A bare YES from someone who opted out stays a START (re-subscribe).
  if (existing?.sms_consent && isBareYes(message)) {
    // Claim the inbound id before any visit update or reply, so a second
    // delivery of the same webhook cannot confirm twice or text twice.
    const claimId = await logCommunication({
      counterpartAddress: phoneDigits(phone),
      accountId,
      channel: "sms",
      direction: "inbound",
      outcome: "received",
      clientId: existing.id,
      bodyPreview: message.slice(0, 1000),
      externalId: external_id ?? null,
      occurredAt: phoneEventTime(external_id),
    });
    if (external_id && claimId === null) {
      logger.info("SMS YES duplicate ignored (claim)", { traceId, external_id });
      return NextResponse.json({ duplicate: true });
    }
    const upcoming = await queryOne<{ id: string; title: string | null; scheduled_start: string }>(
      `SELECT v.id, COALESCE(j.title, 'your appointment') AS title, v.scheduled_start::text
       FROM visits v
       JOIN jobs j ON j.id = v.job_id
       WHERE v.account_id = $1
         AND j.client_id = $2
         AND v.status = 'scheduled'
         AND v.scheduled_start > now() - interval '2 hours'
         AND v.customer_confirmed_at IS NULL
       ORDER BY v.scheduled_start ASC
       LIMIT 1`,
      [accountId, existing.id]
    );
    const reply = upcoming
      ? confirmReply(upcoming.title ?? "your appointment", appointmentWhen(upcoming.scheduled_start))
      : nothingToConfirmReply();
    if (upcoming) {
      await query(
        `UPDATE visits SET customer_confirmed_at = now(), updated_at = now() WHERE id = $1 AND customer_confirmed_at IS NULL`,
        [upcoming.id]
      );
      if (claimId) {
        await query(`UPDATE communications_log SET visit_id = $1 WHERE id = $2`, [upcoming.id, claimId]);
      }
    }
    let autoReplied = false;
    if (isSmsGatewayConfigured()) {
      const sendResult = await sendSmsViaGateway({ phone, message: reply });
      autoReplied = sendResult.ok;
      if (sendResult.ok) {
        await logOutboundSms({
          phone,
          accountId,
          clientId: existing.id,
          bodyPreview: reply.slice(0, 1000),
          outcome: "sent",
          externalId: sendResult.messageId,
          isAutomated: true,
        });
      }
    }
    return NextResponse.json({
      keyword: "yes",
      client_id: existing.id,
      job_id: null,
      message_type: upcoming ? "confirmed" : "nothing_to_confirm",
      confidence: "high",
      is_new_client: false,
      client_name: existing.name,
      estimate_to_confirm: null,
      needs_review: false,
      auto_replied: autoReplied,
      notification: {
        title: upcoming ? `✅ Appointment confirmed: ${existing.name}` : `ℹ️ YES with nothing to confirm: ${existing.name}`,
        body: [`📞 ${phone}`, reply].join("\n"),
      },
      reply,
    });
  }

  // CTIA keywords — handle before Claude; never create draft jobs for STOP/HELP/START
  const keyword = detectSmsKeyword(message);
  if (keyword) {
    return handleSmsKeyword({
      accountId,
      phone,
      message,
      keyword,
      externalId: external_id,
      existing: existing
        ? { id: existing.id, name: existing.name, sms_consent: existing.sms_consent }
        : null,
      traceId,
    });
  }

  // After explicit opt-out (STOP / portal), suppress program auto-replies until START.
  // Clients who never consented (sms_consent_at IS NULL) may still text the line —
  // those remain conversational and are not treated as STOP.
  // Still log the inbound and notify the owner so human follow-up is possible.
  if (existing && existing.sms_consent === false && existing.sms_consent_at != null) {
    const claimId = await logCommunication({
      counterpartAddress: phoneDigits(phone),
      accountId,
      channel: "sms",
      direction: "inbound",
      outcome: "received",
      clientId: existing.id,
      jobId: null,
      bodyPreview: message.slice(0, 1000),
      externalId: external_id ?? null,
      occurredAt: phoneEventTime(external_id),
    });
    if (external_id && claimId === null) {
      return NextResponse.json({ duplicate: true });
    }
    logger.info("SMS from opted-out number — no auto-reply", {
      traceId,
      phone,
      clientId: existing.id,
    });
    return NextResponse.json({
      client_id: existing.id,
      job_id: null,
      message_type: "opted_out",
      confidence: "high",
      is_new_client: false,
      client_name: existing.name,
      estimate_to_confirm: null,
      needs_review: true,
      opted_out: true,
      notification: {
        title: `📵 Opted-out SMS: ${existing.name}`,
        body: [
          `Existing customer: ${existing.name}`,
          `📞 ${phone}`,
          `💬 ${message.slice(0, 200)}`,
          "⚠️ Number is opted out — no auto-reply sent. Reply START to re-subscribe, or contact by phone/email.",
        ].join("\n"),
      },
      // Empty reply so n8n does not text them
      reply: "",
    });
  }

  const context = existing
    ? await getClientContext(accountId, existing.id)
    : { openEstimates: [], recentJobs: [], recentMessages: [] };
  const ai = await classifySms({ message, phone, context });

  if (!ai.is_business) {
    logger.info("SMS not business — skipping", { traceId, phone, type: ai.message_type });
    return NextResponse.json({ skipped: true, reason: "not_business" });
  }

  // Resolve the client (create now if new)
  let clientId: string;
  let clientName: string;
  let isNewClient: boolean;
  if (existing) {
    clientId = existing.id;
    clientName = existing.name;
    isNewClient = false;
  } else {
    const [created] = await query<{ id: string }>(
      `INSERT INTO clients (account_id, name, phone, notes)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        accountId,
        ai.customer_name ?? `SMS Lead (${phone})`,
        phone,
        `Created automatically from SMS.\n\nFirst message: "${message}"`,
      ]
    );
    clientId = created.id;
    clientName = ai.customer_name ?? `SMS Lead (${phone})`;
    isNewClient = true;
  }

  // Claim idempotency BEFORE any side effects: insert the inbound row now (no
  // job linkage yet). If a concurrent delivery of the same external_id already
  // claimed it, bail before creating jobs/action items. The job_id is back-
  // filled after routing.
  const commsId = await logCommunication({
    counterpartAddress: phoneDigits(phone),
    accountId,
    channel: "sms",
    direction: "inbound",
    // "received" = we ingested the inbound SMS (not that we texted back)
    outcome: "received",
    clientId,
    jobId: null,
    bodyPreview: message.slice(0, 1000),
    externalId: external_id ?? null,
    occurredAt: phoneEventTime(external_id),
  });
  if (external_id && commsId === null) {
    logger.info("SMS duplicate ignored (claim)", { traceId, external_id });
    return NextResponse.json({ duplicate: true });
  }

  const lowConfidence = ai.confidence === "low";
  const activeJob = context.recentJobs.find((j) => ACTIVE_JOB_STATUSES.includes(j.status)) ?? null;
  const activeJobId = activeJob?.id ?? null;

  // ── intent routing (confirm-first; never auto-mutates estimates) ────────
  let jobId: string | null = null;
  let estimateToConfirm: string | null = null;
  let needsReview = lowConfidence;
  let actionLine = "✅ Logged to customer record";

  if (ai.message_type === "approval") {
    const sentEstimates = context.openEstimates.filter((e) => e.status === "sent");
    const target =
      sentEstimates.find((e) => e.id === ai.target_estimate_id)?.id ??
      (sentEstimates.length === 1 ? sentEstimates[0].id : null);
    if (target) {
      estimateToConfirm = target;
      actionLine = "✅ Approval — confirm the estimate";
    } else {
      needsReview = true;
      actionLine = "⚠️ Approval received — no single open estimate to match";
    }
  } else if (ai.message_type === "new_inquiry") {
    // One open job per customer conversation: a second text about a job
    // already in progress is added to it, not made into another draft. If it
    // really is a new request, the owner splits it off in the app.
    if (activeJobId) {
      jobId = activeJobId;
      actionLine = `📎 Added to open job: ${activeJob?.title ?? "untitled"}`;
    } else {
      jobId = await createDraftJob(accountId, clientId, userId, ai, message);
      actionLine = "✅ Draft job created";
    }
  } else if (ai.message_type === "cancellation") {
    jobId = activeJobId;
    actionLine = "❌ Cancellation flagged — review the job";
  } else {
    // follow_up / scheduling / question / other_business
    jobId = activeJobId;
  }

  // Review queue: low-confidence (or unmatched approval) messages are flagged
  // and filed on the customer's open job when there is one. A guess never
  // creates a job: the text stays on the customer record for the owner.
  if (needsReview) {
    if (!jobId) jobId = activeJobId;
    if (ai.message_type !== "approval") actionLine = "🔎 Needs review (low confidence)";
  }

  // Back-fill the job linkage onto the claimed inbound row.
  if (commsId && jobId) {
    await query(`UPDATE communications_log SET job_id = $1 WHERE id = $2`, [jobId, commsId]);
  }
  if (commsId && ai.reply.trim()) {
    await query(`UPDATE communications_log SET suggested_reply = $1 WHERE id = $2`, [
      ai.reply.trim().slice(0, 1000),
      commsId,
    ]);
  }

  logger.info("SMS ingested", {
    traceId, clientId, jobId, type: ai.message_type, confidence: ai.confidence, estimateToConfirm,
  });

  const notification = buildNotification(ai, { phone, clientName, isNewClient, actionLine });

  return NextResponse.json({
    client_id: clientId,
    job_id: jobId,
    message_type: ai.message_type,
    confidence: ai.confidence,
    is_new_client: isNewClient,
    client_name: clientName,
    estimate_to_confirm: estimateToConfirm,
    needs_review: needsReview,
    notification,
    reply: ai.reply,
  });
}
