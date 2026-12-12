/**
 * "Start your day" push on the first truck Bluetooth connect of the day.
 *
 * Home Assistant used to send this on RAM connect. When the Dovetails Phone app
 * took over truck connects (Dec 2026) those automations were switched off and
 * the push went with them, while the connect itself kept clocking in silently.
 * Now the location ingest claims one prompt per business day here and sends it
 * after its transaction commits.
 */
import type { PoolClient } from "pg";
import { openBusinessDay } from "@/lib/operations/business-day";

export type StartDayPush = { title: string; body: string; url: string; tag: string };

export function startDayPushMessage(input: {
  vehicleName: string | null;
  startOdometer: number | null;
}): { title: string; body: string } {
  const truck = input.vehicleName?.trim() || "Truck";
  if (input.startOdometer != null) {
    return {
      title: "Day started",
      body: `${truck} connected. You're clocked in and mileage started at ${input.startOdometer.toLocaleString("en-US")} (the last reading).`,
    };
  }
  return {
    title: "Start your day?",
    body: `${truck} connected and you're clocked in. Tap to enter the truck mileage.`,
  };
}

/** Saturday or Sunday for a YYYY-MM-DD business date. */
export function isWeekendDate(ymd: string): boolean {
  const day = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Claim today's start-day prompt for this person. Returns the push to send, or
 * null when it was already sent today or weekend prompts are switched off.
 * Run inside the ingest transaction; send the push only after it commits.
 */
export async function claimStartDayPrompt(
  client: PoolClient,
  args: { accountId: string; userId: string; vehicleId: string; today: string },
): Promise<StartDayPush | null> {
  if (isWeekendDate(args.today)) {
    const { rows } = await client.query<{ suppress: boolean }>(
      `SELECT suppress_weekend_start_prompt AS suppress FROM accounts WHERE id = $1`,
      [args.accountId],
    );
    if (rows[0]?.suppress) return null;
  }

  const day = await openBusinessDay(client, args.accountId, args.userId, args.today, args.userId);
  const claimed = await client.query(
    `UPDATE business_days SET start_prompted_at = now()
      WHERE id = $1 AND start_prompted_at IS NULL
      RETURNING id`,
    [day.id],
  );
  if (claimed.rowCount === 0) return null;

  const { rows } = await client.query<{ nickname: string | null; start_odometer: string | number | null }>(
    `SELECT v.nickname,
            (SELECT vs.start_odometer FROM vehicle_sessions vs
              WHERE vs.account_id = v.account_id AND vs.vehicle_id = v.id
                AND vs.session_date = $3::date AND vs.status = 'open'
              ORDER BY vs.started_at DESC NULLS LAST LIMIT 1) AS start_odometer
       FROM vehicles v
      WHERE v.id = $2 AND v.account_id = $1`,
    [args.accountId, args.vehicleId, args.today],
  );
  const odo = rows[0]?.start_odometer;
  const message = startDayPushMessage({
    vehicleName: rows[0]?.nickname ?? null,
    startOdometer: odo == null ? null : Number(odo),
  });
  return { ...message, url: "/app/my-work", tag: `start-day-${args.today}` };
}
