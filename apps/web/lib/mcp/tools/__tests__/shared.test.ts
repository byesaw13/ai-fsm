import { describe, it, expect } from "vitest";
import { durationMinutes, money } from "../shared";

describe("money helpers", () => {
  it("money() returns both raw and formatted", () => {
    expect(money(5000)).toEqual({ cents: 5000, formatted: "$50.00" });
    expect(money(123456)).toEqual({ cents: 123456, formatted: "$1,234.56" });
    expect(money(undefined)).toEqual({ cents: 0, formatted: "$0.00" });
  });

  it("durationMinutes computes whole minutes or null for open entries", () => {
    expect(durationMinutes("2026-06-20T13:00:00Z", "2026-06-20T15:30:00Z")).toBe(150);
    expect(durationMinutes("2026-06-20T13:00:00Z", null)).toBeNull();
    expect(durationMinutes(null, "2026-06-20T15:00:00Z")).toBeNull();
  });
});
