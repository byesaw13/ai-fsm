/**
 * Integration: communications_log stores who each communication was with
 * (counterpart, Gmail thread, receiving alias).
 *
 * Tier 3. Skipped unless TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

vi.mock("../env", () => ({
  getEnv: () => ({ DATABASE_URL: process.env.TEST_DATABASE_URL }),
}));
import { hasRecentInbound, logCommunication } from "../communications-log";

const RUN = !!process.env.TEST_DATABASE_URL;
const SEED_ACCOUNT = "11111111-1111-1111-1111-111111111111";

describe.skipIf(!RUN)("logCommunication counterpart fields", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const tag = `ctr-${Date.now()}`;

  afterAll(async () => {
    await admin.query(`DELETE FROM communications_log WHERE external_id LIKE $1`, [`${tag}%`]);
    await admin.query(`DELETE FROM communications_log WHERE external_id LIKE $1`, [`phone-%:${tag}-%`]);
    await admin.end();
  });

  it("stores counterpartAddress, threadRef and recipientAddress", async () => {
    const id = await logCommunication({
      accountId: SEED_ACCOUNT,
      channel: "email",
      direction: "inbound",
      outcome: "received",
      externalId: `${tag}-a`,
      counterpartAddress: "pat@example.test",
      threadRef: "thread-1",
      recipientAddress: "jobs@dovetails.test",
    });
    const { rows } = await admin.query(
      `SELECT counterpart_address, thread_ref, recipient_address FROM communications_log WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({
      counterpart_address: "pat@example.test",
      thread_ref: "thread-1",
      recipient_address: "jobs@dovetails.test",
    });
  });

  it("leaves the new columns null when not given", async () => {
    const id = await logCommunication({
      accountId: SEED_ACCOUNT,
      channel: "sms",
      direction: "outbound",
      outcome: "sent",
      externalId: `${tag}-b`,
      counterpartAddress: "6035551234",
    });
    const { rows } = await admin.query(
      `SELECT counterpart_address, thread_ref, recipient_address FROM communications_log WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ counterpart_address: "6035551234", thread_ref: null, recipient_address: null });
  });

  it("keeps the real time in created_at and the write time in logged_at, flags automated sends", async () => {
    const at = new Date(Date.now() - 6 * 60 * 60_000);
    const id = await logCommunication({
      accountId: SEED_ACCOUNT,
      channel: "phone",
      direction: "inbound",
      outcome: "answered",
      externalId: `${tag}-c`,
      occurredAt: at,
      isAutomated: true,
    });
    const { rows } = await admin.query(
      `SELECT created_at, logged_at > now() - interval '1 minute' AS fresh, is_automated FROM communications_log WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ created_at: at, fresh: true, is_automated: true });
  });

  it("hasRecentInbound: inbound from that counterpart inside the window only", async () => {
    const who = `9${String(Date.now()).slice(-9)}`;
    await logCommunication({
      accountId: SEED_ACCOUNT, channel: "sms", direction: "inbound", outcome: "received",
      externalId: `${tag}-old`, counterpartAddress: who, occurredAt: new Date(Date.now() - 61 * 86_400_000),
    });
    await logCommunication({
      accountId: SEED_ACCOUNT, channel: "sms", direction: "outbound", outcome: "sent",
      externalId: `${tag}-out`, counterpartAddress: who,
    });
    expect(await hasRecentInbound(SEED_ACCOUNT, who, 60)).toBe(false);
    expect(await hasRecentInbound(SEED_ACCOUNT, who)).toBe(true);
    await logCommunication({
      accountId: SEED_ACCOUNT, channel: "phone", direction: "inbound", outcome: "missed",
      externalId: `${tag}-new`, counterpartAddress: who, occurredAt: new Date(Date.now() - 59 * 86_400_000),
    });
    expect(await hasRecentInbound(SEED_ACCOUNT, who, 60)).toBe(true);
  });

  it("ignores a phone text re-sent from a new install, and keeps distinct texts", async () => {
    const t = 1796163918454 + (Date.now() % 100000);
    const who = `8${String(Date.now()).slice(-9)}`;
    const base = { accountId: SEED_ACCOUNT, channel: "sms" as const, direction: "inbound" as const, outcome: "received", counterpartAddress: who };
    const first = await logCommunication({ ...base, externalId: `phone-sms-in:${tag}-devA:sms:6230:${t}` });
    expect(first).not.toBeNull();
    // Same text, same time, new device id and a different row id (moved to a new phone).
    expect(await logCommunication({ ...base, externalId: `phone-sms-in:${tag}-devB:sms:17:${t}` })).toBeNull();
    // A different text a second later is kept; so is the same time from another person.
    expect(await logCommunication({ ...base, externalId: `phone-sms-in:${tag}-devB:sms:18:${t + 1000}` })).not.toBeNull();
    expect(
      await logCommunication({ ...base, counterpartAddress: `7${who.slice(1)}`, externalId: `phone-sms-in:${tag}-devB:sms:19:${t}` }),
    ).not.toBeNull();
    // An outbound text at the same time is a different event.
    expect(
      await logCommunication({ ...base, direction: "outbound", outcome: "sent", externalId: `phone-sms-out:${tag}-devB:sms:20:${t}` }),
    ).not.toBeNull();
  });
});
