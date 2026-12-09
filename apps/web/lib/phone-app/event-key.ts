/**
 * Dovetails Phone builds communication external ids as
 * `<prefix>:<deviceId>:<kind>:<rowId>:<timeMs>` (Logic.eventId in the phone
 * app). The device id changes when the app is reinstalled or moved to a new
 * phone, and the app then re-sends its backfill window under the new id. The
 * prefix, kind and the message's own time stay the same, so together with the
 * counterpart they identify the same text or call on any device.
 */
interface PhoneEventKey {
  /** e.g. "phone-sms-in", "phone-sms-out", "phone-call" */
  prefix: string;
  /** e.g. "sms", "mms", "call" */
  kind: string;
  /** The message or call time on the phone, epoch milliseconds. */
  timeMs: number;
}

const PHONE_EVENT_RE = /^(phone-[a-z]+(?:-[a-z]+)*):[^:]+:([a-z]+):\d+:(\d{10,16})$/;

export function parsePhoneEventId(externalId: string | null | undefined): PhoneEventKey | null {
  if (!externalId) return null;
  const m = PHONE_EVENT_RE.exec(externalId);
  if (!m) return null;
  const timeMs = Number(m[3]);
  if (!Number.isSafeInteger(timeMs)) return null;
  return { prefix: m[1], kind: m[2], timeMs };
}

/**
 * When the event happened, from its id; null when the id has no time or the
 * time is implausible (in the future, or before 2020).
 */
export function phoneEventTime(externalId: string | null | undefined, now = Date.now()): Date | null {
  const key = parsePhoneEventId(externalId);
  if (!key) return null;
  if (key.timeMs > now + 5 * 60_000 || key.timeMs < Date.UTC(2020, 0, 1)) return null;
  return new Date(key.timeMs);
}
