import { describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { claimStartDayPrompt, isWeekendDate, startDayPushMessage } from "./start-day-prompt";

vi.mock("@/lib/operations/business-day", () => ({
  openBusinessDay: vi.fn(async () => ({ id: "day-1" })),
}));

describe("startDayPushMessage", () => {
  it("shows the mileage the day started at when it was filled in", () => {
    expect(startDayPushMessage({ vehicleName: "Ram", startOdometer: 84512 })).toEqual({
      title: "Day started",
      body: "Ram connected. You're clocked in and mileage started at 84,512 (the last reading).",
    });
  });
  it("asks for the mileage when it is not known", () => {
    expect(startDayPushMessage({ vehicleName: null, startOdometer: null }).body).toBe(
      "Truck connected and you're clocked in. Tap to enter the truck mileage.",
    );
  });
});

describe("isWeekendDate", () => {
  it("uses the calendar date, not the server clock", () => {
    expect(isWeekendDate("2026-12-12")).toBe(true); // Saturday
    expect(isWeekendDate("2026-12-11")).toBe(false); // Friday
  });
});

function fakeClient(handlers: Array<(sql: string) => { rows: unknown[]; rowCount?: number } | undefined>) {
  const query = vi.fn(async (sql: string) => {
    for (const h of handlers) {
      const r = h(sql);
      if (r) return { rowCount: r.rows.length, ...r };
    }
    return { rows: [], rowCount: 0 };
  });
  return { client: { query } as unknown as PoolClient, query };
}

const args = { accountId: "a", userId: "u", vehicleId: "v", today: "2026-12-11" };

describe("claimStartDayPrompt", () => {
  it("sends once per day: the first connect claims the prompt", async () => {
    const { client } = fakeClient([
      (sql) => (sql.includes("UPDATE business_days") ? { rows: [{ id: "day-1" }] } : undefined),
      (sql) => (sql.includes("FROM vehicles") ? { rows: [{ nickname: "Ram", start_odometer: "84512" }] } : undefined),
    ]);
    expect(await claimStartDayPrompt(client, args)).toEqual({
      title: "Day started",
      body: "Ram connected. You're clocked in and mileage started at 84,512 (the last reading).",
      url: "/app/my-work",
      tag: "start-day-2026-12-11",
    });
  });

  it("stays quiet on later connects the same day", async () => {
    const { client, query } = fakeClient([
      (sql) => (sql.includes("UPDATE business_days") ? { rows: [], rowCount: 0 } : undefined),
    ]);
    expect(await claimStartDayPrompt(client, args)).toBeNull();
    expect(query.mock.calls.some(([sql]) => String(sql).includes("FROM vehicles"))).toBe(false);
  });

  it("respects the weekend switch", async () => {
    const { client, query } = fakeClient([
      (sql) => (sql.includes("suppress_weekend_start_prompt") ? { rows: [{ suppress: true }] } : undefined),
    ]);
    expect(await claimStartDayPrompt(client, { ...args, today: "2026-12-12" })).toBeNull();
    expect(query.mock.calls.some(([sql]) => String(sql).includes("UPDATE business_days"))).toBe(false);
  });
});
