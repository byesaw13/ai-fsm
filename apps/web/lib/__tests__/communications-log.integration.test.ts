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
import { logCommunication } from "../communications-log";

const RUN = !!process.env.TEST_DATABASE_URL;
const SEED_ACCOUNT = "11111111-1111-1111-1111-111111111111";

describe.skipIf(!RUN)("logCommunication counterpart fields", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const tag = `ctr-${Date.now()}`;

  afterAll(async () => {
    await admin.query(`DELETE FROM communications_log WHERE external_id LIKE $1`, [`${tag}%`]);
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
});
