/**
 * TASK-261: a visit booked through /api/mcp (visits.customer_notices_held) gets
 * no booking confirmation or reminder until the owner releases it; once
 * released, booking_confirmed's 48h window counts from notices_confirmed_at.
 *
 * Runs against a real PostgreSQL with migrations + seed applied
 * (TEST_DATABASE_URL); skipped when it is not set.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "pg";
import { findEligibleVisits } from "./visit-reminder.js";
import { findEligibleBookings } from "./booking-confirmed.js";
import type { AutomationRow } from "./automations/types.js";

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

// Deterministic UUIDs from seed data
const ACCOUNT_A = "11111111-1111-1111-1111-111111111111";
const OWNER_A = "11111111-1111-1111-1111-aaaaaaaaaaaa";

function automation(type: string, config: Record<string, unknown>): AutomationRow {
  return {
    id: "00000000-0000-0000-0000-000000000000",
    account_id: ACCOUNT_A,
    type,
    config,
    enabled: true,
    next_run_at: new Date().toISOString(),
  };
}

describe.skipIf(!TEST_DB_URL)("customer notices hold (MCP-booked visits)", () => {
  let client: Client;
  let clientId: string;
  let jobId: string;
  let held: string;
  let released: string;
  let releasedLongAgoBooked: string;
  let plain: string;

  async function visit(sql: string): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO visits (account_id, job_id, visit_type, status, scheduled_start, scheduled_end,
                           customer_notices_held, notices_confirmed_at, created_at)
       VALUES ($1, $2, 'sales_walkthrough', 'scheduled', now() + interval '12 hours', now() + interval '13 hours', ${sql})
       RETURNING id`,
      [ACCOUNT_A, jobId],
    );
    return rows[0].id;
  }

  beforeAll(async () => {
    client = new Client({ connectionString: TEST_DB_URL });
    await client.connect();
    clientId = (
      await client.query<{ id: string }>(
        `INSERT INTO clients (account_id, name, email) VALUES ($1, 'Hold Test Customer', 'hold-test@example.com') RETURNING id`,
        [ACCOUNT_A],
      )
    ).rows[0].id;
    jobId = (
      await client.query<{ id: string }>(
        `INSERT INTO jobs (account_id, client_id, title, status, created_by) VALUES ($1, $2, 'Hold Test Job', 'scheduled', $3) RETURNING id`,
        [ACCOUNT_A, clientId, OWNER_A],
      )
    ).rows[0].id;
    held = await visit("true, NULL, now()");
    released = await visit("false, now(), now()");
    // Booked 5 days ago, held, released by the owner just now.
    releasedLongAgoBooked = await visit("false, now() - interval '1 minute', now() - interval '5 days'");
    // App-booked 5 days ago, never held: outside the 48h window as before.
    plain = await visit("false, NULL, now() - interval '5 days'");
  });

  afterAll(async () => {
    await client.query(`DELETE FROM visits WHERE job_id = $1`, [jobId]);
    await client.query(`DELETE FROM jobs WHERE id = $1`, [jobId]);
    await client.query(`DELETE FROM clients WHERE id = $1`, [clientId]);
    await client.end();
  });

  it("visit_reminder skips a held visit and picks it up once released", async () => {
    const ids = (await findEligibleVisits(client, automation("visit_reminder", { hours_before: 24 }))).map((v) => v.id);
    expect(ids).not.toContain(held);
    expect(ids).toContain(released);
  });

  it("booking_confirmed skips a held visit and counts its window from the release", async () => {
    const ids = (await findEligibleBookings(client, automation("booking_confirmed", { hours_window: 48 }))).map((b) => b.id);
    expect(ids).not.toContain(held);
    expect(ids).toContain(released);
    expect(ids).toContain(releasedLongAgoBooked);
    expect(ids).not.toContain(plain);
  });
});
