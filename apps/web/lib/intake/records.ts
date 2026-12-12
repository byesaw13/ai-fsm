import type { PoolClient } from "pg";
import { createJob } from "../jobs/create-job";
import { normalizePhone } from "../phone";
import { findClientByContact } from "../clients/match";
import { SMS_CONSENT_TEXT } from "../sms/consent";

export { SMS_CONSENT_TEXT };

type PreferredContact = "sms" | "email" | "phone";

export type IntakeRecordInput = {
  accountId: string;
  createdByUserId?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  serviceCategory?: string | null;
  serviceDescription: string;
  preferredDate?: string | null;
  preferredTimeSlot?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  accessNotes?: string | null;
  preferredContact: PreferredContact;
  smsConsent: boolean;
  smsConsentSource: string;
  routingPath?: "site_visit" | "remote_estimate" | "pending";
  walkthroughScore?: number | null;
  referralSource?: "online" | "friend_neighbor" | "realtor" | "repeat" | "other" | null;
  referralName?: string | null;
  intakeMetadata?: Record<string, string> | null;
  /** Signed-in portal client: skip matching/creating, and never touch their consent. */
  existingClientId?: string | null;
  /** Must already belong to existingClientId (caller verifies). */
  existingPropertyId?: string | null;
};

export type IntakeRecordResult = {
  bookingId: string;
  clientId: string;
  propertyId: string | null;
  /** Requests are leads: no job until the owner books, estimates or creates one (TASK-275). */
  jobId: string | null;
  routingPath: "site_visit" | "remote_estimate" | "pending";
};

export type ExistingBookingRequestInput = {
  id: string;
  accountId: string;
  createdByUserId: string;
  clientId?: string | null;
  propertyId?: string | null;
  jobId?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  serviceCategory: string | null;
  serviceDescription?: string | null;
  preferredDate: string | null;
  preferredTimeSlot?: string | null;
  address: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  accessNotes?: string | null;
  preferredContact?: PreferredContact | null;
  smsConsent?: boolean | null;
  /** Job title to use when one is made (e.g. the title an SMS lead was filed under). */
  title?: string | null;
};

const JOB_TYPE_BY_CATEGORY: Record<string, string> = {
  painting_finishes: "painting",
  maintenance_small: "maintenance",
  general_repairs: "repair",
  plumbing: "plumbing",
  electrical: "electrical",
  carpentry_furniture: "carpentry",
  outdoor_seasonal: "landscaping",
  mounting_installs: "custom",
  specialty_expansion: "custom",
};

function titleCaseCategory(category: string): string {
  return category
    .replace(/_/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

async function findOrCreateClient(
  client: PoolClient,
  input: IntakeRecordInput
): Promise<string> {
  if (input.existingClientId) return input.existingClientId;
  let clientId: string | null = null;
  // Normalize to E.164 so the same person always maps to one record.
  const normalizedPhone = normalizePhone(input.phone) ?? input.phone ?? null;

  // Phone in any stored format, then email in any case (TASK-249).
  clientId = await findClientByContact(client, input.accountId, { phone: input.phone, email: input.email });

  if (!clientId) {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO clients (
         account_id, name, email, phone, preferred_contact,
         sms_consent, sms_consent_at, sms_consent_source, sms_consent_text
       )
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 THEN NOW() ELSE NULL END, $7, $8)
       RETURNING id`,
      [
        input.accountId,
        input.name,
        input.email || null,
        normalizedPhone || null,
        input.preferredContact,
        input.smsConsent,
        input.smsConsent ? input.smsConsentSource : null,
        input.smsConsent ? SMS_CONSENT_TEXT : null,
      ]
    );
    return rows[0].id;
  }

  await client.query(
    `UPDATE clients
     SET preferred_contact = $2,
         sms_consent = CASE WHEN $3 THEN true ELSE sms_consent END,
         sms_consent_at = CASE WHEN $3 THEN NOW() ELSE sms_consent_at END,
         sms_consent_source = CASE WHEN $3 THEN $4 ELSE sms_consent_source END,
         sms_consent_text = CASE WHEN $3 THEN $5 ELSE sms_consent_text END
     WHERE id = $1 AND account_id = $6`,
    [
      clientId,
      input.preferredContact,
      input.smsConsent,
      input.smsConsentSource,
      SMS_CONSENT_TEXT,
      input.accountId,
    ]
  );

  return clientId;
}

async function findOrCreateProperty(
  client: PoolClient,
  input: IntakeRecordInput,
  clientId: string
): Promise<string> {
  if (input.existingPropertyId) return input.existingPropertyId;
  const address = input.address?.trim();
  if (!address) {
    throw new Error("Cannot create a property without an address");
  }
  const { rows: existingRows } = await client.query<{ id: string }>(
    `SELECT id FROM properties WHERE client_id = $1 AND address = $2`,
    [clientId, address]
  );

  if (existingRows[0]?.id) return existingRows[0].id;

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO properties (account_id, client_id, name, address, city, state, zip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      input.accountId,
      clientId,
      address,
      address,
      input.city || null,
      input.state || null,
      input.zip || null,
    ]
  );

  return rows[0].id;
}

async function updateDuplicateCandidates(
  client: PoolClient,
  input: IntakeRecordInput,
  bookingId: string
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM booking_requests
     WHERE account_id = $1
       AND id != $2
       AND status NOT IN ('cancelled','converted','lost','duplicate')
       AND created_at > NOW() - INTERVAL '90 days'
       AND (
         (email IS NOT NULL AND email = $3) OR
         (phone IS NOT NULL AND phone = $4) OR
         (lower(name) = lower($5))
       )
     LIMIT 5`,
    [
      input.accountId,
      bookingId,
      input.email || null,
      input.phone || null,
      input.name,
    ]
  );

  if (rows.length === 0) return;

  await client.query(
    `UPDATE booking_requests
     SET duplicate_candidate_ids = $1
     WHERE id = $2 AND account_id = $3`,
    [rows.map((row) => row.id), bookingId, input.accountId]
  );
}

export async function createIntakeRecords(
  client: PoolClient,
  input: IntakeRecordInput
): Promise<IntakeRecordResult> {
  const clientId = await findOrCreateClient(client, input);
  const address = input.address?.trim() || null;
  const propertyId = address
    ? await findOrCreateProperty(client, { ...input, address }, clientId)
    : input.existingPropertyId ?? null;

  const serviceCategory = input.serviceCategory?.trim() || null;
  // TASK-275: a request is intake evidence, not a work object. The job is made
  // when the owner books a site visit, approves an estimate or presses Create Job.
  const jobId = null;

  const routingPath = input.routingPath ?? "pending";

  const { rows: bookingRows } = await client.query<{ id: string }>(
    `INSERT INTO booking_requests
       (account_id, client_id, property_id, job_id,
        name, email, phone, service_category, service_description,
        preferred_date, preferred_time_slot, address, city, state, zip, access_notes,
        preferred_contact, sms_consent, sms_consent_at, sms_consent_source,
        routing_path, walkthrough_score, referral_source, referral_name, intake_metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
             $17, $18, CASE WHEN $18 THEN NOW() ELSE NULL END, CASE WHEN $18 THEN $19 ELSE NULL END,
             $20, $21, $22, $23, $24)
     RETURNING id`,
    [
      input.accountId,
      clientId,
      propertyId,
      jobId,
      input.name,
      input.email || null,
      input.phone || null,
      serviceCategory,
      input.serviceDescription,
      input.preferredDate?.trim() || null,
      input.preferredTimeSlot || null,
      address,
      input.city || null,
      input.state || null,
      input.zip || null,
      input.accessNotes || null,
      input.preferredContact,
      input.smsConsent,
      input.smsConsentSource,
      routingPath,
      input.walkthroughScore ?? null,
      input.referralSource ?? null,
      input.referralName ?? null,
      input.intakeMetadata ? JSON.stringify(input.intakeMetadata) : null,
    ]
  );
  const bookingId = bookingRows[0].id;

  await updateDuplicateCandidates(client, input, bookingId);

  // Owner attention: new request in the queue (non-fatal if emit fails).
  const { emitAttentionEvent } = await import("@/lib/attention");
  await emitAttentionEvent(client, {
    accountId: input.accountId,
    type: "booking_request.created",
    entityType: "booking_request",
    entityId: bookingId,
    title: "New request",
    summary: `${input.name}${input.address ? ` · ${input.address}` : ""}`,
    href: `/app/requests/${bookingId}`,
    dedupeKey: `booking_request.created:${bookingId}`,
  });

  return {
    bookingId,
    clientId,
    propertyId,
    jobId,
    routingPath,
  };
}

export async function repairBookingRequestPipelineLinks(
  client: PoolClient,
  input: ExistingBookingRequestInput
): Promise<IntakeRecordResult> {
  const normalized: IntakeRecordInput = {
    accountId: input.accountId,
    createdByUserId: input.createdByUserId,
    name: input.name,
    email: input.email || null,
    phone: input.phone || null,
    serviceCategory: input.serviceCategory ?? null,
    serviceDescription: input.serviceDescription || "Intake request created before pipeline linking was enabled.",
    preferredDate: input.preferredDate,
    preferredTimeSlot: input.preferredTimeSlot || null,
    address: input.address,
    city: input.city || null,
    state: input.state || null,
    zip: input.zip || null,
    accessNotes: input.accessNotes || null,
    preferredContact: input.preferredContact || (input.phone ? "phone" : "email"),
    smsConsent: !!input.smsConsent,
    smsConsentSource: "orphan_repair",
  };

  const clientId = input.clientId || await findOrCreateClient(client, normalized);
  // A text or phone lead often has no address yet: the job is made without a property.
  const propertyId =
    input.propertyId || (normalized.address?.trim() ? await findOrCreateProperty(client, normalized, clientId) : null);
  let jobId = input.jobId ?? null;

  if (!jobId) {
    const serviceCategory = normalized.serviceCategory?.trim() || null;
    const jobType = (serviceCategory && JOB_TYPE_BY_CATEGORY[serviceCategory]) || "custom";
    const categoryLabel = serviceCategory ? titleCaseCategory(serviceCategory) : "Request";

    ({ id: jobId } = await createJob(client, {
      account_id: normalized.accountId,
      client_id: clientId,
      property_id: propertyId,
      title: input.title?.trim() || `${categoryLabel} - ${normalized.name}`,
      description: normalized.serviceDescription,
      status: "draft",
      job_type: jobType,
      booking_request_id: input.id,
      created_by: normalized.createdByUserId ?? null,
    }));
  }

  await client.query(
    `UPDATE booking_requests
     SET client_id = $3,
         property_id = $4,
         job_id = $5,
         updated_at = now()
     WHERE id = $1 AND account_id = $2`,
    [input.id, input.accountId, clientId, propertyId, jobId]
  );

  return {
    bookingId: input.id,
    clientId,
    propertyId,
    jobId,
    routingPath: "pending" as const,
  };
}

/** A booking_requests row as SELECT * returns it (the columns the job needs). */
export type BookingRequestRow = {
  id: string;
  client_id: string | null;
  property_id: string | null;
  job_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  service_category: string | null;
  service_description: string | null;
  preferred_date: string | null;
  preferred_time_slot: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  access_notes: string | null;
  preferred_contact: PreferredContact | null;
  sms_consent: boolean | null;
  intake_metadata?: Record<string, string> | null;
};

/**
 * The request's job, made now if it has none (TASK-275). Call inside the
 * caller's transaction with the request row locked FOR UPDATE.
 */
export async function ensureBookingRequestJob(
  client: PoolClient,
  br: BookingRequestRow,
  ctx: { accountId: string; userId: string }
): Promise<IntakeRecordResult> {
  return repairBookingRequestPipelineLinks(client, {
    id: br.id,
    accountId: ctx.accountId,
    createdByUserId: ctx.userId,
    clientId: br.client_id,
    propertyId: br.property_id,
    jobId: br.job_id,
    name: br.name,
    email: br.email,
    phone: br.phone,
    serviceCategory: br.service_category,
    serviceDescription: br.service_description,
    preferredDate: br.preferred_date,
    preferredTimeSlot: br.preferred_time_slot,
    address: br.address,
    city: br.city,
    state: br.state,
    zip: br.zip,
    accessNotes: br.access_notes,
    preferredContact: br.preferred_contact,
    smsConsent: br.sms_consent,
    title: br.intake_metadata?.job_title ?? null,
  });
}
