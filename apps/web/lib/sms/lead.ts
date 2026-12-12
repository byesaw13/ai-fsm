import { getPool } from "@/lib/db";
import { findClientByContact, phoneDigits } from "@/lib/clients/match";
import { createIntakeRecords } from "@/lib/intake/records";
import type { SmsClassification, SmsJobType } from "./classify";

// TASK-275: an inbound text never makes a job. A confident new inquiry with
// nothing open becomes a booking request (a lead) the owner reviews; texts on
// work already open are filed there.

export const ACTIVE_JOB_STATUSES = ["draft", "quoted", "scheduled", "in_progress"];
export const OPEN_REQUEST_STATUSES = ["pending", "needs_info", "reviewed", "assessment_booked", "estimated"];

const CATEGORY_BY_JOB_TYPE: Partial<Record<SmsJobType, string>> = {
  repair: "general_repairs",
  maintenance: "maintenance_small",
  carpentry: "carpentry_furniture",
  windows_doors: "carpentry_furniture",
  flooring: "general_repairs",
  drywall: "general_repairs",
  painting: "painting_finishes",
  electrical: "electrical",
  plumbing: "plumbing",
  hvac: "general_repairs",
  appliances: "mounting_installs",
  landscaping: "outdoor_seasonal",
};

export type SmsFiling = {
  clientId: string;
  clientName: string;
  isNewClient: boolean;
  /** the customer's open job the text is filed on, if any */
  job: { id: string; title: string } | null;
  /** the customer's open request (existing or just made), if any */
  requestId: string | null;
  requestCreated: boolean;
};

/** What the owner reads on the lead: the text itself, then the model's read of it. */
export function leadDescription(message: string, ai: SmsClassification): string {
  const lines = [`Text: "${message}"`];
  if (ai.description && ai.description !== message) lines.push(`Read: ${ai.description}`);
  const fit = ai.fit === "accept" ? "looks like our work" : ai.fit === "decline" ? "likely refer out" : "unsure";
  lines.push(`Fit: ${fit}${ai.fit_reason ? ` — ${ai.fit_reason}` : ""}`);
  if (ai.urgency === "asap") lines.push("Urgent: asks for ASAP");
  return lines.join("\n");
}

/**
 * File one inbound text. Runs under a per-number lock so two texts arriving
 * together cannot both create a client or a lead: the second one finds what
 * the first made.
 */
export async function fileSms(opts: {
  accountId: string;
  phone: string;
  message: string;
  ai: SmsClassification;
  existingClient: { id: string; name: string } | null;
  /** true for a confident new_inquiry: make a lead when nothing is open */
  makeLead: boolean;
}): Promise<SmsFiling> {
  const { accountId, phone, message, ai, existingClient, makeLead } = opts;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_account_id', $1, true),
              set_config('app.current_role', 'owner', true)`,
      [accountId]
    );
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `sms-intake:${accountId}:${phoneDigits(phone) ?? phone}`,
    ]);

    let clientId = existingClient?.id ?? null;
    let clientName = existingClient?.name ?? "";
    let isNewClient = false;
    if (!clientId) {
      clientId = await findClientByContact(client, accountId, { phone });
      if (clientId) {
        const { rows } = await client.query<{ name: string }>(`SELECT name FROM clients WHERE id = $1`, [clientId]);
        clientName = rows[0]?.name ?? phone;
      }
    }
    if (!clientId) {
      clientName = ai.customer_name ?? `SMS Lead (${phone})`;
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO clients (account_id, name, phone, notes) VALUES ($1, $2, $3, $4) RETURNING id`,
        [accountId, clientName, phone, `Created automatically from SMS.\n\nFirst message: "${message}"`]
      );
      clientId = rows[0].id;
      isNewClient = true;
    }

    const { rows: jobRows } = await client.query<{ id: string; title: string | null }>(
      `SELECT id, title FROM jobs
        WHERE account_id = $1 AND client_id = $2 AND status = ANY($3::text[])
        ORDER BY created_at DESC LIMIT 1`,
      [accountId, clientId, ACTIVE_JOB_STATUSES]
    );
    const job = jobRows[0] ? { id: jobRows[0].id, title: jobRows[0].title ?? "untitled" } : null;

    const { rows: requestRows } = await client.query<{ id: string }>(
      `SELECT id FROM booking_requests
        WHERE account_id = $1 AND client_id = $2 AND status = ANY($3::text[])
        ORDER BY created_at DESC LIMIT 1`,
      [accountId, clientId, OPEN_REQUEST_STATUSES]
    );
    let requestId = requestRows[0]?.id ?? null;
    let requestCreated = false;

    if (makeLead && !job && !requestId) {
      const made = await createIntakeRecords(client, {
        accountId,
        existingClientId: clientId,
        name: clientName,
        phone,
        serviceCategory: CATEGORY_BY_JOB_TYPE[ai.job_type] ?? null,
        serviceDescription: leadDescription(message, ai),
        preferredContact: "sms",
        // existingClientId: the customer's own consent is never touched here.
        smsConsent: false,
        smsConsentSource: "sms_inbound",
        intakeMetadata: {
          source: "sms",
          confidence: ai.confidence,
          fit: ai.fit,
          urgency: ai.urgency,
          ...(ai.job_title ? { job_title: ai.job_title.slice(0, 120) } : {}),
        },
      });
      requestId = made.bookingId;
      requestCreated = true;
    }

    await client.query("COMMIT");
    return { clientId, clientName, isNewClient, job, requestId, requestCreated };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
