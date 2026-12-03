/** Attention event types (v1) — see docs/superpowers/specs/2026-08-04-in-app-attention-notifications-design.md */

export const ATTENTION_EVENT_TYPES = [
  "booking_request.created",
  "estimate.opened",
  "estimate.approved",
  "estimate.declined",
  "invoice.opened",
  "invoice.paid",
  "invoice.partial",
  "client.profile_updated",
  // TASK-260: a customer called the business phone and nobody picked up.
  "call.missed",
  // Audit 2026-12-02: more than 20 failed sign-ins on one account in an hour.
  "auth.login_burst",
] as const;

export type AttentionEventType = (typeof ATTENTION_EVENT_TYPES)[number];

export const ATTENTION_ENTITY_TYPES = [
  "booking_request",
  "estimate",
  "invoice",
  "client",
  // The user whose sign-in is under attack (auth.login_burst).
  "user",
] as const;

export type AttentionEntityType = (typeof ATTENTION_ENTITY_TYPES)[number];

export const ATTENTION_RETENTION_DAYS = 90;

export interface AttentionEventRow {
  id: string;
  account_id: string;
  type: AttentionEventType | string;
  entity_type: string;
  entity_id: string;
  title: string;
  summary: string | null;
  href: string;
  dedupe_key: string | null;
  created_at: string | Date;
  read_at: string | Date | null;
}

export interface AttentionSummary {
  requestsCount: number;
  invoicesCount: number;
  estimatesCount: number;
  unreadEventCount: number;
}

/** Types that trigger owner email via notification_queue (not partial). */
export const ATTENTION_EMAIL_TYPES = [
  "invoice.opened",
  "invoice.paid",
  "estimate.approved",
  "estimate.declined",
  "auth.login_burst",
] as const;

export type AttentionEmailType = (typeof ATTENTION_EMAIL_TYPES)[number];

/**
 * Types that also fire a Web Push to owners/admins (TASK-118). Superset of the
 * email types plus a new booking/lead — the high-signal items worth interrupting
 * for.
 */
export const ATTENTION_PUSH_TYPES = [
  "booking_request.created",
  "invoice.opened",
  "invoice.paid",
  "estimate.approved",
  "estimate.declined",
  "call.missed",
  "auth.login_burst",
] as const;

export type AttentionPushType = (typeof ATTENTION_PUSH_TYPES)[number];

export interface EmitAttentionEventInput {
  accountId: string;
  type: AttentionEventType;
  entityType: AttentionEntityType;
  entityId: string;
  title: string;
  summary?: string | null;
  href: string;
  /** When set, unique per account — second emit is a no-op. */
  dedupeKey?: string | null;
}
